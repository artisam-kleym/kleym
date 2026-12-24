'use client'

import { useId } from 'react'
import { Input } from '@/components/ui'
import { EXPIRY_PRESETS, expiryShort, localExpiry, presetExpiry, type ExpiryChoice } from '@/lib/campaign/expiry'

/** Selected choices carry a tint as well as a stronger edge, not edge colour alone. */
export const choiceStyle = (selected: boolean) =>
  `rounded-full border-2 ${selected ? 'border-primary bg-secondary-container/40' : 'border-outline-variant bg-surface-container-lowest hover:border-outline'}`

export function ExpiryPicker({ value, choice, error, onChange }: {
  value: string
  choice: ExpiryChoice
  error: string | null
  onChange: (value: string, choice: ExpiryChoice) => void
}) {
  const id = useId()
  const clock = value.length > 16 && Number.isFinite(new Date(value).getTime()) ? localExpiry(new Date(value)) : value
  const [date = '', time = ''] = clock.split('T')

  return (
    <fieldset className="solid-card min-w-0 p-lg">
      <legend className="sr-only">How long can they claim?</legend>
      <p aria-hidden="true" className="mb-md font-semibold text-on-surface">How long can they claim?</p>
      <div className="flex flex-wrap gap-sm">
        {[...EXPIRY_PRESETS, { id: 'custom' as const, label: 'Pick a date' }].map((preset) => (
          <button key={preset.id} type="button" aria-pressed={choice === preset.id} className={`min-h-11 px-md py-sm font-medium ${choiceStyle(choice === preset.id)}`}
            onClick={() => onChange(preset.id === 'custom' ? value : presetExpiry(preset.id), preset.id)}>
            {preset.label}
          </button>
        ))}
      </div>
      {choice === 'custom' && (
        <div className="mt-md grid min-w-0 grid-cols-1 gap-md sm:grid-cols-2">
          <Input label="Date" name="expiryDate" type="date" value={date} required
            className="min-w-0 w-full" aria-invalid={!!error} aria-describedby={`${id}-deadline`}
            onChange={(event) => onChange(`${event.target.value}T${time}`, 'custom')} />
          <Input label="Time" name="expiryTime" type="time" step={60} value={time} required
            className="min-w-0 w-full" aria-invalid={!!error} aria-describedby={`${id}-deadline`}
            onChange={(event) => onChange(`${date}T${event.target.value}`, 'custom')} />
        </div>
      )}
      <p id={`${id}-deadline`} role={error ? 'alert' : 'status'} className={`mt-md break-words text-label-md ${error ? 'text-error' : 'text-on-surface-variant'}`}>
        {error ?? <>Links stop working on <strong data-testid="expiry-deadline">{expiryShort(value)}</strong>. After that you can take back anything not claimed.</>}
      </p>
    </fieldset>
  )
}
