import { isWebVersion } from '@/lib/web'
import { isAppleTouch } from '@/web/installed'
import { PASTE } from '@/web/shared'
import { copyText } from '../messageActions'
import { Group, Row } from './kit'

/** How Atrium gets in the share menu of this phone or computer. */
export function ShareSettings() {
  if (isWebVersion && isAppleTouch()) return <IPhone />
  const hint = hintHere()
  if (!hint) return null
  return (
    <Group title="Share to Atrium" summary="From the share menu of your device" fold>
      <Row id="share" title="Send a screenshot or file to a chat" hint={hint} />
    </Group>
  )
}

function hintHere(): string | null {
  if (isWebVersion)
    return 'Install Atrium from the menu of your browser. It is then in the share menu, on Android with Chrome and on Windows with Edge.'
  if (window.atrium?.platform === 'darwin')
    return 'Press Share and choose Atrium. Not there? Turn it on in System Settings, under Login Items & Extensions, Sharing.'
  if (window.atrium?.platform === 'win32')
    return 'Right-click the file, choose Show more options, Send to, and then Atrium. For the Share button of Windows, install Atrium in the browser with Edge.'
  if (window.atrium?.platform === 'linux')
    return 'Right-click the file, choose Open with, and then Atrium. Not there? Choose it under other applications.'
  return null
}

function IPhone() {
  return (
    <Group
      title="Share to Atrium"
      summary="From the share menu of your device"
      fold
      hint="Apple keeps web apps out of the share menu, but a shortcut can be in it. You make it once, in the Shortcuts app."
    >
      <Row
        id="share"
        title="1. Make a shortcut called Atrium"
        hint="In its details, turn on Show in Share Sheet."
      />
      <Row title="2. Add the action Copy to Clipboard" hint="Let it copy the Shortcut Input." />
      <Row title="3. Add the action Open URLs" hint="With this address.">
        <button
          type="button"
          className="btn"
          onClick={() => copyText(`${location.origin}/${PASTE}`)}
        >
          Copy address
        </button>
      </Row>
      <Row
        title="4. Sign in once in Safari"
        hint="The shortcut opens Atrium there, not from your home screen. Choose “Stay signed in”. From then on: Share, Atrium, Paste, and choose the chat."
      />
    </Group>
  )
}
