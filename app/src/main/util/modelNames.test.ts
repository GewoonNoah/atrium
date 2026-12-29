import { describe, expect, it } from 'vitest'
import { modelNames } from './modelNames'

describe('the models of a program on this computer', () => {
  it('lists what can answer', () => {
    const data = [{ id: 'llama3.2:3b' }, { id: 'nomic-embed-text' }, { id: 7 }, null]
    expect(modelNames(JSON.stringify({ data }))).toEqual(['llama3.2:3b'])
    expect(modelNames('{"data":[]}')).toEqual([])
    expect(modelNames('{"object":"list","data":null}')).toEqual([])
  })

  it('says so when something else answers there', () => {
    for (const body of ['<html>', '{}', 'null']) expect(() => modelNames(body)).toThrow('no AI')
  })
})
