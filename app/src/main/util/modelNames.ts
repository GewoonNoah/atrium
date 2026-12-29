/** Models that only turn text into numbers or sound into text cannot answer a question. */
const NO_TALKER = /embed|whisper|rerank|\bbge\b|minilm/i

/** Reads the list of models of an OpenAI-compatible program. Pure, no electron imports. */
export function modelNames(body: string): string[] {
  let data: unknown
  try {
    data = (JSON.parse(body) as { data?: unknown } | null)?.data
  } catch {
    data = undefined
  }
  // Ollama without any model says null.
  if (data === null) return []
  if (!Array.isArray(data)) throw new Error('There is no AI program at this address.')
  const names = data
    .map((m: { id?: unknown } | null) => m?.id)
    .filter((id): id is string => typeof id === 'string' && id !== '' && id.length <= 200)
  return [...new Set(names)].filter((id) => !NO_TALKER.test(id)).slice(0, 100)
}
