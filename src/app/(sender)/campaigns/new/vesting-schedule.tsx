'use client'

import { useId } from 'react'
import { Button, Input } from '@/components/ui'
import { MAX_TRANCHES, type VestingStep } from '@/lib/campaign/tranches'
import { localExpiry } from '@/lib/campaign/expiry'

/** Two halves: half at funding, half a week later. A starting point, edited in place. */
const STARTER = (): VestingStep[] => [
  { share: '50', unlockAt: null },
  { share: '50', unlockAt: new Date(Date.now() + 7 * 86_400_000).toISOString() },
]

/**
 * Vesting (D1): pay every link in up to four tranches, each a share of that
 * link's prize unlocking at its own time. All tranches expire with the
 * campaign. Off by default; the campaign is then exactly what it was.
 */
export function VestingSchedule({ plan, problem, disabled = false, onChange }: {
  plan: VestingStep[] | null
  problem: string | null
  disabled?: boolean
  onChange: (plan: VestingStep[] | null) => void
}) {
  const id = useId()
  const set = (index: number, patch: Partial<VestingStep>) => onChange(plan!.map((step, i) => (i === index ? { ...step, ...patch } : step)))

  return (
    <fieldset className="min-w-0 rounded-lg border border-outline-variant bg-surface-container-low p-md" data-testid="vesting-schedule">
      <legend className="px-xs font-mono text-label-md text-on-surface">Vesting (optional)</legend>
      <label className="flex items-start gap-sm">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={plan !== null} disabled={disabled}
          onChange={(event) => onChange(event.target.checked ? STARTER() : null)} data-testid="vesting-toggle" />
        <span className="flex flex-col gap-xs">
          <span className="text-label-md font-semibold text-on-surface">Pay each link in tranches</span>
          <span className="text-body-md text-on-surface-variant">
            Each tranche is its own claimable balance on Stellar: the recipient can claim it from its unlock time until the campaign expires. Every tranche adds a sponsored reserve.
          </span>
        </span>
      </label>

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
                      onClick={() => set(0, { unlockAt: new Date(Date.now() + 86_400_000).toISOString() })}>Set a time</Button>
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
                  onClick={() => onChange(plan.filter((_, i) => i !== index))}>Remove</Button>
              )}
            </div>
          ))}
          {plan.length < MAX_TRANCHES && (
            <Button type="button" variant="secondary" className="min-h-11 self-start" disabled={disabled}
              onClick={() => onChange([...plan, { share: '', unlockAt: plan.at(-1)?.unlockAt ?? null }])}>Add tranche</Button>
          )}
          <p id={`${id}-problem`} role={problem ? 'alert' : undefined} className={`text-body-md ${problem ? 'text-error' : 'text-on-surface-variant'}`} data-testid="vesting-problem">
            {problem ?? `${plan.length} tranches per link. Each link's prize is split by these percentages; the last tranche takes any rounding remainder. Timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`}
          </p>
        </div>
      )}
    </fieldset>
  )
}
