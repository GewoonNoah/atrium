import { describe, expect, it } from 'vitest'
import type { Deliveries } from '@/api/types'
import { reachOf } from './deliveries'

const person = (id: string) => ({ id, name: id })
const got = (id: string) => ({ person_id: id, name: id, delivered_at: 1 })
const others = ['anna', 'bob', 'carol'].map(person)
const deliveries = (complete: boolean, ...ids: string[]): Deliveries => ({
  complete,
  people: ids.map(got),
})

describe('reachOf', () => {
  it('puts everyone in one place: read, delivered or not delivered', () => {
    const reach = reachOf(
      deliveries(true, 'anna', 'bob'),
      [{ person_id: 'anna', name: 'anna' }],
      others,
    )
    expect(reach.delivered.map((d) => d.person_id)).toEqual(['bob'])
    expect(reach.missing?.map((p) => p.id)).toEqual(['carol'])
  })

  it('counts someone who read it as reached, also without a delivery', () => {
    const reach = reachOf(deliveries(true), [{ person_id: 'anna', name: 'anna' }], others)
    expect(reach.missing?.map((p) => p.id)).toEqual(['bob', 'carol'])
  })

  it('does not say who is missing when that is not known', () => {
    expect(reachOf(deliveries(false, 'bob'), [], others).missing).toBeNull()
    expect(reachOf(deliveries(true, 'bob'), [], null).missing).toBeNull()
    expect(reachOf(deliveries(true, 'bob'), null, others)).toEqual({ delivered: [], missing: null })
    expect(reachOf(null, [], others)).toEqual({ delivered: [], missing: null })
  })
})
