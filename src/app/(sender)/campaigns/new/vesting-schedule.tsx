'use client'

import { useId } from 'react'
import { Button, Input } from '@/components/ui'
import { MAX_TRANCHES, evenShares, halfwayTo, starterPlan, type VestingStep } from '@/lib/campaign/tranches'
import { localExpiry } from '@/lib/campaign/expiry'

/**
 * Vesting (D1): pay every link in up to four tranches, each a share of that
 * link's prize unlocking at its own time. All tranches expire with the
 * campaign. Off by default; the campaign is then exactly what it was. Adding
 * or removing a tranche shares the prize out evenly again; any share can then
 * be typed over.
 */
export function VestingSchedule({ plan, expiresAt, problem, disabled = false, onChange }: {
  plan: VestingStep[] | null
  /** The campaign expiry; suggested unlock times fall before it. */
  expiresAt: string | null
  problem: string | null
  disabled?: boolean
  onChange: (plan: VestingStep[] | null) => void
}) {
  const id = useId()
  const set = (index: number, patch: Partial<VestingStep>) => onChange(plan!.map((step, i) => (i === index ? { ...step, ...patch } : step)))

  return (
    <fieldset className="min-w-0 rounded-lg border border-outline-variant bg-surface-container-low p-md" data-testid="vesting-schedule">
      <legend className="px-xs font-mono text-label-md text-on-surface">Vesting (optional)</legend>
      {/* Only the box and its name toggle: a click on the explanation must not discard a typed schedule. */}
      <label className="flex min-h-11 w-fit cursor-pointer items-center gap-sm text-label-md font-semibold text-on-surface">
        <input type="checkbox" className="h-5 w-5" checked={plan !== null} disabled={disabled} aria-describedby={`${id}-about`}
          onChange={(event) => onChange(event.target.checked ? starterPlan(expiresAt) : null)} data-testid="vesting-toggle" />
        Pay each link in tranches
      </label>
      <p id={`${id}-about`} className="text-body-md text-on-surface-variant" data-testid="vesting-about">
        Each tranche is its own claimable balance on Stellar: the recipient can claim it from its unlock time until the campaign expires. Every tranche adds a sponsored reserve.
      </p>

      {plan && (
        <div className="mt-md flex flex-col gap-md">
          {plan.map((step, index) => (
            <div key={index} className="grid min-w-0 grid-cols-1 gap-sm sm:grid-cols-[8rem_1fr_auto] sm:items-end" data-testid="vesting-row">
              <Input label={`Tranche ${index + 1} %`} name={`trancheShare${index}`} inputMode="decimal" value={step.share} required
                className="min-w-0 w-full" disabled={disabled} aria-describedby={`${id}-problem`}
                onChange={(event) => set(index, { share: event.target.value.trim() })} />
              {index === 0 && step.unlockAt === null ? (
                <div className="flex min-w-0 flex-col gap-xs">
                  <span className="font-mono text-label-sm uppercase tracking-wider text-on-surface-variant">Unlocks</span>
                  <span className="flex min-h-11 flex-wrap items-center gap-sm text-body-md text-on-surface">
                    At funding
                    <Button type="button" variant="secondary" className="min-h-11" disabled={disabled}
                      onClick={() => set(0, { unlockAt: halfwayTo(plan[1]?.unlockAt || expiresAt) })}>Set a time</Button>
                  </span>
                </div>
              ) : (
                <Input label={`Tranche ${index + 1} unlocks`} name={`trancheUnlock${index}`} type="datetime-local" required
                  className="min-w-0 w-full" disabled={disabled} aria-describedby={`${id}-problem`}
                  value={step.unlockAt ? localExpiry(new Date(step.unlockAt)) : ''}
                  onChange={(event) => {
                    const at = new Date(event.target.value)
                    set(index, { unlockAt: Number.isFinite(at.getTime()) ? at.toISOString() : '' })
                  }} />
              )}
              {plan.length > 2 && (
                <Button type="button" variant="secondary" className="min-h-11" disabled={disabled}
                  onClick={() => onChange(evenShares(plan.filter((_, i) => i !== index)))}>Remove</Button>
              )}
            </div>
          ))}
          {plan.length < MAX_TRANCHES && (
            <Button type="button" variant="secondary" className="min-h-11 self-start" disabled={disabled}
              onClick={() => onChange(evenShares([...plan, { share: '', unlockAt: plan.at(-1)?.unlockAt ?? null }]))}>Add tranche</Button>
          )}
          <p id={`${id}-problem`} role={problem ? 'alert' : undefined} className={`text-body-md ${problem ? 'text-error' : 'text-on-surface-variant'}`} data-testid="vesting-problem">
            {problem ?? `${plan.length} tranches per link. Each link's prize is split by these percentages; the last tranche takes any rounding remainder. Timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`}
          </p>
        </div>
      )}
    </fieldset>
  )
}
