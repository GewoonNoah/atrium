import { describe, expect, it } from 'vitest'
import { isMailId, parseBoxes, parseJob, parseMailBounds, parseMailSettings } from './mailWebArgs'

const box = {
  id: 'm1',
  name: 'Work',
  provider: 'outlook',
  url: 'https://outlook.office.com/mail/',
  session: 'm1',
}
const mail = { to: [{ email: 'a@example.com' }], cc: null, bcc: [], subject: 'Hi', text: 'Hello' }
const send = { id: 'j1', mailbox_id: 'm1', action: 'send', mail }

describe('parseBoxes', () => {
  it('takes good ones and drops unknown fields', () => {
    expect(parseBoxes([{ ...box, extra: 1 }])).toEqual([box])
    expect(parseBoxes([])).toEqual([])
  })
  it('refuses the whole list when one is wrong', () => {
    for (const wrong of [
      { id: '../../x' },
      { session: 'a/b' },
      { provider: 'yahoo' },
      { url: 'https://example.com/' },
      { url: 'http://outlook.office.com/' },
      { url: 'javascript:alert(1)' },
      { name: 5 },
    ]) {
      expect(parseBoxes([box, { ...box, id: 'm2', ...wrong }])).toBeNull()
    }
    expect(parseBoxes([box, box])).toBeNull()
    expect(parseBoxes({})).toBeNull()
  })
  it('takes any https address for an own server', () => {
    const own = { ...box, provider: 'owa', url: 'https://mail.example.org/owa/' }
    expect(parseBoxes([own])).toHaveLength(1)
    expect(parseBoxes([{ ...own, url: 'https://a:b@mail.example.org/owa/' }])).toBeNull()
  })
})

describe('settings, bounds and ids', () => {
  it('checks them', () => {
    expect(parseMailSettings({ awake: 2, checkMinutes: 5 })).toEqual({ awake: 2, checkMinutes: 5 })
    expect(parseMailSettings({ awake: 0, checkMinutes: 5 })).toEqual({ awake: 0, checkMinutes: 5 })
    expect(parseMailSettings({ awake: -1, checkMinutes: 5 })).toBeNull()
    expect(parseMailSettings({ awake: 11, checkMinutes: 5 })).toBeNull()
    expect(parseMailSettings({ awake: 2, checkMinutes: -1 })).toBeNull()
    expect(parseMailSettings({ awake: 2, checkMinutes: NaN })).toBeNull()
    expect(parseMailBounds({ x: 1, y: 2, width: 3, height: 4 })).not.toBeNull()
    expect(parseMailBounds({ x: 1, y: 2, width: -3, height: 4 })).toBeNull()
    expect(parseMailBounds({ x: Infinity, y: 2, width: 3, height: 4 })).toBeNull()
    expect(isMailId('')).toBe(false)
    expect(isMailId('__proto__/')).toBe(false)
  })
})

