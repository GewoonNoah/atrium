import {
  Archive,
  CalendarCheck,
  CalendarDays,
  ChartNoAxesColumn,
  CircleDashed,
  Images,
  Mail,
  Megaphone,
  MessageCircle,
  Phone,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { useMemo } from 'react'
import { phoneTabs, type PhoneTab } from '@/lib/phoneTabs'
import { railPages, type RailPage } from '@/lib/railPages'
import { useStore } from '@/store'
import { useRail, type RailNetwork } from './useRail'

export const PHONE_PAGES: Record<PhoneTab, { icon: LucideIcon; label: string }> = {
  chats: { icon: MessageCircle, label: 'Chats' },
  mail: { icon: Mail, label: 'Mail' },
  communities: { icon: Users, label: 'Communities' },
  status: { icon: CircleDashed, label: 'Status' },
  today: { icon: CalendarCheck, label: 'Today' },
  calendar: { icon: CalendarDays, label: 'Calendar' },
  calls: { icon: Phone, label: 'Calls' },
  channels: { icon: Megaphone, label: 'Channels' },
  files: { icon: Images, label: 'Files' },
  archived: { icon: Archive, label: 'Archived' },
  stats: { icon: ChartNoAxesColumn, label: 'Numbers' },
  settings: { icon: Settings, label: 'Settings' },
}

interface Pages {
  /** The pages with nothing in them. */
  empty: ReadonlySet<PhoneTab>
  rail: ReturnType<typeof useRail>
}

function usePages(): Pages {
  const rail = useRail()
  const { hasStatus, hasChannels, hasCommunities } = rail
  const hasMail = useStore((s) => s.mail.boxes.length > 0)
  const empty = useMemo(() => {
    const out = new Set<PhoneTab>()
    if (!hasMail) out.add('mail')
    if (!hasStatus) out.add('status')
    if (!hasChannels) out.add('channels')
    if (!hasCommunities) out.add('communities')
    return out
  }, [hasMail, hasStatus, hasChannels, hasCommunities])
  return { empty, rail }
}

/** The pages in the bar of a phone. */
export function usePhoneTabs(): Pages & { tabs: PhoneTab[] } {
  const { empty, rail } = usePages()
  const chosen = useStore((s) => s.prefs.phoneTabs)
  const tabs = useMemo(() => phoneTabs(chosen, empty), [chosen, empty])
  return { tabs, empty, rail }
}

/** The pages and networks in the side bar, and the networks that are under More. */
export function useRailPages(): Pages & {
  pages: RailPage[]
  networks: RailNetwork[]
  otherNetworks: RailNetwork[]
} {
  const { empty, rail } = usePages()
  const chosen = useStore((s) => s.prefs.railPages)
  const hidden = useStore((s) => s.prefs.railHidden)
  const pages = useMemo(() => railPages(chosen, empty), [chosen, empty])
  const networks = rail.networkList.filter((n) => !hidden.includes(n.accountId))
  const otherNetworks = rail.networkList.filter((n) => hidden.includes(n.accountId))
  return { pages, networks, otherNetworks, empty, rail }
}
