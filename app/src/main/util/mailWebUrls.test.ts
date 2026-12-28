import { describe, expect, it } from 'vitest'
import {
  atSentItems,
  canUsePasskeys,
  composeUrl,
  folderUrl,
  gmailSearchUrl,
  isAdvertisement,
  isDeadSignIn,
  mailPartition,
  messageUrl,
  onProvider,
  partitionFolder,
  popupTarget,
  sharedAddress,
  signInUrl,
  viewBounds,
} from './mailWebUrls'

const outlook = { provider: 'outlook', url: 'https://outlook.office.com/mail/' } as const
const shared = {
  provider: 'outlook',
  url: 'https://outlook.office.com/mail/info@example.com/',
} as const
const live = { provider: 'outlook-live', url: 'https://outlook.live.com/mail/' } as const
const gmail = { provider: 'gmail-web', url: 'https://mail.google.com/mail/' } as const
const owa = { provider: 'owa', url: 'https://mail.example.com/owa/' } as const
const at = 'https://outlook.office.com/mail/inbox'

describe('atSentItems', () => {
  it('only accepts the sent folder of this mailbox and conversations inside it', () => {
    const url = 'https://outlook.cloud.microsoft/mail/info@example.com/sentitems'
    expect(atSentItems(shared, url)).toBe(true)
    expect(atSentItems(shared, url + '/id/123')).toBe(true)
    expect(atSentItems(outlook, url)).toBe(false)
    expect(atSentItems(shared, url + '-old')).toBe(false)
    expect(atSentItems(shared, url.replace('outlook.cloud.microsoft', 'example.com'))).toBe(false)
  })
})

describe('canUsePasskeys', () => {
  it('keeps Microsoft from waiting for a passkey that Atrium cannot get', () => {
    expect(canUsePasskeys(outlook, 'win32')).toBe(true)
    expect(canUsePasskeys(outlook, 'darwin')).toBe(false)
    expect(canUsePasskeys(live, 'linux')).toBe(false)
    expect(canUsePasskeys(gmail, 'linux')).toBe(true)
  })
})

describe('onProvider', () => {
  it('knows the hosts of each provider, over https only', () => {
    expect(onProvider(outlook, 'https://outlook.cloud.microsoft/mail/')).toBe(true)
    expect(onProvider(outlook, 'http://outlook.office.com/mail/')).toBe(false)
    expect(onProvider(outlook, 'https://outlook.office.com.evil.example/')).toBe(false)
    expect(onProvider(outlook, 'https://me@outlook.office.com/')).toBe(false)
    expect(onProvider(outlook, 'https://mail.google.com/mail/')).toBe(false)
    expect(onProvider(owa, 'https://mail.example.com/owa/?a')).toBe(true)
    expect(onProvider(owa, 'https://www.example.com/owa/')).toBe(false)
  })
})

it('knows a sign-in that cannot go on', () => {
  const error = 'AADSTS900561: The endpoint only accepts POST requests. Received a GET request.'
  expect(isDeadSignIn('https://login.microsoftonline.com/common/login', error)).toBe(true)
  expect(isDeadSignIn('https://login.microsoftonline.com/common/login', 'Sign in')).toBe(false)
  expect(isDeadSignIn('https://login.microsoftonline.com.evil.example/', error)).toBe(false)
  expect(isDeadSignIn(at, error)).toBe(false)
})

describe('popupTarget', () => {
  it('keeps the provider and sign-in pages in a window with the same session', () => {
    expect(popupTarget(outlook, '', at)).toBe('window')
    expect(popupTarget(outlook, 'about:blank', at)).toBe('window')
    expect(popupTarget(outlook, `${at}/id/x`, at)).toBe('window')
    expect(popupTarget(outlook, 'https://login.microsoftonline.com/x', at)).toBe('window')
  })
  it('keeps a second step of the sign-in of an organisation', () => {
    const idp = 'https://sso.example.org/start'
    expect(popupTarget(outlook, 'https://sso.example.org/two', idp)).toBe('window')
    expect(popupTarget(outlook, 'https://other.example.org/', idp)).toBe('browser')
  })
  it('gives links in a mail to the browser', () => {
    expect(popupTarget(outlook, 'https://eur01.safelinks.protection.outlook.com/?u=x', at)).toBe(
      'browser',
    )
    expect(popupTarget(gmail, 'https://www.google.com/url?q=x', gmail.url)).toBe('browser')
    expect(popupTarget(outlook, 'http://example.com/', at)).toBe('browser')
    expect(popupTarget(outlook, 'mailto:a@example.com', at)).toBe('browser')
  })
  it('opens nothing else', () => {
    for (const url of ['file:///etc/passwd', 'javascript:1', 'atrium://app/', 'ms-word:x', 'x']) {
      expect(popupTarget(outlook, url, at)).toBe('deny')
    }
  })
})

