/* global AudioWorkletProcessor, registerProcessor, sampleRate */

// Sound comes in with hiccups. A little of it waits here, so it plays without gaps; when too much
// waits, the oldest goes, because in a call it matters more to hear someone at once.
const START = Math.round(sampleRate * 0.12)
const MOST = Math.round(sampleRate * 0.5)
const KEEP = Math.round(sampleRate * 0.18)

/** Plays the sound of a call as it comes in. */
class Player extends AudioWorkletProcessor {
  pieces = []
  at = 0
  waiting = 0
  going = false

  constructor() {
    super()
    this.port.onmessage = ({ data }) => {
      this.pieces.push(data)
      this.waiting += data.length
      if (this.waiting > MOST) this.skip(this.waiting - KEEP)
    }
  }

  skip(samples) {
    while (samples > 0 && this.pieces.length > 0) {
      const left = this.pieces[0].length - this.at
      const take = Math.min(left, samples)
      this.at += take
      this.waiting -= take
      samples -= take
      if (take < left) return
      this.pieces.shift()
      this.at = 0
    }
  }

  process(_inputs, [output]) {
    const sound = output[0]
    if (!this.going && this.waiting < START) return true
    this.going = this.waiting >= sound.length
    for (let i = 0; i < sound.length && this.pieces.length > 0; i += 1) {
      sound[i] = this.pieces[0][this.at]
      this.at += 1
      this.waiting -= 1
      if (this.at < this.pieces[0].length) continue
      this.pieces.shift()
      this.at = 0
    }
    for (const other of output.slice(1)) other.set(sound)
    return true
  }
}

registerProcessor('atrium-player', Player)
