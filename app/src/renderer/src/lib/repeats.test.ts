import { describe, expect, it } from 'vitest'
import type { MailRepeats } from '@/api/mail'
import { formOf, monthlyOf, moveForm, problemOf, ruleOf, weekFrom } from './repeats'

const TUESDAY = '2027-03-23'

describe('how an event repeats', () => {
  it('reads and writes the same rule', () => {
    const rules: MailRepeats[] = [
      { every: 'day', interval: 3 },
      { every: 'week', interval: 2, days: ['TU', 'TH'], until: '2027-06-30' },
      { every: 'month', interval: 1, month_day: 23, count: 5 },
      { every: 'month', interval: 1, days: ['TU'], nth: 4 },
      { every: 'year', interval: 1 },
      { every: 'other', interval: 1, until: '2027-06-30' },
    ]
    for (const rule of rules) expect(ruleOf(formOf(rule, TUESDAY), TUESDAY)).toEqual(rule)
    expect(ruleOf(formOf(undefined, TUESDAY), TUESDAY)).toBeNull()
    expect(formOf(undefined, TUESDAY, true).every).toBe('keep')
  })

  it('always has the day of the event itself, in the order of a week', () => {
    const form = { ...formOf(undefined, TUESDAY), every: 'week' as const, days: ['SU', 'MO'] }
    expect(ruleOf(form, TUESDAY)?.days).toEqual(['MO', 'TU', 'SU'])
    expect(weekFrom(6)[0]).toBe('SA')
  })

  it('knows which day of the month it can be', () => {
    expect(monthlyOf(TUESDAY)).toEqual(['day', 'nth'])
    expect(monthlyOf('2027-03-30')).toEqual(['day', 'last'])
    expect(monthlyOf('2027-02-28')).toEqual(['day', 'nth', 'last', 'end'])
  })

  it('goes along to another day', () => {
    const form = formOf(
      { every: 'week', interval: 1, days: ['MO', 'TU', 'SU'], until: '2027-06-30' },
      TUESDAY,
    )
    const series = moveForm(form, TUESDAY, '2027-03-24', true)
    expect(series.days).toEqual(['TU', 'WE', 'MO'])
    expect(series.until).toBe('2027-07-01')
    const fresh = moveForm(form, TUESDAY, '2027-03-24', false)
    expect(fresh.days).toEqual(['MO', 'WE', 'SU'])
    expect(fresh.until).toBe('2027-06-30')
    expect(moveForm({ ...form, monthly: 'end' }, '2027-03-31', '2027-03-30', true).monthly).toBe(
      'last',
    )
  })

  it('says what is missing', () => {
    const form = { ...formOf(undefined, TUESDAY), every: 'week' as const }
    expect(problemOf(form, TUESDAY)).toBeNull()
    expect(problemOf({ ...form, interval: NaN }, TUESDAY)).toContain('how often')
    expect(problemOf({ ...form, ends: 'until', until: '' }, TUESDAY)).toContain('until when')
    expect(problemOf({ ...form, ends: 'until', until: '2027-03-22' }, TUESDAY)).toContain('before')
    expect(problemOf({ ...form, ends: 'count', count: 0 }, TUESDAY)).toContain('how many')
  })
})
