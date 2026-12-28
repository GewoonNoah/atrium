import { Download } from 'lucide-react'
import { LoadFailed } from '@/components/LoadFailed'
import { later } from '@/lib/later'
import { Dialog } from '@/components/Dialog'
import { useStore } from '@/store'
import { closeDialog } from '../dialogs/kit'
import { PasteDialog } from '../PasteDialog'
import { SampleOnly } from '../Sample'
import { AddMailbox } from './AddMailbox'
import { EditMailbox } from './EditMailbox'
import { FolderDialog } from './FolderDialog'
import { ShareDialog } from './ShareDialog'
import { SignInMailbox } from './SignInMailbox'
import { WhenDialog } from './WhenDialog'

const RuleEditor = later(() => import('./RuleEditor').then((m) => m.RuleEditor))
const WebDocumentFrame = later(
  () => import('../viewer/WebDocumentFrame').then((m) => m.WebDocumentFrame),
  LoadFailed,
)
const TemplateDialog = later(() => import('./TemplateDialog').then((m) => m.TemplateDialog))

/** The dialogs of the mail part, opened with `openDialog` like all others. */
export function MailDialogs() {
  const dialog = useStore((s) => (s.dialog?.type.startsWith('mail-') ? s.dialog : null))
  const sample = useStore((s) => s.sample)
  switch (dialog?.type) {
    case 'mail-add':
      if (sample)
        return (
          <Dialog label="Add mailbox" width={420} onClose={closeDialog}>
            <SampleOnly />
          </Dialog>
        )
      return <AddMailbox ask={dialog.ask} insteadId={dialog.instead} email={dialog.email} />
    case 'mail-edit':
      return <EditMailbox id={dialog.id} />
    case 'mail-signin':
      return <SignInMailbox key={dialog.id} id={dialog.id} />
    case 'mail-when':
      return <WhenDialog ask={dialog} />
    case 'mail-rule':
      return <RuleEditor rule={dialog.rule} />
    case 'mail-template':
      return <TemplateDialog start={dialog.start} />
    case 'mail-folder':
      return <FolderDialog mailbox={dialog.mailbox} parent={dialog.parent} ids={dialog.ids} />
    case 'mail-share':
      return <ShareDialog share={dialog.share} />
    case 'mail-paste':
      return <PasteDialog />
    case 'mail-document':
      return (
        <Dialog label={dialog.name} width={1100} onClose={closeDialog}>
          <div className="mail-document">
            <WebDocumentFrame load={dialog.load} name={dialog.name} onSave={dialog.save} />
          </div>
          <footer className="dlg-foot">
            <span className="dlg-extra truncate">{dialog.name}</span>
            <button className="btn" onClick={dialog.save}>
              <Download size={15} aria-hidden="true" /> Download
            </button>
            <button className="btn primary" onClick={closeDialog}>
              Close
            </button>
          </footer>
        </Dialog>
      )
    case 'mail-picture':
      return (
        <Dialog label={dialog.name} width={1100} onClose={closeDialog}>
          <div className="mail-picture">
            <img src={dialog.url} alt={dialog.name} />
          </div>
          <footer className="dlg-foot">
            <span className="dlg-extra truncate">{dialog.name}</span>
            <button className="btn" onClick={dialog.save}>
              <Download size={15} aria-hidden="true" /> Download
            </button>
            <button className="btn primary" onClick={closeDialog}>
              Close
            </button>
          </footer>
        </Dialog>
      )
    default:
      return null
  }
}
