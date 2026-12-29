import type { AgentAct } from '@/api/types'

/** Stands with every choice that lets someone else's agent start yours. */
export const TRIGGER_WARNING =
  'Anyone in this chat can start your agent this way. It works with the permissions of that thread in T3 Code. Whether it may answer in the chat by itself is in Settings, AI and speech.'

/** What comes with an import of all older messages. */
export const importWarning = (askPhone: boolean): string =>
  askPhone
    ? 'WhatsApp shows “sync complete” on your phone for every 50 messages, so expect hundreds of notifications. You can pause it on the Numbers page.'
    : 'This can take days, and a network can limit or lock an account that asks for a lot. You can pause it on the Numbers page.'

export interface ActCopy {
  title: string
  button: string
  /** It removes something, or cannot be taken back. */
  danger?: boolean
}

/** Everyone is named: "and 3 others" would hide who is meant. */
export const nameList = (names: string[]): string => names.join(', ')

const eventName = (act: AgentAct): string => (act.event_was ?? act.event)?.title || 'Untitled'

/** The question for something an AI agent wants to do. */
export function actCopy(act: AgentAct): ActCopy {
  const chat = act.chat || 'this chat'
  const people = nameList(act.people ?? [])
  switch (act.kind) {
    case 'send':
      return { title: `Send this to ${chat}?`, button: 'Send' }
    case 'style':
      return {
        title: act.text
          ? act.chat
            ? `Keep this about how you write in ${chat}?`
            : 'Keep this about how you write?'
          : 'Remove what is kept about how you write?',
        button: act.text ? 'Keep' : 'Remove',
      }
    case 'trigger':
      return {
        title: `Start an agent when an agent writes in ${chat}?`,
        button: 'Turn on',
        danger: true,
      }
    case 'poll':
      return { title: `Start this poll in ${chat}?`, button: 'Send' }
    case 'location':
      return { title: `Share this place in ${chat}?`, button: 'Send' }
    case 'schedule':
      return { title: `Send this to ${chat} later?`, button: 'Schedule' }
    case 'reschedule':
      return { title: `Change this scheduled message to ${chat}?`, button: 'Change' }
    case 'forward':
      return { title: `Forward this to ${chat}?`, button: 'Forward' }
    case 'vote':
      return act.text
        ? { title: `Vote for this in ${chat}?`, button: 'Vote' }
        : { title: `Take back your vote in ${chat}?`, button: 'Take back' }
    case 'edit':
      return { title: `Change your message in ${chat}?`, button: 'Change' }
    case 'delete':
      return { title: `Delete this message in ${chat}?`, button: 'Delete', danger: true }
    case 'react':
      return { title: `React with ${act.text} in ${chat}?`, button: 'React' }
    case 'unreact':
      return { title: `Take back your ${act.text} in ${chat}?`, button: 'Take back' }
    case 'read_receipt':
      return { title: `Tell ${chat} that you read their messages?`, button: 'Continue' }
    case 'start_chat':
      return { title: `Start a chat with ${people}?`, button: 'Start chat' }
    case 'create_group':
      return act.name
        ? { title: `Make the group ${act.name}?`, button: 'Make group' }
        : { title: 'Make a group?', button: 'Make group' }
    case 'rename_group':
      return { title: `Rename ${chat} to ${act.name} for everyone?`, button: 'Rename' }
    case 'rename_chat':
    case 'rename_contact':
      return act.name
        ? { title: `Show ${chat} as ${act.name}, only for you?`, button: 'Rename' }
        : { title: `Show ${chat} with the name on the network again?`, button: 'Rename' }
    case 'merge_contacts':
      return { title: `Make one contact of ${people}?`, button: 'Merge' }
    case 'group_photo':
      return { title: `Change the photo of ${chat} for everyone?`, button: 'Change' }
    case 'remove_group_photo':
      return {
        title: `Remove the photo of ${chat} for everyone?`,
        button: 'Remove photo',
        danger: true,
      }
    case 'add_member':
      return { title: `Add ${people} to ${chat}?`, button: 'Add' }
    case 'remove_member':
      return { title: `Remove ${people} from ${chat}?`, button: 'Remove', danger: true }
    case 'leave':
      return { title: `Leave ${chat}?`, button: 'Leave group', danger: true }
    case 'accept':
      return { title: `Accept the message request of ${chat}?`, button: 'Accept' }
    case 'block':
      return act.report
        ? { title: `Block and report ${chat}?`, button: 'Block and report', danger: true }
        : { title: `Block ${chat}?`, button: 'Block', danger: true }
    case 'unblock':
      return { title: `Unblock ${chat}?`, button: 'Unblock' }
    case 'disappearing':
      return act.seconds
        ? { title: `Turn on disappearing messages in ${chat}?`, button: 'Turn on' }
        : { title: `Turn off disappearing messages in ${chat}?`, button: 'Turn off' }
    case 'delete_chat':
      return {
        title: `Delete the chat ${chat}, also on the network?`,
        button: 'Delete chat',
        danger: true,
      }
    case 'remove_chat':
      return {
        title: `Delete the chat ${chat} only from Atrium?`,
        button: 'Delete chat',
        danger: true,
      }
    case 'add_event':
      return { title: `Put ${eventName(act)} in your calendar?`, button: 'Add' }
    case 'change_event':
      return { title: `Change ${eventName(act)} in your calendar?`, button: 'Change' }
    case 'change_series':
      return {
        title: `Change ${eventName(act)} in your calendar, every time it repeats?`,
        button: 'Change',
      }
    case 'delete_event':
      return {
        title: `Delete ${eventName(act)} from your calendar?`,
        button: 'Delete',
        danger: true,
      }
    case 'delete_series':
      return {
        title: `Delete ${eventName(act)} from your calendar, every time it repeats?`,
        button: 'Delete',
        danger: true,
      }
    case 'save_rule':
      return act.rule?.id
        ? { title: `Change the rule ${act.rule.name}?`, button: 'Change' }
        : { title: `Make the rule ${act.rule?.name ?? ''}?`, button: 'Add' }
    case 'work_status':
      return { title: 'Change what your colleagues see?', button: 'Change' }
    case 'topic':
      return act.text
        ? { title: `Change the description of ${chat} for everyone?`, button: 'Change' }
        : {
            title: `Remove the description of ${chat} for everyone?`,
            button: 'Remove',
            danger: true,
          }
    case 'admin':
      return { title: `Make ${people} admin of ${chat}?`, button: 'Make admin', danger: true }
    case 'remove_admin':
      return { title: `Make ${people} no longer admin of ${chat}?`, button: 'Remove', danger: true }
    case 'invite_link':
      return { title: `Give your AI agent the invite link of ${chat}?`, button: 'Allow' }
    case 'reset_invite_link':
      return {
        title: `Make a new invite link for ${chat}? The old one stops working.`,
        button: 'New link',
        danger: true,
      }
    case 'join_request':
      return { title: `Let ${people} in ${chat}?`, button: 'Let in' }
    case 'refuse_join':
      return { title: `Refuse ${people} in ${chat}?`, button: 'Refuse', danger: true }
    case 'join':
      return { title: 'Join the group behind this link?', button: 'Join' }
    case 'join_invite':
      return { title: `Join the group ${act.name ?? ''}?`, button: 'Join' }
    case 'press':
      return { title: `Press “${act.name ?? ''}” in ${chat}?`, button: 'Continue' }
    case 'contacts':
      return { title: `Share this contact in ${chat}?`, button: 'Send' }
    case 'import_history':
      return { title: 'Get all your older messages?', button: 'Get them' }
    case 'install_update':
      return { title: 'Install the update and restart Atrium?', button: 'Restart' }
    default:
      // A newer core can ask something this window does not know. Never guess.
      return {
        title: `Let your AI agent do “${act.kind}” in ${chat}?`,
        button: 'Allow',
        danger: true,
      }
  }
}
