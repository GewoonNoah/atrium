import { useStore } from '@/store'
import { CoderDialog, NewCoderDialog } from './coder/CoderDialogs'
import { AgentsDialog } from './dialogs/AgentsDialog'
import {
  AddMemberDialog,
  BroadcastDialog,
  ForwardDialog,
  ShareContactDialog,
  MergeDialog,
  NewChatDialog,
  RenameDialog,
} from './dialogs/ChatDialogs'
import { JoinRequestsDialog, TopicDialog } from './dialogs/GroupDialogs'
import { ConfirmDialog, LocationDialog, PollDialog, SummaryDialog } from './dialogs/ContentDialogs'
import { EditChatDialog } from './dialogs/EditChat'
import { DeletedDialog } from './dialogs/DeletedDialog'
import { LabelDialog, LabelsDialog } from './dialogs/LabelDialogs'
import { ChatRuleDialog } from './dialogs/ChatRuleDialog'
import { BookmarksDialog, EditsDialog, RemindersDialog } from './dialogs/ListDialogs'
import { MessageInfoDialog } from './dialogs/MessageInfo'
import { PollVotesDialog } from './dialogs/PollVotes'
import { ShortcutsDialog } from './dialogs/ShortcutsDialog'
import { SendContactsDialog } from './dialogs/SendContacts'
import { SpacesDialog } from './dialogs/SpacesDialog'
import { WorkStatusDialog } from './dialogs/WorkStatusDialog'
import { StyleDialog } from './dialogs/StyleDialog'
import { T3Dialog } from './dialogs/T3Dialog'
import {
  GoToDateDialog,
  RemindDialog,
  RescheduleDialog,
  ScheduleDialog,
  SnoozeDialog,
} from './dialogs/TimeDialogs'

/** The one dialog that is open, if any. Other areas open these with `openDialog({ type })`. */
export function Dialogs() {
  const dialog = useStore((s) => s.dialog)
  if (!dialog) return null
  switch (dialog.type) {
    case 'snooze':
      return <SnoozeDialog chatKey={dialog.key} />
    case 'go-date':
      return <GoToDateDialog />
    case 'remind':
      return <RemindDialog message={dialog.message} at={dialog.at} />
    case 'reminders':
      return <RemindersDialog />
    case 'bookmarks':
      return <BookmarksDialog />
    case 'shortcuts':
      return <ShortcutsDialog />
    case 'merge':
      return <MergeDialog chatKey={dialog.key} />
    case 'new-chat':
      return <NewChatDialog />
    case 'new-coder':
      return <NewCoderDialog />
    case 'coder':
      return <CoderDialog chatId={dialog.chatId} />
    case 'add-member':
      return <AddMemberDialog chatId={dialog.chatId} />
    case 'topic':
      return <TopicDialog chatId={dialog.chatId} />
    case 'join-requests':
      return <JoinRequestsDialog chatId={dialog.chatId} />
    case 'edit-chat':
      return <EditChatDialog chatKey={dialog.key} />
    case 'rename':
      return <RenameDialog chatKey={dialog.key} />
    case 'broadcast':
      return <BroadcastDialog />
    case 't3':
      return <T3Dialog chatKey={dialog.key} message={dialog.message} />
    case 'style':
      return <StyleDialog chatKey={dialog.key} />
    case 'agents':
      return <AgentsDialog chatKey={dialog.key} />
    case 'forward':
      return <ForwardDialog message={dialog.message} more={dialog.more} />
    case 'share-contact':
      return <ShareContactDialog contact={dialog.contact} />
    case 'poll':
      return <PollDialog chatId={dialog.chatId} out={dialog.out} />
    case 'location':
      return <LocationDialog chatId={dialog.chatId} />
    case 'send-contacts':
      return <SendContactsDialog chatId={dialog.chatId} />
    case 'schedule':
      return (
        <ScheduleDialog
          chatId={dialog.chatId}
          text={dialog.text}
          mentions={dialog.mentions}
          onDone={dialog.onDone}
        />
      )
    case 'reschedule':
      return <RescheduleDialog id={dialog.id} />
    case 'edits':
      return <EditsDialog message={dialog.message} />
    case 'deleted':
      return <DeletedDialog message={dialog.message} />
    case 'message-info':
      return <MessageInfoDialog message={dialog.message} />
    case 'poll-votes':
      return <PollVotesDialog message={dialog.message} />
    case 'chat-rule':
      return <ChatRuleDialog rule={dialog.rule} />
    case 'labels':
      return <LabelsDialog chatKey={dialog.key} />
    case 'label':
      return <LabelDialog label={dialog.label} chat={dialog.chat} />
    case 'spaces':
      return <SpacesDialog accountId={dialog.accountId} />
    case 'work-status':
      return <WorkStatusDialog accountId={dialog.accountId} />
    case 'summary':
      return <SummaryDialog chatKey={dialog.key} />
    case 'confirm':
      return (
        <ConfirmDialog
          title={dialog.title}
          text={dialog.text}
          action={dialog.action}
          danger={dialog.danger}
          also={dialog.also}
          choices={dialog.choices}
          run={dialog.run}
        />
      )
  }
}
