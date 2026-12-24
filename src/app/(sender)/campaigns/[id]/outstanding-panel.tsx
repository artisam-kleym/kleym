'use client'

import { Fragment, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button, LocalTime } from '@/components/ui'
import type { Outstanding } from '@/lib/api/outstanding'
import { useExpired } from '@/lib/campaign/use-expired'

/**
 * Unclaimed value, managed rather than discovered (#78).
 *
 * The figures come from the LEDGER through /api/campaigns/[id]/outstanding —
 * not from amountPerLink × rows — and the panel says when the reclaim is
 * scheduled, when it came due, and what has been reclaimed. Reminder points
 * are editable here.
 */
const REMINDER_CHOICES = [14, 7, 3, 1]

export function OutstandingPanel({ campaignId, canEdit }: { campaignId: string; canEdit: boolean }) {
  const router = useRouter()
  const [data, setData] = useState<Outstanding | null | 'error'>(null)
  const [points, setPoints] = useState<number[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const expired = useExpired(data && data !== 'error' ? data.expiresAt : '', data && data !== 'error' ? data.expired : false)

  useEffect(() => {
    let cancelled = false
    void fetch(`/api/campaigns/${campaignId}/outstanding`)
      .then(async (r) => (r.ok ? ((await r.json()) as Outstanding) : 'error'))
      .then((body) => {
        if (cancelled) return
        setData(body)
        if (body !== 'error') setPoints(body.reminderDaysBefore)
      })
      .catch(() => {
        if (!cancelled) setData('error')
      })
    return () => {
      cancelled = true
    }
  }, [campaignId, expired])

  async function saveReminders() {
    if (!points) return
    setSaving(true)
    setSaveError(null)
    try {
      const response = await fetch(`/api/campaigns/${campaignId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reminderDaysBefore: points }),
      })
      if (!response.ok) {
        const problem = (await response.json().catch(() => ({}))) as { detail?: string }
        throw new Error(problem.detail ?? 'The reminders could not be saved.')
      }
      router.refresh()
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : 'The reminders could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="min-w-0" aria-labelledby="outstanding-heading">
      <h3 id="outstanding-heading" className="font-semibold text-on-surface">What Stellar shows</h3>
      <p className="mt-xs text-on-surface-variant">Read from the Stellar network just now, to check against the numbers above.</p>

      {data === null && <p role="status" className="mt-sm text-on-surface-variant">Checking with Stellar…</p>}
      {data === 'error' && (
        <p role="alert" className="mt-sm text-error">Stellar could not be reached. The numbers above are Kleym’s own record. Reload the page to check again.</p>
      )}

      {data && data !== 'error' && (
        <>
          <dl className="detail-list mt-md text-label-md">
            <dt className="text-on-surface-variant">Links with money in them</dt>
            <dd data-testid="outstanding-count">{data.count}</dd>
            <dt className="text-on-surface-variant">Money still in links</dt>
            <dd data-testid="outstanding-amount">{data.amount} {data.assetCode}</dd>
            {data.count > 0 && (
              <>
                <dt className="text-on-surface-variant">You can take it back</dt>
                <dd>{expired ? 'Now, with Get it back above' : <>From <LocalTime iso={data.reclaimScheduledFor} />, if nobody claims it</>}</dd>
              </>
            )}
            {data.reclaimed.map((r) => (
              <Fragment key={r.transactionHash}>
                <dt className="text-on-surface-variant">Money returned</dt>
                <dd>{r.amount} {data.assetCode} from {r.balanceCount} {r.balanceCount === 1 ? 'link' : 'links'}, <LocalTime iso={r.submittedAt} /></dd>
              </Fragment>
            ))}
          </dl>
          {data.rowsUnclaimed !== data.count && (
            <p className="mt-sm text-label-md text-on-surface-variant">
              Kleym’s record says {data.rowsUnclaimed}. Stellar is the one that counts, and Kleym corrects itself automatically.
            </p>
          )}

          {!expired && !data.suspendedAt && data.remindable > 0 && (
            <div className="mt-md rounded-lg border border-outline-variant/50 bg-surface p-md">
              <p className="text-label-md font-semibold text-on-surface">Remind people by email</p>
              <p className="mt-xs text-body-md text-on-surface-variant">
                Kleym emailed {data.remindable} of the unclaimed links, so it can remind {data.remindable === 1 ? 'that person' : 'those people'} about the amount and the
                deadline. It cannot send the link again, because Kleym does not keep it.
              </p>
              {points && (
                <div className="mt-sm flex flex-wrap gap-md">
                  {REMINDER_CHOICES.map((days) => (
                    <label key={days} className="flex items-center gap-xs font-mono text-label-md text-on-surface">
                      <input
                        type="checkbox"
                        className="h-5 w-5"
                        disabled={!canEdit}
                        checked={points.includes(days)}
                        onChange={(e) => setPoints(e.target.checked ? [...points, days] : points.filter((p) => p !== days))}
                      />
                      {days} {days === 1 ? 'day' : 'days'} before
                    </label>
                  ))}
                </div>
              )}
              {saveError && <p role="alert" className="mt-xs text-label-sm text-error">{saveError}</p>}
              {canEdit && (
                <div className="mt-sm">
                  <Button variant="secondary" onClick={() => void saveReminders()} disabled={saving}>
                    {saving ? 'Saving…' : 'Save reminders'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
