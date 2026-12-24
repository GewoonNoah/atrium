import { expect, it } from 'vitest'
import type { Typed } from '@/api/types'
import { typedText } from './typed'

const by = (...names: string[]): Typed[] =>
  names.map((name, id) => ({ id, chat_id: 'c1', name, from: 1, to: 2 }))

it.each([
  [by('Sanne'), 'Sanne typed, but sent nothing'],
  [by('Sanne', 'Sanne', 'Sanne'), 'Sanne typed 3 times, but sent nothing'],
  [by('Sanne', 'Tom', 'Sanne'), 'Sanne and Tom typed, but sent nothing'],
  [by('Sanne', 'Tom', 'Eva'), 'Sanne, Tom and Eva typed, but sent nothing'],
  [by('Sanne', 'Tom', 'Eva', 'Bo'), 'Sanne, Tom and 2 others typed, but sent nothing'],
  [
    by('Sanne').map((e) => ({ ...e, voice: true })),
    'Sanne recorded a voice message, but did not send it',
  ],
])('says who typed', (entries, text) => {
  expect(typedText(entries)).toBe(text)
})
