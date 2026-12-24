'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui'
import { WEEKDAYS, hourLabel } from '@/lib/campaign/schedule-words'
import { useTimezoneOffset } from './schedule'

async function call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(path, { ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } })
  const body = response.status === 204 ? {} : ((await response.json().catch(() => ({}))) as Record<string, unknown>)
  if (!response.ok) {
    const errors = body.errors as { message: string }[] | undefined
    throw new Error(errors?.[0]?.message ?? (body.detail as string | undefined) ?? 'That did not work.')
  }
  return body
}

/** Use it / prepare a draft / pause the schedule / delete — the verbs a template has (#82). */
export function TemplateActions({ id, enabled, scheduled }: { id: string; enabled: boolean; scheduled: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function act(fn: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-sm">
        <Button disabled={busy} onClick={() => router.push(`/campaigns/new?template=${id}`)} data-testid="template-start">Use this template</Button>
        <Button
          variant="secondary"
          disabled={busy}
          data-testid="template-run-now"
          onClick={() =>
            void act(async () => {
              const body = await call(`/api/templates/${id}/run`, { method: 'POST' })
              router.push(`/campaigns/new?draft=${String(body.campaignId)}`)
            })
          }
        >
          Pay with no changes
        </Button>
        {(scheduled || !enabled) && (
          <Button variant="tertiary" disabled={busy} onClick={() => void act(async () => { await call(`/api/templates/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !enabled }) }) })} data-testid="template-toggle">
            {enabled ? 'Pause schedule' : 'Turn schedule on'}
          </Button>
        )}
        <Button
          variant="tertiary"
          disabled={busy}
          onClick={() => {
            if (!window.confirm('Delete this template? Campaigns made from it are kept.')) return
            void act(async () => {
              await call(`/api/templates/${id}`, { method: 'DELETE' })
              router.push('/templates')
            })
          }}
        >
          Delete
        </Button>
      </div>
      {error && <p role="alert" className="mt-sm text-error">{error}</p>}
    </div>
  )
}

const FIELD = 'min-h-11 rounded-lg border border-outline bg-surface px-3 text-on-surface'
const LABEL = 'text-label-md font-semibold text-on-surface'

/** The editable parts of a template: the people and the schedule. Terms are set when the template is saved. */
export function TemplateEditor({ id, recipientsCsv, cadence, runHour, walletBound }: { id: string; recipientsCsv: string; cadence: string | null; runHour: number; walletBound: boolean }) {
  const router = useRouter()
  const offset = useTimezoneOffset()
  const [startKind, arg] = (cadence ?? 'none').split(':') as [string, string | undefined]
  const [kind, setKind] = useState(startKind)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const next = kind === 'none' ? null : kind === 'daily' ? 'daily' : `${kind}:${String(form.get('day'))}`
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      await call(`/api/templates/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          recipientsCsv: String(form.get('recipientsCsv') ?? ''), cadence: next,
          // Without a schedule the hour is not on the page, and stays what it was.
          runHour: form.has('runHour') ? Number(form.get('runHour')) : runHour,
        }),
      })
      setSaved(true)
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} onChange={() => setSaved(false)} className="solid-card flex flex-col gap-lg p-lg">
      <div className="flex flex-col gap-xs">
        <label htmlFor="template-people" className={LABEL}>People</label>
        <textarea id="template-people" name="recipientsCsv" rows={6} defaultValue={recipientsCsv} aria-describedby="template-people-help" className="w-full rounded-lg border border-outline bg-surface px-4 py-3 text-on-surface" data-testid="template-recipients" />
        <p id="template-people-help" className="text-label-md text-on-surface-variant">
          {walletBound
            ? 'One person per line, with the wallet their prize is locked to. Keep the first line: it names the columns.'
            : 'One person per line. To add more than a name, start with the line: label,reference,category,note,amount. Do not put wallet addresses here.'}{' '}
          Never put a secret key here.
        </p>
      </div>
      <fieldset className="flex flex-wrap items-end gap-md">
        <legend className={`mb-xs ${LABEL}`}>Prepare it automatically?</legend>
        <label className="flex flex-col gap-xs text-label-md text-on-surface-variant">
          How often
          <select name="cadence" aria-label="How often" value={kind} onChange={(event) => setKind(event.target.value)} className={FIELD} data-testid="template-cadence">
            <option value="none">No, only when I use it</option>
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
            <option value="monthly">Every month</option>
          </select>
        </label>
        {(kind === 'weekly' || kind === 'monthly') && (
          <label className="flex flex-col gap-xs text-label-md text-on-surface-variant">
            Day
            <select key={kind} name="day" aria-label="Day" defaultValue={kind === startKind ? arg : '1'} className={FIELD}>
              {kind === 'weekly'
                ? WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)
                : Array.from({ length: 28 }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
            </select>
          </label>
        )}
        {kind !== 'none' && (
          <label className="flex flex-col gap-xs text-label-md text-on-surface-variant">
            Time{offset === null && ' (UTC)'}
            <select name="runHour" aria-label="Time" defaultValue={runHour} className={FIELD}>
              {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hourLabel(hour, offset ?? 0)}</option>)}
            </select>
          </label>
        )}
      </fieldset>
      {kind !== 'none' && <p className="text-label-md text-on-surface-variant">Kleym gets the campaign ready and shows it on Home. No money moves until you pay.</p>}
      <div className="flex flex-wrap items-center gap-md">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        {saved && <span role="status" className="text-on-surface-variant">Saved.</span>}
        {error && <span role="alert" className="text-error">{error}</span>}
      </div>
    </form>
  )
}