describe('addresses', () => {
  it('finds folders, on the host where the page is now', () => {
    expect(folderUrl(outlook, 'sent')).toBe('https://outlook.office.com/mail/sentitems')
    expect(folderUrl(outlook, 'inbox', 'https://outlook.cloud.microsoft/mail/')).toBe(
      'https://outlook.cloud.microsoft/mail/inbox',
    )
    expect(folderUrl(outlook, 'inbox', 'https://login.microsoftonline.com/')).toBe(
      'https://outlook.office.com/mail/inbox',
    )
    expect(folderUrl(shared, 'drafts')).toBe(
      'https://outlook.office.com/mail/info@example.com/drafts',
    )
    expect(folderUrl(owa, 'sent')).toBe('https://mail.example.com/owa/?path=/mail/sentitems')
    expect(folderUrl(outlook, 'archive')).toBe('https://outlook.office.com/mail/archive')
    expect(folderUrl(outlook, 'trash')).toBe('https://outlook.office.com/mail/deleteditems')
    expect(folderUrl(gmail, 'archive')).toBe('https://mail.google.com/mail/#search/in%3Aarchive')
    expect(folderUrl(gmail, 'sent', 'https://mail.google.com/mail/u/2/#inbox')).toBe(
      'https://mail.google.com/mail/u/2/#sent',
    )
  })
  it('opens a message only by a key that can be one', () => {
    expect(messageUrl(outlook, 'AAQkADk0+/abcdefghij=')).toBe(
      'https://outlook.office.com/mail/inbox/id/AAQkADk0%2B%2Fabcdefghij%3D',
    )
    expect(messageUrl(outlook, '../../calendar')).toBeNull()
    expect(messageUrl(gmail, '18f0a')).toBe('https://mail.google.com/mail/#all/18f0a')
    expect(messageUrl(gmail, 'x/../y')).toBeNull()
    expect(messageUrl(owa, 'AAQkADk0abcdefghijklmnop')).toBeNull()
  })
  it('writes a mail with every character as it is', () => {
    const mail = {
      to: [{ email: 'a+b@example.com' }, { email: 'c@example.com' }],
      cc: [],
      bcc: [{ email: 'd@example.com' }],
      subject: 'One & two = 3 + 4',
      text: 'a\nb #1',
    }
    expect(composeUrl(outlook, mail)).toBe(
      'https://outlook.office.com/mail/deeplink/compose?to=a%2Bb%40example.com%2Cc%40example.com&bcc=d%40example.com&subject=One%20%26%20two%20%3D%203%20%2B%204&body=a%0Ab%20%231',
    )
    const inGmail = new URL(composeUrl(gmail, mail)).searchParams
    expect([inGmail.get('view'), inGmail.get('su')]).toEqual(['cm', mail.subject])
    expect(composeUrl(owa, mail)).toContain('/owa/?path=/mail/action/compose&to=')
    expect(composeUrl(outlook, { ...mail, text: 'x'.repeat(2000) })).not.toContain('body=')
  })
  it('searches in Gmail', () => {
    expect(gmailSearchUrl(gmail, 'a/b c')).toBe('https://mail.google.com/mail/#search/a%2Fb%20c')
    expect(gmailSearchUrl(gmail, 'plan', '', 'archive')).toBe(
      'https://mail.google.com/mail/#search/in%3Aarchive%20plan',
    )
  })
  it('reads the address of a shared mailbox', () => {
    expect(sharedAddress(shared)).toBe('info@example.com')
    expect(sharedAddress(outlook)).toBeNull()
  })
  it('knows an advertisement from a sign-in', () => {
    expect(isAdvertisement('https://www.microsoft.com/en-us/microsoft-365/outlook/')).toBe(true)
    expect(isAdvertisement('https://workspace.google.com/gmail/')).toBe(true)
    expect(isAdvertisement('https://accounts.google.com/x')).toBe(false)
    expect(isAdvertisement('https://login.microsoft.com/x')).toBe(false)
    expect(signInUrl(live)).toContain('nlp=1')
    expect(signInUrl(outlook)).toBeNull()
  })
  it('names a session and its folder', () => {
    expect(mailPartition('mAb1')).toBe('persist:mail-mAb1')
    expect(partitionFolder('mAb1')).toBe('mail-mab1')
  })
})

describe('viewBounds', () => {
  it('follows the zoom without a gap or overlap', () => {
    const content = { width: 1500, height: 900 }
    expect(viewBounds({ x: 100, y: 40, width: 800, height: 500 }, 1.25, content)).toEqual({
      ...{ x: 125, y: 50, width: 1000, height: 625 },
    })
  })
  it('stays inside the window', () => {
    const content = { width: 1000, height: 600 }
    expect(viewBounds({ x: -10, y: 500, width: 5000, height: 500 }, 1, content)).toEqual({
      ...{ x: 0, y: 500, width: 1000, height: 100 },
    })
    expect(viewBounds({ x: 2000, y: 0, width: 10, height: 10 }, 1, content).width).toBe(0)
  })
})
