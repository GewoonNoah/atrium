import { beforeEach, describe, expect, it, vi } from 'vitest'

const client = { message: vi.fn(), setTranscript: vi.fn(), mediaUrl: (url: string) => url }
vi.mock('@/api/session', () => ({ getClient: () => client }))
vi.mock('@/store', () => ({ useStore: { getState: () => ({}) } }))

import { textForAgent, useVoiceText } from './voiceText'

const voice = (more: object = {}): object => ({
  id: 'm1',
  attachments: [{ id: 'a1', kind: 'audio', voice: true, url: '/v1/media/a1', ...more }],
})

describe('the text of a voice message for an AI agent', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useVoiceText.setState({ model: { status: 'none' }, jobs: {} })
  })

  it('gives the text that is there already', async () => {
    client.message.mockResolvedValue(voice({ transcript: 'See you at six' }))
    expect(await textForAgent('m1')).toEqual({
      message_id: 'm1',
      transcripts: [{ media_id: 'a1', text: 'See you at six' }],
    })
  })

  it('never sends a voice to a service by itself', async () => {
    client.message.mockResolvedValue(voice())
    await expect(textForAgent('m1')).rejects.toThrow('not on this computer')
    expect(client.setTranscript).not.toHaveBeenCalled()
  })

  it('says when there is nothing to hear', async () => {
    client.message.mockResolvedValue({ id: 'm1', attachments: [] })
    await expect(textForAgent('m1')).rejects.toThrow('no voice message')
  })
})
