import { Download } from 'lucide-react'
import { lazy, Suspense } from 'react'
import { Dialog } from '@/components/Dialog'
import { useStore } from '@/store'
import { closeDialog } from '../dialogs/kit'
import { SampleOnly } from '../Sample'
import { AddMailbox } from './AddMailbox'
import { EditMailbox } from './EditMailbox'
import { FolderDialog } from './FolderDialog'
import { ShareDialog } from './ShareDialog'
import { WhenDialog } from './WhenDialog'

const RuleEditor = lazy(() => import('./RuleEditor').then((m) => ({ default: m.RuleEditor })))
const WebDocumentFrame = lazy(() =>
  import('../viewer/WebDocumentFrame').then((m) => ({ default: m.WebDocumentFrame })),
)
const TemplateDialog = lazy(() =>
  import('./TemplateDialog').then((m) => ({ default: m.TemplateDialog })),
)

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
      return <AddMailbox ask={dialog.ask} insteadId={dialog.instead} />
    case 'mail-edit':
      return <EditMailbox id={dialog.id} />
    case 'mail-when':
      return <WhenDialog ask={dialog} />
    case 'mail-rule':
      return (
        <Suspense fallback={null}>
          <RuleEditor rule={dialog.rule} />
        </Suspense>
      )
    case 'mail-template':
      return (
        <Suspense fallback={null}>
          <TemplateDialog start={dialog.start} />
        </Suspense>
      )
    case 'mail-folder':
      return <FolderDialog mailbox={dialog.mailbox} parent={dialog.parent} />
    case 'mail-share':
      return <ShareDialog share={dialog.share} />
    case 'mail-document':
      return (
        <Dialog label={dialog.name} width={1100} onClose={closeDialog}>
          <div className="mail-document">
            <Suspense fallback={null}>
              <WebDocumentFrame load={dialog.load} name={dialog.name} onSave={dialog.save} />
            </Suspense>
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
