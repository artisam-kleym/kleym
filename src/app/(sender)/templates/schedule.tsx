'use client'

import { useSyncExternalStore } from 'react'
import { scheduleWords } from '@/lib/campaign/schedule-words'

const never = () => () => {}

/** Null until the browser says where the reader is. */
export function useTimezoneOffset(): number | null {
  return useSyncExternalStore(never, () => new Date().getTimezoneOffset(), () => null)
}

export function ScheduleText({ cadence, runHour }: { cadence: string | null; runHour: number }) {
  const offset = useTimezoneOffset()
  return <>{scheduleWords(cadence, runHour, offset ?? 0)}{cadence && offset === null && ' UTC'}</>
}
