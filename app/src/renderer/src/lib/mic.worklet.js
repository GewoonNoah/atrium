/* global AudioWorkletProcessor, registerProcessor */

/** Passes the sound of the microphone on in pieces of 50 ms (at 16,000 samples per second). */
class Frames extends AudioWorkletProcessor {
  frame = new Float32Array(800)
  at = 0

  process([input]) {
    const sound = input?.[0]
    if (!sound) return true
    for (const value of sound) {
      this.frame[this.at++] = value
      if (this.at < this.frame.length) continue
      this.port.postMessage(this.frame, [this.frame.buffer])
      this.frame = new Float32Array(800)
      this.at = 0
    }
    return true
  }
}

registerProcessor('atrium-frames', Frames)
