/**
 * Turns speech into text, in a process of its own: the model needs more than a gigabyte of memory,
 * and all of it is given back when this process ends.
 */
import { readFile } from 'node:fs/promises'
import { constants, availableParallelism, setPriority } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ort from 'onnxruntime-web'
import loader from '../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?asset'
import wasm from '../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?asset'
import { joinPieces, leanToCommands, notLatin, parseVocab, walk, type Lean } from './decode'
import { MODEL_FILES, type SpeechReply, type SpeechRequest } from './model'

const LAYERS = 2
const WIDTH = 640

type Recognise = (samples: Float32Array, latin: boolean, names: string[]) => Promise<string>
type Runtime = Pick<typeof ort, 'InferenceSession' | 'Tensor'>

/** Half of the computer stays free for the person who uses it, and more than four is no faster. */
const THREADS = Math.min(4, Math.ceil(availableParallelism() / 2))

/** Four times as fast as WebAssembly, but not there for every computer. */
async function loadNative(folder: string): Promise<Recognise> {
  const native = (await import('onnxruntime-node')) as unknown as Runtime
  return load(native, folder, (name) =>
    native.InferenceSession.create(join(folder, name), {
      // The decoder takes many tiny steps, which threads only slow down.
      intraOpNumThreads: name === MODEL_FILES.decoder.name ? 1 : THREADS,
    }),
  )
}

async function loadWasm(folder: string): Promise<Recognise> {
  ort.env.wasm.wasmPaths = { mjs: pathToFileURL(loader).href }
  ort.env.wasm.wasmBinary = await readFile(wasm)
  ort.env.wasm.numThreads = THREADS
  return load(ort, folder, async (name) =>
    ort.InferenceSession.create(await readFile(join(folder, name)), {
      executionProviders: ['wasm'],
    }),
  )
}

async function load(
  { Tensor }: Runtime,
  folder: string,
  open: (name: string) => Promise<ort.InferenceSession>,
): Promise<Recognise> {
  const sound = await open(MODEL_FILES.sound.name)
  const encoder = await open(MODEL_FILES.encoder.name)
  const decoder = await open(MODEL_FILES.decoder.name)
  const vocab = parseVocab(await readFile(join(folder, MODEL_FILES.vocab.name), 'utf8'))
  const blank = vocab.length - 1
  const foreign = notLatin(vocab)

  let lean: Lean | undefined
  let leansTo: string | undefined

  return async (samples, latin, names) => {
    if (samples.length === 0) return ''
    const { features, features_lens } = await sound.run({
      waveforms: new Tensor('float32', samples, [1, samples.length]),
      waveforms_lens: new Tensor('int64', [BigInt(samples.length)], [1]),
    })
    const heard = await encoder.run({ audio_signal: features!, length: features_lens! })
    const [, depth = 0, stride = 0] = heard.outputs!.dims
    const data = heard.outputs!.data as Float32Array
    const frames = Number((heard.encoded_lengths!.data as BigInt64Array)[0])
    const empty = (): ort.Tensor =>
      new Tensor('float32', new Float32Array(LAYERS * WIDTH), [LAYERS, 1, WIDTH])
    if (latin && leansTo !== names.join('\n')) {
      leansTo = names.join('\n')
      lean = leanToCommands(names, vocab)
    }
    const found = await walk(
      frames,
      blank,
      [empty(), empty()],
      async (frame, last, state) => {
        const now = new Float32Array(depth)
        for (let i = 0; i < depth; i++) now[i] = data[i * stride + frame]!
        const out = await decoder.run({
          encoder_outputs: new Tensor('float32', now, [1, depth, 1]),
          targets: new Tensor('int32', [last], [1, 1]),
          target_length: new Tensor('int32', [1], [1]),
          input_states_1: state[0]!,
          input_states_2: state[1]!,
        })
        const scores = out.outputs!.data as Float32Array
        if (latin) for (const i of foreign) scores[i] = -Infinity
        return {
          scores,
          state: [out.output_states_1!, out.output_states_2!],
        }
      },
      latin ? lean : undefined,
    )
    return joinPieces(found.map((i) => vocab[i] ?? ''))
  }
}

try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
} catch {
  // It then works at the normal speed.
}

/** Where the native runtime is; empty when it must not be used. */
const native = process.argv[2]

const loadModel = (folder: string): Promise<Recognise> =>
  native
    ? loadNative(folder).catch((error: unknown) => {
        console.warn('Speech: the native runtime does not work here.', error)
        return loadWasm(folder)
      })
    : loadWasm(folder)

let model: Promise<Recognise> | null = null
process.parentPort.on('message', ({ data }: { data: SpeechRequest }) => {
  model ??= loadModel(data.folder)
  const reply = (message: SpeechReply): void => process.parentPort.postMessage(message)
  model
    .then((recognise) => recognise(data.samples, data.latin, data.names))
    .then(
      (text) => reply({ text }),
      (error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) }),
    )
})
