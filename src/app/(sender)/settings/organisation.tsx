'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button, Input } from '@/components/ui'
import { SettingsGroup } from './group'

export interface MemberView {
  userId: string
  username: string
  role: string
  invited: boolean
  isActive: boolean
}

/** Each role can do everything the one before it can. */
const ROLES = [
  { value: 'VIEWER', name: 'Viewer', can: 'can only look' },
  { value: 'OPERATOR', name: 'Operator', can: 'can send prizes' },
  { value: 'APPROVER', name: 'Approver', can: 'can approve too' },
  { value: 'OWNER', name: 'Owner', can: 'can do everything' },
] as const

const roleOf = (role: string) => ROLES.find((r) => r.value === role) ?? ROLES[0]
const FIELD = 'min-h-11 w-full min-w-0 rounded-lg border border-outline bg-surface px-3 text-on-surface'
const LABEL = 'text-label-md font-semibold text-on-surface'
const FORM = 'flex flex-col items-stretch gap-md sm:flex-row sm:flex-wrap sm:items-end'
const LINK = 'inline-flex min-h-11 items-center text-primary underline underline-offset-4'

function RoleOptions() {
  return ROLES.map((r) => <option key={r.value} value={r.value}>{r.name}: {r.can}</option>)
}

/** The host only: a callback URL may carry a token in its path. */
function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'the address you set'
  }
}

/**
 * One request at a time, with its result shown beside the form it came from.
 * Every action is refused server-side below Owner; controls are hidden for
 * other roles only so the page is not a wall of disabled buttons.
 */
function useOrgCall() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ at: string; text: string; bad: boolean } | null>(null)

  async function call(at: string, path: string, method: string, body?: unknown): Promise<Record<string, unknown> | null> {
    setBusy(true)
    setNote(null)
    try {
      const response = await fetch(path, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>
      if (!response.ok) {
        const errors = answer.errors as { message: string }[] | undefined
        throw new Error(errors?.[0]?.message ?? (answer.detail as string | undefined) ?? 'That did not work.')
      }
      setNote({ at, text: 'Saved.', bad: false })
      router.refresh()
      return answer
    } catch (caught) {
      setNote({ at, text: caught instanceof Error ? caught.message : 'That did not work.', bad: true })
      return null
    } finally {
      setBusy(false)
    }
  }

  const noteAt = (at: string) => note?.at === at
    ? <p role={note.bad ? 'alert' : 'status'} className={note.bad ? 'text-error' : 'text-on-surface-variant'}>{note.text}</p>
    : null
  return { busy, call, noteAt }
}