describe('parseJob', () => {
  it('takes a mail as the core sends it', () => {
    expect(parseJob({ ...send, mail: { ...mail, files: null, reply_to_id: '' } })?.mail).toEqual({
      ...{ to: [{ email: 'a@example.com' }], cc: [], bcc: [], subject: 'Hi', text: 'Hello' },
    })
  })
  it('takes the job that only gets the page ready', () => {
    expect(parseJob({ id: 'j1', mailbox_id: 'm1', action: 'warm' })).toMatchObject({
      action: 'warm',
    })
  })
  it('refuses what the page cannot do instead of leaving it out', () => {
    expect(parseJob({ ...send, mail: { ...mail, files: [{ name: 'x' }] } })).toBeNull()
    expect(parseJob({ ...send, mail: { ...mail, reply_to_id: 'x' } })).toBeNull()
    expect(parseJob({ ...send, mail: { ...mail, to: [] } })).toBeNull()
    expect(parseJob({ ...send, action: 'draft', mail: { ...mail, to: [] } })).not.toBeNull()
  })
  it('refuses more than one address in one recipient', () => {
    for (const email of ['a@example.com,b@example.com', 'a@example.com; b', 'a', 'a b@c.nl']) {
      expect(parseJob({ ...send, mail: { ...mail, to: [{ email }] } })).toBeNull()
    }
    expect(parseJob({ ...send, mail: { ...mail, subject: 'a\nb' } })).toBeNull()
  })
  it('takes files, formatting and a mail to send on', () => {
    const file = { name: 'a.pdf', type: 'application/pdf', data: 'aGk=' }
    expect(parseJob({ ...send, mail: { ...mail, files: [file] } })?.mail?.files).toEqual([file])
    for (const wrong of [{ name: 'a/b' }, { name: '' }, { data: '' }, { data: '<b>' }])
      expect(parseJob({ ...send, mail: { ...mail, files: [{ ...file, ...wrong }] } })).toBeNull()
    expect(parseJob({ ...send, mail, body: [['b', {}, 'x']] })?.body).toEqual([['b', {}, 'x']])
    expect(parseJob({ ...send, mail, body: [['script', {}, 'x']] })).toBeNull()
    const on = { ...send, key: 'k', forward: true, with: ['a.pdf'], mail: { ...mail, subject: '' } }
    expect(parseJob(on)).toMatchObject({ forward: true, with: ['a.pdf'] })
    expect(parseJob({ ...on, with: [5] })).toBeNull()
    expect(parseJob({ ...on, mail: { ...mail, subject: '', to: [] } })).toBeNull()
  })
  it('leaves the people of a draft to the page, and sends an answer only to people who are named', () => {
    const answer = { ...mail, to: [], subject: '' }
    const job = { ...send, action: 'draft', key: 'k', mail: answer }
    expect(parseJob({ ...job, reply_all: true })).toMatchObject({ key: 'k', reply_all: true })
    expect(parseJob(job)).toMatchObject({ reply_all: false })
    expect(parseJob({ ...job, action: 'send' })).toBeNull()
    const named = { ...answer, to: mail.to }
    expect(parseJob({ ...job, action: 'send', mail: named })).toMatchObject({ key: 'k' })
    expect(parseJob({ ...job, action: 'send', mail: { ...named, subject: 'Re' } })).toBeNull()
    expect(parseJob({ ...job, mail })).toBeNull()
    expect(parseJob({ ...job, mail: { ...answer, text: ' ' } })).toBeNull()
  })
  it('knows the folders and where a message was seen', () => {
    const job = { id: 'j', mailbox_id: 'm1' }
    expect(parseJob({ ...job, action: 'list', folder: 'archive' })?.folder).toBe('archive')
    expect(parseJob({ ...job, action: 'list', folder: 'toString' })).toBeNull()
    expect(parseJob({ ...job, action: 'recent' })).toEqual({ ...job, action: 'recent' })
    const check = { ...job, action: 'list', path: 'Inbox > Ann', check: true, limit: 5000 }
    expect(parseJob(check)).toMatchObject({ check: true, limit: 100 })
    expect(parseJob({ ...check, quiet: true })?.check).toBeUndefined()
    expect(parseJob({ ...check, path: '' })?.check).toBeUndefined()
    const near = { text: ' plan ', folder: 'archive', subject: '' }
    expect(parseJob({ ...job, action: 'read', key: 'k', near })?.near).toEqual({
      ...{ text: 'plan', folder: 'archive' },
    })
    expect(
      parseJob({ ...job, action: 'read', key: 'k', near: { folder: '../calendar' } }),
    ).toBeNull()
  })
  it('takes several mails to change, and a whole mail only to read', () => {
    const job = { id: 'j', mailbox_id: 'm1' }
    const tab = (value: unknown): unknown =>
      parseJob({ ...job, action: 'read', key: 'k', near: { tab: value } })?.near
    expect(tab('other')).toEqual({ tab: 'other' })
    expect(tab('found')).toBeUndefined()
    const keys = [{ key: 'a', near: { folder: 'archive' } }, { key: 'b' }, { key: 'a' }]
    expect(parseJob({ ...job, action: 'archive', keys })).toEqual({
      ...{ ...job, action: 'archive' },
      keys: [{ key: 'a', near: { folder: 'archive' } }, { key: 'b' }],
    })
    const many = (n: number): object[] => Array.from({ length: n }, (_, i) => ({ key: `k${i}` }))
    expect(parseJob({ ...job, action: 'seen', keys: many(25) })?.keys).toHaveLength(25)
    for (const wrong of [many(0), many(26), 'a', ['a'], [{ key: '' }], [{ key: 'x'.repeat(3000) }]])
      expect(parseJob({ ...job, action: 'seen', keys: wrong })).toBeNull()
    const lost = [{ key: 'a', near: { folder: '../calendar' } }]
    expect(parseJob({ ...job, action: 'trash', keys: lost })).toBeNull()
    expect(parseJob({ ...job, action: 'trash', key: 'a', keys })).toBeNull()
    expect(parseJob({ ...job, action: 'read', keys })).toBeNull()

    expect(parseJob({ ...job, action: 'read', key: 'k', whole: true })?.whole).toBe(true)
    expect(parseJob({ ...job, action: 'read', key: 'k', whole: 'yes' })).not.toHaveProperty('whole')
    expect(parseJob({ ...job, action: 'trash', key: 'k', whole: true })).not.toHaveProperty('whole')
  })
  it('moves only to a folder that is named, and gets files by their name', () => {
    const job = { id: 'j', mailbox_id: 'm1', key: 'k' }
    expect(parseJob({ ...job, action: 'move', to: ' Clients > Ann ' })?.to).toBe('Clients > Ann')
    expect(parseJob({ ...job, action: 'move', folder: 'inbox' })?.folder).toBe('inbox')
    expect(parseJob({ ...job, action: 'move', folder: 'junk' })?.folder).toBe('junk')
    expect(parseJob({ ...job, action: 'star' })).toEqual({ ...job, action: 'star' })
    for (const wrong of [{}, { to: ' ' }, { to: 5 }, { folder: 'trash' }, { to: 'x'.repeat(1001) }])
      expect(parseJob({ ...job, action: 'move', ...wrong })).toBeNull()
    expect(parseJob({ ...job, action: 'file', name: 'plan.pdf' })?.name).toBe('plan.pdf')
    for (const name of [undefined, '', ' ', 5, 'x'.repeat(301)])
      expect(parseJob({ ...job, action: 'file', name })).toBeNull()
    expect(parseJob({ ...job, action: 'pictures' })).toEqual({ ...job, action: 'pictures' })
    const inside = { ...job, action: 'pictures', cids: ['logo@1'] }
    expect(parseJob(inside)).toEqual(inside)
    for (const cids of ['logo', [''], [4], ['x'.repeat(1001)], Array(101).fill('a')])
      expect(parseJob({ ...inside, cids })).toBeNull()
    const several = { id: 'j', mailbox_id: 'm1', keys: [{ key: 'a' }] }
    expect(parseJob({ ...several, action: 'move', to: 'Ann' })?.keys).toHaveLength(1)
    expect(parseJob({ ...several, action: 'pictures' })).toBeNull()
    expect(parseJob({ ...several, action: 'file', name: 'plan.pdf' })).toBeNull()
  })
  it('needs a key or a text where there must be one', () => {
    const job = { id: 'j', mailbox_id: 'm1' }
    expect(parseJob({ ...job, action: 'read' })).toBeNull()
    expect(parseJob({ ...job, action: 'read', key: 'k' })).toEqual({
      ...job,
      action: 'read',
      key: 'k',
    })
    expect(parseJob({ ...job, action: 'search', text: ' ' })).toBeNull()
    expect(parseJob({ ...job, action: 'list', limit: 5000 })?.limit).toBe(100)
    expect(parseJob({ ...job, action: 'list' })?.limit).toBe(25)
    expect(parseJob({ ...job, action: 'constructor' })).toBeNull()
  })
})
