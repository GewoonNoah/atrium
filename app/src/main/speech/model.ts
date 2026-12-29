/**
 * Parakeet TDT 0.6b v3 by NVIDIA (CC-BY-4.0), as ONNX files with 8-bit numbers. It knows 25 European
 * languages, Dutch and English among them, and hears by itself which one is spoken.
 *
 * The address names one revision, and every file is checked, so it can never change by itself.
 */
const REVISION = '14bad591109f9512ad41f964d38c55b3c5d4a67e'
export const MODEL_URL = `https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/${REVISION}`
export const MODEL_FOLDER = `parakeet-v3-${REVISION.slice(0, 8)}`

export interface ModelFile {
  name: string
  size: number
  sha256: string
}

export const MODEL_FILES = {
  sound: {
    name: 'nemo128.onnx',
    size: 138_778,
    sha256: '52a876971ab68a567d3654ae5790234601146ca2808381204e00fdc5b99a3c07',
  },
  vocab: {
    name: 'vocab.txt',
    size: 93_939,
    sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
  },
  decoder: {
    name: 'decoder_joint-model.int8.onnx',
    size: 23_543_873,
    sha256: '4a4a463225c6fb65618ce2d26b4a38e825a372a170b7dcbc1cd23a3e6d6dc5b0',
  },
  encoder: {
    name: 'encoder-model.int8.onnx',
    size: 636_386_400,
    sha256: '9aae7296cc0207f48dab8f983a8a359ec21cf7bdc224d0e70af1a817681cc441',
  },
} satisfies Record<string, ModelFile>

export const MODEL_BYTES = Object.values(MODEL_FILES).reduce((n, f) => n + f.size, 0)

/** Hugging Face, and the storage it sends large files from. */
export function isModelUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url)
    return (
      protocol === 'https:' &&
      (hostname === 'huggingface.co' ||
        hostname.endsWith('.huggingface.co') ||
        hostname.endsWith('.hf.co'))
    )
  } catch {
    return false
  }
}

export interface SpeechRequest {
  folder: string
  /** Mono, 16,000 per second. */
  samples: Float32Array
  /** Only words in Latin letters: a short “stop” is otherwise sometimes written in Cyrillic. */
  latin: boolean
  /** Names that can be in it. */
  names: string[]
}

export type SpeechReply = { text: string } | { error: string }