/** Who is in the organisation, and what an Owner can do about them. */
export function Team({ name, role, selfId, members }: { name: string; role: string; selfId: string; members: MemberView[] }) {
  const owner = role === 'OWNER'
  const { busy, call, noteAt } = useOrgCall()
  const [issued, setIssued] = useState<{ username: string; inviteUrl: string } | null>(null)
  const [copied, setCopied] = useState(false)

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await call('name', '/api/org', 'PATCH', { name: String(new FormData(event.currentTarget).get('name') ?? '') })
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const element = event.currentTarget
    const form = new FormData(element)
    const body = await call('add', '/api/org/members', 'POST', { username: String(form.get('username') ?? ''), role: String(form.get('role') ?? 'OPERATOR') })
    if (!body) return
    element.reset()
    setCopied(false)
    setIssued(body.inviteUrl ? { username: String(body.username), inviteUrl: String(body.inviteUrl) } : null)
  }

  return (
    <section aria-labelledby="team-heading" className="solid-card flex flex-col gap-lg p-lg">
      <div>
        <h2 id="team-heading" className="text-headline-sm text-on-surface">Your team</h2>
        <p className="mt-xs text-on-surface-variant">
          Everyone in {name} can see its campaigns. You are {/^[AO]/.test(role) ? 'an' : 'a'} {roleOf(role).name.toLowerCase()}: you {roleOf(role).can}.
        </p>
      </div>

      {owner && (
        <div className="flex flex-col gap-sm">
          <form onSubmit={rename} className={FORM}>
            <div className="min-w-0 flex-1"><Input label="Team name" name="name" defaultValue={name} minLength={2} maxLength={80} required /></div>
            <Button type="submit" variant="secondary" disabled={busy}>Rename</Button>
          </form>
          {noteAt('name')}
        </div>
      )}

      <div className="flex flex-col gap-sm">
        <ul className="rounded-xl border border-outline-variant" data-testid="team-members">
          {members.map((m) => (
            <li key={m.userId} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-md border-b border-outline-variant p-md last:border-b-0 sm:grid-cols-[minmax(0,1fr)_270px_auto] lg:grid-cols-[minmax(0,1fr)_auto]">
              <span className="min-w-0">
                <span className="block break-words font-semibold text-on-surface">{m.username}{m.userId === selfId && ' (you)'}</span>
                {(m.invited || !m.isActive) && <span className="text-label-md text-on-surface-variant">{m.invited ? 'Invited, not joined yet' : 'Turned off'}</span>}
              </span>
              <span className="order-3 col-span-2 min-w-0 sm:order-none sm:col-span-1 lg:order-3 lg:col-span-2">
                {owner ? (
                  <select key={m.role} defaultValue={m.role} disabled={busy} aria-label={`Role for ${m.username}`} className={FIELD}
                    onChange={(e) => void call('members', `/api/org/members/${m.userId}`, 'PATCH', { role: e.target.value })}>
                    <RoleOptions />
                  </select>
                ) : <span className="text-label-md text-on-surface-variant">{roleOf(m.role).name}</span>}
              </span>
              {owner && (
                <Button type="button" variant="tertiary" disabled={busy} aria-label={`Remove ${m.username}`} onClick={() => {
                  if (window.confirm(`Remove ${m.username} from ${name}?`)) void call('members', `/api/org/members/${m.userId}`, 'DELETE')
                }}>Remove</Button>
              )}
            </li>
          ))}
        </ul>
        {noteAt('members')}
      </div>

      {owner && (
        <div className="flex flex-col gap-sm">
          <h3 className="font-semibold text-on-surface">Add someone</h3>
          <form onSubmit={add} className={FORM}>
            <div className="min-w-0 flex-1 sm:basis-[180px]"><Input label="Username" name="username" required minLength={3} maxLength={64} /></div>
            <label className="flex min-w-0 flex-1 flex-col gap-xs sm:basis-[260px]">
              <span className={LABEL}>What they can do</span>
              <select name="role" defaultValue="OPERATOR" className={FIELD}><RoleOptions /></select>
            </label>
            <Button type="submit" disabled={busy}>Add</Button>
          </form>
          <p className="text-label-md text-on-surface-variant">If they already use Kleym they join now. If not, you get an invite link to send them.</p>
          {noteAt('add')}
        </div>
      )}

      {issued && (
        <div className="rounded-xl bg-[#fcf1e2] p-md">
          <p className="text-on-surface"><strong>Send {issued.username} this invite link.</strong> It works once, and you will not see it again after you close this.</p>
          <p className="mt-sm break-all rounded-lg bg-surface-container-lowest p-md font-mono text-label-sm">{issued.inviteUrl}</p>
          <div className="mt-sm flex flex-wrap gap-sm">
            <Button type="button" onClick={() => void navigator.clipboard.writeText(issued.inviteUrl).then(() => setCopied(true), () => setCopied(false))}>{copied ? 'Copied' : 'Copy invite link'}</Button>
            <Button type="button" variant="tertiary" onClick={() => setIssued(null)}>Close</Button>
          </div>
        </div>
      )}
    </section>
  )
}

const MFA_WORDS = { OFF: 'Optional', APPROVERS: 'Approvers and owners', ALL: 'Everyone' } as const

/** Dual control (#45) and the second-factor policy (#47). */
export function TeamRules({ owner, policy, mfaPolicy }: {
  owner: boolean
  policy: { approvalThreshold: string | null; approvalsRequired: number }
  mfaPolicy: 'OFF' | 'APPROVERS' | 'ALL'
}) {
  const { busy, call, noteAt } = useOrgCall()
  const [required, setRequired] = useState(policy.approvalThreshold !== null)

  async function savePolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    await call('approval', '/api/org', 'PATCH', {
      approvalThreshold: required ? String(form.get('approvalThreshold') ?? '').trim() : null,
      approvalsRequired: Number(form.get('approvalsRequired') ?? policy.approvalsRequired) || 1,
    })
  }

  async function saveMfaPolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await call('mfa', '/api/org', 'PATCH', { mfaPolicy: String(new FormData(event.currentTarget).get('mfaPolicy') ?? 'OFF') })
  }

  return (
    <>
      <SettingsGroup title="Approval before paying" hint="A second person checks big campaigns before any money moves." state={policy.approvalThreshold === null ? 'Off' : `From ${policy.approvalThreshold}`}>
        <p className="text-on-surface-variant">
          {policy.approvalThreshold === null
            ? 'Off: anyone who can send prizes can pay alone.'
            : `Campaigns worth ${policy.approvalThreshold} or more in total need ${policy.approvalsRequired === 1 ? 'one approver' : `${policy.approvalsRequired} approvers`} who did not make the campaign.`}
          {' '}The amount counts the same for every currency: 100 means 100 USDC and also 100 XLM. Changing a campaign after approval means it must be approved again. A new rule only covers campaigns made after you save it.
        </p>
        {owner && (
          <form onSubmit={savePolicy} className="flex flex-col gap-md">
            <label className="flex min-h-11 items-center gap-sm text-on-surface">
              <input type="checkbox" checked={required} onChange={(event) => setRequired(event.target.checked)} className="h-5 w-5" />
              Big campaigns need approval
            </label>
            {required && (
              <div className={FORM}>
                <div className="min-w-0 flex-1"><Input label="From this total" name="approvalThreshold" inputMode="decimal" defaultValue={policy.approvalThreshold ?? ''} placeholder="1000" pattern="^\d+(\.\d{1,7})?$" title="An amount like 1000 or 1000.50" required /></div>
                <div className="min-w-0 flex-1"><Input label="How many people must approve" name="approvalsRequired" type="number" min={1} max={10} defaultValue={policy.approvalsRequired} required /></div>
              </div>
            )}
            <Button type="submit" variant="secondary" disabled={busy} className="self-start">Save</Button>
          </form>
        )}
        {noteAt('approval')}
      </SettingsGroup>

      <SettingsGroup title="Who needs the extra sign-in step" hint="Ask your team for a passkey or a code as well as a password." state={MFA_WORDS[mfaPolicy]}>
        <p className="text-on-surface-variant">Anyone who needs it and has not set it up is asked to do so before they can go on. This starts as soon as you save.</p>
        {owner && (
          <form onSubmit={saveMfaPolicy} className={FORM}>
            <label className="flex min-w-0 flex-1 flex-col gap-xs">
              <span className={LABEL}>Required for</span>
              <select name="mfaPolicy" defaultValue={mfaPolicy} className={FIELD}>
                <option value="OFF">Nobody, it is optional</option>
                <option value="APPROVERS">Approvers and owners</option>
                <option value="ALL">Everyone</option>
              </select>
            </label>
            <Button type="submit" variant="secondary" disabled={busy}>Save</Button>
          </form>
        )}
        {noteAt('mfa')}
      </SettingsGroup>
    </>
  )
}

