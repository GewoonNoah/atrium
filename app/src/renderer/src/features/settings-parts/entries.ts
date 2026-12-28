import { hapticsBy } from '@/lib/haptics'
import { hotkeysHere } from '@/lib/hotkeys'
import { canTakeMailLinks } from '@/lib/mailLinks'
import { isWebVersion } from '@/lib/web'
import type { SettingsSection } from '@/store/types'
import type { SettingEntry } from './kit'

/** Hands-free belongs to the computer with the core, and a browser cannot reach that part of it. */
export const isHere = (section: SettingsSection): boolean =>
  !isWebVersion || section !== 'handsfree'

/** Settings of the program on the computer, or of what only that computer may change. */
const ONLY_IN_APP = new Set([
  'move-accounts',
  'mail-awake',
  'mail-check',
  'mail-index',
  'agents',
  'agents-mail',
  'web-access',
  'web-mail',
  'global-hotkey',
  'speech-model',
  'voice-text',
  'tray',
  'login',
  'proxy',
  'backup',
  'restore',
  'auto-update',
  'beta-updates',
])

const ENTRIES: SettingEntry[] = [
  {
    id: 'add-account',
    section: 'accounts',
    title: 'Add account',
    words: 'connect sign in whatsapp telegram network',
  },
  {
    id: 'move-accounts',
    section: 'accounts',
    title: 'Bring accounts over from another app',
    words: 'beeper import switch migrate transfer move texts',
  },
  {
    id: 'add-mailbox',
    section: 'accounts',
    title: 'Mailboxes',
    words: 'mail email outlook gmail imap add password',
  },
  {
    id: 'add-calendar',
    section: 'accounts',
    title: 'Calendars',
    words: 'agenda appointments google icloud outlook caldav ical infaris nextcloud events connect',
  },
  {
    id: 'mail-in-inbox',
    section: 'accounts',
    title: 'Mail among your chats',
    words: 'email merge combine one list together unified inbox',
  },
  {
    id: 'mail-images',
    section: 'accounts',
    title: 'Load pictures in mail',
    words: 'images photos internet remote external tracking tracker pixel privacy sender',
  },
  {
    id: 'mail-awake',
    section: 'accounts',
    title: 'Web mailboxes that stay awake',
    words: 'mail outlook memory sleep',
  },
  {
    id: 'mail-check',
    section: 'accounts',
    title: 'Look for new mail in the others',
    words: 'mail outlook interval minutes unread check',
  },
  {
    id: 'mail-index',
    section: 'accounts',
    title: 'Search all mail on this computer',
    words: 'mail find archive offline index disk',
  },
  {
    id: 'mail-links',
    section: 'accounts',
    title: 'Open mail links in Atrium',
    words: 'mailto default app email address',
  },
  {
    id: 'agents-mail',
    section: 'extras',
    title: 'What agents may do with your mail',
    words: 'mcp ai claude codex read send email permission',
  },
  {
    id: 'agents',
    section: 'extras',
    title: 'Let AI agents use Atrium',
    words:
      'mcp cli command line terminal send read messages permission claude code codex assistant connect automate',
  },
  {
    id: 'theme',
    section: 'appearance',
    title: 'Theme',
    words: 'light dark system warm dim black night infaris zinc t3 code',
  },
  {
    id: 'accent',
    section: 'appearance',
    title: 'Accent colour',
    words: 'colour color highlight custom',
  },
  {
    id: 'colours',
    section: 'appearance',
    title: 'Your own colours',
    words: 'colour color background bg side bar sidebar messages bubbles text custom hex theme',
  },
  { id: 'text-size', section: 'appearance', title: 'Text size', words: 'font bigger smaller zoom' },
  {
    id: 'density',
    section: 'appearance',
    title: 'Density',
    words: 'compact comfortable spacing tight',
  },
  {
    id: 'message-style',
    section: 'appearance',
    title: 'Message style',
    words: 'bubbles flat lines',
  },
  {
    id: 'bubble-width',
    section: 'appearance',
    title: 'Message width',
    words: 'bubble narrow wide',
  },
  {
    id: 'chat-bg',
    section: 'appearance',
    title: 'Chat background',
    words: 'pattern dots lines wallpaper picture photo image own',
  },
  { id: 'avatars', section: 'appearance', title: 'Pictures in chats', words: 'avatars photos' },
  { id: 'big-emoji', section: 'appearance', title: 'Large emoji', words: 'jumbo only emoji' },
  {
    id: 'link-previews',
    section: 'appearance',
    title: 'Previews of links',
    words: 'card url website picture',
  },
  {
    id: 'phone-bar',
    section: 'appearance',
    title: 'Bar at the bottom of a phone',
    words: 'navigation tabs menu buttons customize order mobile',
  },
  { id: 'corners', section: 'appearance', title: 'Corners', words: 'round square soft radius' },
  {
    id: 'font',
    section: 'appearance',
    title: 'Font',
    words: 'typeface inter system dyslexia readable',
  },
  {
    id: 'emoji-style',
    section: 'appearance',
    title: 'Emoji style',
    words: 'emoticons smileys apple iphone google noto microsoft twitter twemoji font',
  },
  { id: 'logos', section: 'appearance', title: 'Network logos', words: 'badges icons size' },
  {
    id: 'logo-tone',
    section: 'appearance',
    title: 'Logo colours',
    words: 'badges icons quiet grey monochrome brand',
  },
  {
    id: 'account-photos',
    section: 'appearance',
    title: 'Photos of your accounts',
    words: 'avatar profile picture letter badge side bar',
  },
  { id: 'clock', section: 'appearance', title: 'Clock', words: 'time 12 24 hour am pm' },
  {
    id: 'calendar-style',
    section: 'appearance',
    title: 'Calendar',
    words: 'agenda events colour soft solid outline hour height weekend week number start monday',
  },
  { id: 'inbox-width', section: 'appearance', title: 'Inbox width', words: 'list sidebar wider' },
  {
    id: 'panel-side',
    section: 'appearance',
    title: 'Details panel side',
    words: 'left right contact',
  },
  {
    id: 'look-code',
    section: 'appearance',
    title: 'Share or import a look',
    words: 'export import copy paste code',
  },
  {
    id: 'sync',
    section: 'sync',
    title: 'Sign in to sync',
    words: 'account other computer settings labels recovery key backup',
  },
  {
    id: 'cloud',
    section: 'cloud',
    title: 'Atrium in the cloud',
    words: 'server always on laptop computer off web hosted',
  },
  {
    id: 'web-access',
    section: 'cloud',
    title: 'Open this computer elsewhere',
    words: 'web website online phone anywhere remote',
  },
  {
    id: 'web-mail',
    section: 'cloud',
    title: 'Mail in the browser too',
    words: 'web website online phone mailbox remote',
  },
  {
    id: 'mirror',
    section: 'accounts',
    title: 'Repeat pin, mute and unread on the network',
    words: 'sync phone whatsapp pin mute',
  },
  {
    id: 'read-privately',
    section: 'privacy',
    title: 'Read privately by default',
    words: 'incognito private always every chat receipts typing',
  },
  {
    id: 'hide-receipts',
    section: 'privacy',
    title: 'Hide read receipts',
    words: 'seen blue ticks incognito private',
  },
  {
    id: 'hide-typing',
    section: 'privacy',
    title: 'Hide that I am typing',
    words: 'typing indicator incognito',
  },
  { id: 'hide-deleted', section: 'privacy', title: 'Hide deleted messages', words: 'removed' },
  {
    id: 'app-lock',
    section: 'privacy',
    title: 'Lock Atrium with a passcode',
    words:
      'password pin code digits security protect app lock screen idle away recovery forgot face id touch id fingerprint biometrics windows hello',
  },
  {
    id: 'privacy-screen',
    section: 'privacy',
    title: 'Hide Atrium when it is not in front',
    words: 'blur screen share sharing presentation meeting shoulder look away unfocused window',
  },
  {
    id: 'keep-vanishing',
    section: 'privacy',
    title: 'Keep view-once and disappearing messages',
    words: 'save encrypted timer expire',
  },
  {
    id: 'typed',
    section: 'privacy',
    title: 'Show who typed, but sent nothing',
    words: 'typing indicator gave up draft unsent',
  },
  {
    id: 'typed-online',
    section: 'privacy',
    title: 'Also when no chat is open',
    words: 'typing online whatsapp messenger presence always every chat',
  },
  {
    id: 'notify',
    section: 'notifications',
    title: 'Notify me about new messages',
    words: 'alerts desktop',
  },
  {
    id: 'preview',
    section: 'notifications',
    title: 'Show message text',
    words: 'preview notification hide',
  },
  {
    id: 'notify-reactions',
    section: 'notifications',
    title: 'Reactions to your messages',
    words: 'emoji like heart notify alert',
  },
  {
    id: 'copy-codes',
    section: 'notifications',
    title: 'Copy sign-in codes by themselves',
    words: 'otp 2fa verification clipboard sms automatic',
  },
  { id: 'sound', section: 'notifications', title: 'Sound for new messages', words: 'tone ding' },
  {
    id: 'quiet',
    section: 'notifications',
    title: 'Pause notifications',
    words: 'pause quiet silence mute focus',
  },
  {
    id: 'quiet-hours',
    section: 'notifications',
    title: 'Quiet hours',
    words: 'night sleep schedule every day do not disturb silence evening weekend',
  },
  {
    id: 'chat-notices',
    section: 'notifications',
    title: 'Chats with their own settings',
    words: 'muted mentions low priority sound exceptions per chat',
  },
  {
    id: 'enter-sends',
    section: 'writing',
    title: 'Send with Enter or Ctrl and Enter',
    words: 'new line return key cmd',
  },
  {
    id: 'format-bar',
    section: 'writing',
    title: 'Formatting buttons',
    words: 'bold italic strikethrough code toolbar selection',
  },
  { id: 'spellcheck', section: 'writing', title: 'Check spelling', words: 'spell typo red line' },
  {
    id: 'smileys',
    section: 'writing',
    title: 'Turn smileys into emoji',
    words: 'emoticon convert automatic',
  },
  {
    id: 'clean-links',
    section: 'writing',
    title: 'Clean links',
    words: 'tracking tracker utm fbclid paste url privacy follow',
  },
  { id: 'undo-send', section: 'writing', title: 'Undo send', words: 'take back delay' },
  {
    id: 'play-next-voice',
    section: 'shortcuts',
    title: 'Play voice messages one after another',
    words: 'audio autoplay next automatic',
  },
  {
    id: 'read-on-archive',
    section: 'shortcuts',
    title: 'Mark as read when you archive',
    words: 'unread automatic',
  },
  {
    id: 'quick-reactions',
    section: 'shortcuts',
    title: 'Your reactions',
    words: 'emoji favourite like heart thumb quick',
  },
  {
    id: 'reaction-click',
    section: 'shortcuts',
    title: 'Click on a reaction',
    words: 'emoji who toggle',
  },
  {
    id: 'hover-emoji',
    section: 'shortcuts',
    title: 'Reactions when you point at a message',
    words: 'hover emoji toolbar',
  },
  {
    id: 'hover-buttons',
    section: 'shortcuts',
    title: 'Buttons when you point at a message',
    words: 'hover toolbar reply forward copy bookmark',
  },
  {
    id: 'double-click',
    section: 'shortcuts',
    title: 'Double click beside a message',
    words: 'reply mouse gesture',
  },
  {
    id: 'double-click-text',
    section: 'shortcuts',
    title: 'Double click on the text of a message',
    words: 'like mouse gesture word',
  },
  {
    id: 'middle-click',
    section: 'shortcuts',
    title: 'Middle mouse button on a message',
    words: 'wheel click gesture',
  },
  {
    id: 'swipe-reply',
    section: 'shortcuts',
    title: 'Swipe to answer',
    words: 'trackpad reply gesture two fingers',
  },
  {
    id: 'row-actions',
    section: 'shortcuts',
    title: 'Buttons when you point at a chat',
    words: 'hover inbox archive read pin mute',
  },
  {
    id: 'row-double-click',
    section: 'shortcuts',
    title: 'Double click on a chat',
    words: 'inbox mouse window gesture',
  },
  {
    id: 'row-middle-click',
    section: 'shortcuts',
    title: 'Middle mouse button on a chat',
    words: 'inbox wheel gesture',
  },
  {
    id: 'row-swipe-left',
    section: 'shortcuts',
    title: 'Swipe a chat to the left or right',
    words: 'inbox trackpad archive gesture',
  },
  {
    id: 'haptics',
    section: 'shortcuts',
    title: 'Haptic feedback',
    words: 'vibrate vibration tick phone swipe touch trillen',
  },
  {
    id: 'writing-style',
    section: 'writing',
    title: 'Your writing style',
    words: 'tone voice ai agent analyse how i write',
  },
  {
    id: 'snippets',
    section: 'writing',
    title: 'Snippets',
    words: 'canned replies templates text shortcuts slash',
  },
  { id: 'new-label', section: 'writing', title: 'Labels', words: 'tags order edit create' },
  {
    id: 'new-rule',
    section: 'rules',
    title: 'Rules for chats',
    words: 'filter automatic label archive mute sort automation',
  },
  ...(isWebVersion
    ? [
        {
          id: 'push',
          section: 'notifications' as const,
          title: 'Notifications on this device',
          words: 'push phone iphone android browser alerts',
        },
      ]
    : []),
  {
    id: 'alert-words',
    section: 'notifications',
    title: 'Words that always notify',
    words: 'keyword name mention alert muted highlight',
  },
  {
    id: 'global-hotkey',
    section: 'shortcuts',
    title: 'Show Atrium from anywhere',
    words: 'global hotkey shortcut keyboard',
  },
  {
    id: 'speech-model',
    section: 'extras',
    title: 'Speech as text',
    words: 'voice messages transcribe transcription speech model whisper download mp3 hands-free',
  },
  {
    id: 'voice-text',
    section: 'extras',
    title: 'Turn new voice messages into text',
    words: 'transcribe automatic',
  },
  {
    id: 'ai-url',
    section: 'extras',
    title: 'AI service address',
    words: 'openai summary translate',
  },
  { id: 'ai-model', section: 'extras', title: 'AI model', words: 'gpt summarise' },
  {
    id: 'ai-transcribe',
    section: 'extras',
    title: 'Voice message model',
    words: 'transcribe whisper speech',
  },
  { id: 'ai-language', section: 'extras', title: 'AI language', words: 'translate summary' },
  { id: 'ai-key', section: 'extras', title: 'AI key', words: 'api key secret token sleutel' },
  {
    id: 'hf-on',
    section: 'handsfree',
    title: 'Hands-free',
    words: 'voice talk speak listen microphone airpods speakers stem praten',
  },
  { id: 'hf-wake', section: 'handsfree', title: 'Listen for “Atrium”', words: 'wake word always' },
  { id: 'hf-voice', section: 'handsfree', title: 'Voice', words: 'speech speed language' },
  {
    id: 'hf-agents',
    section: 'handsfree',
    title: 'Start agents in T3 Code by voice',
    words: 'coding agent project',
  },
  {
    id: 'hf-phone',
    section: 'handsfree',
    title: 'Use your phone, watch and AirPods',
    words: 'siri shortcuts android iphone apple watch homepod tunnel tailscale cloudflare',
  },
  { id: 'hf-push', section: 'handsfree', title: 'Notify my phone', words: 'ntfy push agent done' },
  {
    id: 'giphy-key',
    section: 'writing',
    title: 'Giphy key',
    words: 'gif gifs api key add search sleutel toevoegen',
  },
  { id: 'tray', section: 'system', title: 'Keep running in the tray', words: 'background close' },
  { id: 'login', section: 'system', title: 'Open at login', words: 'startup autostart boot' },
  { id: 'proxy', section: 'system', title: 'Proxy', words: 'network socks vpn' },
  {
    id: 'share',
    section: 'system',
    title: 'Share to Atrium',
    words: 'share menu sheet send to screenshot file iphone android shortcut extension',
  },
  {
    id: 'ui-language',
    section: 'system',
    title: 'Interface language',
    words:
      'english dutch nederlands german deutsch french français spanish español taal sprache langue idioma translation',
  },
  {
    id: 'backup',
    section: 'system',
    title: 'Make a backup',
    words: 'save copy encrypted password',
  },
  {
    id: 'restore',
    section: 'system',
    title: 'Restore a backup',
    words: 'import move new computer',
  },
  { id: 'storage', section: 'system', title: 'Storage', words: 'disk space media clean up' },
  { id: 'export', section: 'system', title: 'Export a chat', words: 'save backup download' },
  {
    id: 'star',
    section: 'about',
    title: 'Give Atrium a star on GitHub',
    words: 'support rate review like',
  },
  { id: 'update', section: 'about', title: 'Check for updates', words: 'version new release' },
  { id: 'auto-update', section: 'about', title: 'Update automatically', words: 'download version' },
  { id: 'beta-updates', section: 'about', title: 'Get betas', words: 'beta stable version early' },
  {
    id: 'whats-new',
    section: 'about',
    title: 'What’s new',
    words: 'changelog changes release notes',
  },
  { id: 'licence', section: 'about', title: 'Licence', words: 'agpl open source' },
  {
    id: 'notices',
    section: 'about',
    title: 'Open source notices',
    words: 'licences libraries credits',
  },
  ...hotkeysHere.map<SettingEntry>((h) => ({
    id: `hotkey-${h.id}`,
    section: 'shortcuts',
    title: h.label,
    words: 'hotkey keyboard toets sneltoets',
  })),
]

/** Every setting that the search in Settings and the command bar can find. */
export const SETTING_ENTRIES = ENTRIES.filter(
  (e) =>
    isHere(e.section) &&
    (e.id !== 'haptics' || hapticsBy() !== null) &&
    (!isWebVersion || (!ONLY_IN_APP.has(e.id) && (e.id !== 'mail-links' || canTakeMailLinks()))),
)

/** Without the keys of the shortcuts: those have the names of the commands that the bar lists. */
export const COMMAND_BAR_SETTINGS = SETTING_ENTRIES.filter((e) => !e.id.startsWith('hotkey-'))
