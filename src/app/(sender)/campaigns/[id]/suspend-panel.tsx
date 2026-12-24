'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button, LocalTime, WarningPanel } from '@/components/ui'
import { useLocalTime } from '@/lib/campaign/use-expired'

/**
 * Suspension (#72) — the action that used to be called "cancel".
 *
 * The wording here is the product half of SPEC.md §12: it says what suspending
 * does NOT do. The balances stay on the ledger with the recipient as a valid
 * claimant until expiry, and the claimant model gives the sender no earlier
 * instant. So the panel never says cancelled or revoked; it says turned off, says
 * the links are still claimable, and says when the money can come back.
 */
type Phase = 'idle' | 'confirming' | 'suspending'

interface Suspended {
  suspendedAt: string
  reclaimScheduledFor: string
  outstanding: number
  outstandingAmount: string
}

export function SuspendPanel({
  campaignId,
  assetCode,
  expiresAt,
  expired,
  suspendedAt,
  outstanding,
  outstandingAmount,
  suspendedLinks,
  inFlight,
  canAct,
}: {
  campaignId: string
  assetCode: string
  expiresAt: string
  /** Decided on the server, like ReclaimPanel — not from the clock during render. */
  expired: boolean
  suspendedAt: string | null
  outstanding: number
  outstandingAmount: string
  /** Links suspended one at a time, still live. */
  suspendedLinks: number
  /** Claims that landed their first step and not their second (SPEC.md §7.3). */
  inFlight: number
  canAct: boolean
}) {
  const router = useRouter()
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Suspended | null>(null)

  const links = (n: number) => (n === 1 ? 'link' : 'links')
  const deadline = useLocalTime(expiresAt)

  async function suspend() {
    setError(null)
    setPhase('suspending')
    try {
      const response = await fetch(`/api/campaigns/${campaignId}/suspend`, { method: 'POST' })
      if (!response.ok) {
        const problem = (await response.json().catch(() => ({}))) as { detail?: string }
        throw new Error(problem.detail ?? 'The campaign could not be turned off.')
      }
      setDone((await response.json()) as Suspended)
      setPhase('idle')
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The campaign could not be turned off.')
      setPhase('idle')
    }
  }

  const since = done?.suspendedAt ?? suspendedAt

  if (since) {
    return (
      <section className="solid-card px-lg py-md" aria-labelledby="suspended-heading">
        <h2 id="suspended-heading" className="text-body-md font-bold text-on-surface">These links are turned off</h2>
        <p className="mt-xs text-on-surface-variant">
          Kleym stopped opening them on <LocalTime iso={since} />.{' '}
          {outstanding > 0 && !expired && (
            <strong className="text-on-surface">
              This is not a cancellation: the money is still in {outstanding === 1 ? 'the link' : 'the links'}, and someone who has one can still claim it directly on Stellar until {deadline}.
            </strong>
          )}
        </p>
        {inFlight > 0 && (
          <p className="mt-sm text-label-md text-on-surface-variant">
            {inFlight} {inFlight === 1 ? 'claim was' : 'claims were'} in progress when you turned the links off. Kleym will not finish {inFlight === 1 ? 'it' : 'them'}, and the
            network reserve {inFlight === 1 ? 'it holds' : 'they hold'} stays locked until the person finishes or you get the money back.
          </p>
        )}
        {outstanding > 0 && !expired && (
          <p className="mt-sm text-label-md text-on-surface-variant">
            After {deadline} you can take back the {outstandingAmount} {assetCode} here. You approve it in your wallet; Kleym cannot move it for you.
          </p>
        )}
      </section>
    )
  }

  if (!canAct || expired || outstanding === 0) return null

  return (
    <section aria-labelledby="suspend-heading">
      <h2 id="suspend-heading" className="text-body-md font-bold text-on-surface">Turn off links</h2>
      <p className="mt-xs text-on-surface-variant">
        Kleym stops opening the {outstanding} unclaimed {links(outstanding)}
        {suspendedLinks > 0 && <> ({suspendedLinks} already off)</>}. You cannot undo this.
      </p>

      {error && <p role="alert" className="mt-sm text-error">{error}</p>}

      {phase === 'confirming' ? (
        <div className="mt-md flex flex-col gap-md">
          <WarningPanel
            heading="This does not stop the payment"
            consequence={`Anyone who has a link can still claim it directly on Stellar until ${deadline}.`}
          >
            The {outstandingAmount} {assetCode} stays in the links until the deadline. After that you can take back what nobody claimed.
            {inFlight > 0 && (
              <> {inFlight} {inFlight === 1 ? 'claim is' : 'claims are'} in progress right now. Kleym will not finish {inFlight === 1 ? 'it' : 'them'}, and the network reserve stays locked until the person finishes or you get the money back.</>
            )}
          </WarningPanel>
          <div className="flex flex-wrap gap-sm">
            <Button type="button" onClick={() => void suspend()}>Turn off links</Button>
            <Button type="button" variant="tertiary" onClick={() => setPhase('idle')}>Keep them on</Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="secondary" className="mt-sm" onClick={() => setPhase('confirming')} disabled={phase === 'suspending'}>
          {phase === 'suspending' ? 'Turning off…' : 'Turn off links'}
        </Button>
      )}
    </section>
  )
}
