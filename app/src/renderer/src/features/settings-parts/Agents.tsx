import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type {
  AgentAccess,
  AgentAccessChange,
  AgentLevel,
  CalendarLevel,
  MailLevel,
} from '@/api/types'
import { agentSetup, type AgentApp } from '@/lib/agents'
import { errorMessage } from '../dialogs/kit'
import { AgentReach } from './AgentReach'
import { Group, Problem, Row, Segmented, Switch } from './kit'

const APPS: { value: AgentApp; label: string }[] = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'other', label: 'Other' },
  { value: 'cli', label: 'Command line' },
]

const MAIL_LEVELS: { value: MailLevel; label: string }[] = [
  { value: 'off', label: 'Nothing' },
  { value: 'read', label: 'Read only' },
  { value: 'ask', label: 'Ask me' },
  { value: 'full', label: 'Everything' },
]

const MAIL_HINTS: Record<MailLevel, string> = {
  off: 'Agents see which mailboxes you have, but no mail.',
  read: 'Agents can list, search and read your mail. They change nothing.',
  ask: 'Agents can also archive, delete and make drafts. Before a mail goes out, Atrium shows it to you and asks.',
  full: 'Agents can do all of that and send mail in your name without asking, at most 30 an hour. Atrium still asks before a mail with files goes out. A mail that was sent cannot be taken back.',
}

const CALENDAR_HINTS: Record<CalendarLevel, string> = {
  off: 'Agents see nothing of your calendars.',
  read: 'Agents can see your events and find free time. They change nothing.',
  ask: 'Agents can also make, change and delete events. Atrium shows you each change first and asks.',
  full: 'Agents can do all of that without asking. The other people in an event can get a message about a change.',
}

const LEVELS: { value: AgentLevel; label: string }[] = [
  { value: 'accounts', label: 'Accounts only' },
  { value: 'read', label: 'Read' },
  { value: 'ask', label: 'Ask me first' },
  { value: 'full', label: 'Everything' },
]

const LEVEL_HINTS: Record<AgentLevel, string> = {
  accounts:
    'See, rename and reconnect your accounts, and ask to add or remove one. No chats, no messages.',
  read: 'Also read and search all your chats and files, and see your settings. It changes nothing.',
  ask: 'Also tidy up your chats and change settings by itself. Before it sends, edits or deletes a message, or does anything else that other people can notice, you see it here and decide.',
  full: 'Also send, edit and delete messages in your name without asking. A message from someone else could mislead an agent, so only choose this when you trust it.',
}