/** The accounting export (#80) and compliance screening (#52). */
export function Reports({ owner, screeningUrl, reportingCurrency, currencies }: {
  owner: boolean
  screeningUrl: string | null
  /** The currency journal lines are valued in, and what this deployment can price. */
  reportingCurrency: string
  currencies: string[]
}) {
  const { busy, call, noteAt } = useOrgCall()

  async function saveCurrency(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await call('currency', '/api/org', 'PATCH', { reportingCurrency: String(new FormData(event.currentTarget).get('reportingCurrency') ?? 'USD') })
  }

  async function saveScreening(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await call('screening', '/api/org', 'PATCH', { screeningUrl: String(new FormData(event.currentTarget).get('screeningUrl') ?? '').trim() || null })
  }

  return (
    <>
      <SettingsGroup title="Accounting report" hint="Every claimed prize, returned amount and fee, for your bookkeeper." state={reportingCurrency}>
        <p className="text-on-surface-variant">
          Each claim is valued in {reportingCurrency} at the rate on the day it was claimed, and that value never changes. A new currency applies to claims from then on.
        </p>
        <p className="flex flex-wrap gap-x-lg">
          <a className={LINK} href="/api/org/accounting/export?format=csv" data-testid="accounting-export-csv">Download report (CSV)</a>
          <a className={LINK} href="/api/org/accounting/export?format=json">Download signed copy (JSON)</a>
        </p>
        {owner && currencies.length > 1 && (
          <form onSubmit={saveCurrency} className={FORM}>
            <label className="flex min-w-0 flex-1 flex-col gap-xs">
              <span className={LABEL}>Report currency</span>
              <select name="reportingCurrency" defaultValue={reportingCurrency} className={FIELD}>
                {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <Button type="submit" variant="secondary" disabled={busy}>Save</Button>
          </form>
        )}
        {noteAt('currency')}
      </SettingsGroup>

      <SettingsGroup title="Compliance check" hint="Your own service checks each campaign before it can be paid." state={screeningUrl === null ? 'Off' : 'On'}>
        <p className="text-on-surface-variant">
          {screeningUrl === null
            ? 'Off: campaigns are paid without an outside check. Kleym does not include a checking service, so you need your own.'
            : `On: before a campaign is paid, its details and each person’s reference are sent to ${safeHost(screeningUrl)}, which can allow, hold or block it. If it does not answer, the campaign is held.`}
        </p>
        {owner && (
          <>
            <form onSubmit={saveScreening} className={FORM}>
              <div className="min-w-0 flex-1"><Input label="Web address of your service" name="screeningUrl" type="url" defaultValue={screeningUrl ?? ''} placeholder="https://compliance.example.com/kleym" helper="Leave it empty to turn this off." /></div>
              <Button type="submit" variant="secondary" disabled={busy}>Save</Button>
            </form>
            {noteAt('screening')}
            <p><a className={LINK} href="/api/org/compliance/export">Download signed report for a regulator</a></p>
          </>
        )}
      </SettingsGroup>
    </>
  )
}