/** The switch for AI agents, and what to paste to connect one. */
export function AgentSettings() {
  const [access, setAccess] = useState<AgentAccess | null>(null)
  const [app, setApp] = useState<AgentApp>('claude')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getClient()
      .agentAccess()
      .then(setAccess)
      .catch(() => setError('Could not read this setting.'))
  }, [])

  const change = async (next: AgentAccessChange): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setAccess(await getClient().setAgentAccess(next))
    } catch (e) {
      setError(errorMessage(e))
    }
    setBusy(false)
  }

  const setup = access?.enabled ? agentSetup(app, access) : ''
  const copy = (): void => {
    navigator.clipboard.writeText(setup).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      },
      () => setError('Could not copy. Select the text and copy it by hand.'),
    )
  }

  const level = (id?: MailLevel): string => MAIL_LEVELS.find((l) => l.value === id)?.label ?? ''
  const apart = [
    access?.mail && `Mail: ${level(access.mail)}`,
    access?.calendar && `Calendar: ${level(access.calendar)}`,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <Group title="AI agents">
        <Switch
          id="agents"
          title="Let AI agents use Atrium"
          brief
          hint="An agent on this computer, such as Claude Code, can then work in Atrium. You choose how much. Signing in and removing an account always happen here, by you."
          checked={access?.enabled ?? false}
          disabled={!access || busy}
          onChange={(v) => void change({ enabled: v })}
        />
        {access?.enabled && access.level && (
          <Row
            id="agent-level"
            title="What agents may do"
            hint={`${LEVEL_HINTS[access.level]} What an agent reads goes to the AI service it uses.`}
            stacked
          >
            <Segmented
              label="What agents may do"
              value={access.level}
              options={LEVELS}
              onChange={(level) => {
                if (!busy) void change({ enabled: true, level })
              }}
            />
          </Row>
        )}
        {access?.enabled && access.as_agent !== undefined && (
          <Switch
            id="agent-messages"
            title="Allow agent messages"
            hint="Agents can then send messages in every chat as themselves. Those start with the line 🤖 Agent, so people see that an agent wrote them. When this is off, agents only write as you. What agents may do, above, still counts."
            checked={access.as_agent ?? false}
            disabled={busy}
            onChange={(as_agent) => void change({ as_agent })}
          />
        )}
        {access?.enabled && access.as_agent === null && !!access.as_agent_chats && (
          <Row
            title={
              access.as_agent_chats === 1
                ? 'Still on in 1 chat'
                : `Still on in ${access.as_agent_chats} chats`
            }
            hint="You turned this on there before it was one setting for all chats. It stays that way until you choose: turn it on above for every chat, or off everywhere."
          >
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void change({ as_agent: false })}
            >
              Turn off everywhere
            </button>
          </Row>
        )}
        {setup && (
          <Row
            title="Connect your agent"
            hint={
              app === 'other'
                ? 'Add this to the MCP settings of your agent. Then ask it: “Add my WhatsApp to Atrium”.'
                : app === 'cli'
                  ? 'Every tool is also a command, for scripts and for agents that work in a terminal. This lists them all.'
                  : 'Run this once in a terminal. Then ask your agent: “Add my WhatsApp to Atrium”.'
            }
            stacked
          >
            <Segmented
              label="Agent"
              value={app}
              options={APPS}
              onChange={(v) => {
                setApp(v)
                setCopied(false)
              }}
            />
            <pre className="agent-setup" tabIndex={0} aria-label="Setup for your agent">
              {setup}
            </pre>
            <div className="secret">
              <button type="button" className="btn" onClick={copy}>
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </Row>
        )}
        {error && (
          <div className="srow">
            <Problem text={error} />
          </div>
        )}
      </Group>
      {access?.enabled && (access.mail || access.calendar) && (
        <Group title="Agents in your mail and calendar" summary={apart} fold>
          {access?.enabled && access.mail && (
            <Row
              id="agents-mail"
              title="What agents may do with your mail"
              hint={
                <>
                  {MAIL_HINTS[access.mail]}
                  {access.mail !== 'off' && (
                    <span className="agent-warning">
                      What an agent reads goes to the company behind its model. A mail can also hold
                      text that tries to mislead an agent, so only allow what you need.
                    </span>
                  )}
                </>
              }
              stacked
            >
              <Segmented
                label="What agents may do with your mail"
                value={access.mail}
                options={MAIL_LEVELS}
                onChange={(mail) => {
                  if (!busy) void change({ mail })
                }}
              />
            </Row>
          )}
          {access?.enabled && access.mail && access.mail !== 'off' && (
            <AgentReach
              of="mailboxes"
              chosen={access.mailboxes}
              busy={busy}
              onChange={(mailboxes) => void change({ mailboxes })}
            />
          )}
          {access?.enabled && access.calendar && (
            <Row
              id="agents-calendar"
              title="What agents may do with your calendar"
              hint={
                <>
                  {CALENDAR_HINTS[access.calendar]}
                  {access.calendar !== 'off' && (
                    <span className="agent-warning">
                      What an agent reads goes to the company behind its model. An event can also
                      hold text from others that tries to mislead an agent, so only allow what you
                      need.
                    </span>
                  )}
                </>
              }
              stacked
            >
              <Segmented
                label="What agents may do with your calendar"
                value={access.calendar}
                options={MAIL_LEVELS}
                onChange={(calendar) => {
                  if (!busy) void change({ calendar })
                }}
              />
            </Row>
          )}
          {access?.enabled && access.calendar && access.calendar !== 'off' && (
            <AgentReach
              of="calendars"
              chosen={access.calendars}
              busy={busy}
              onChange={(calendars) => void change({ calendars })}
            />
          )}
        </Group>
      )}
    </>
  )
}
