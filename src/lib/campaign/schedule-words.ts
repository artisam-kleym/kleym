/**
 * Schedules are stored in UTC. An organizer reads and picks them on their own
 * clock, so the hour is converted for display and any day change is said.
 */
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

/** `offset` is Date.getTimezoneOffset(): minutes behind UTC, so Manila is -480. */
export function localHour(runHour: number, offset: number): { time: string; dayShift: -1 | 0 | 1 } {
  const minutes = runHour * 60 - offset
  const inDay = ((minutes % 1440) + 1440) % 1440
  const hour = Math.floor(inDay / 60)
  return {
    time: `${hour % 12 === 0 ? 12 : hour % 12}:${String(inDay % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`,
    dayShift: Math.floor(minutes / 1440) as -1 | 0 | 1,
  }
}

const shiftNote = (shift: number) => (shift === 1 ? ' the next day' : shift === -1 ? ' the day before' : '')

export function hourLabel(runHour: number, offset: number): string {
  const { time, dayShift } = localHour(runHour, offset)
  return `${time}${shiftNote(dayShift)}`
}

export function scheduleWords(cadence: string | null, runHour: number, offset: number): string {
  if (!cadence) return 'Only when you use it'
  const [kind, arg] = cadence.split(':')
  const { time, dayShift } = localHour(runHour, offset)
  if (kind === 'daily') return `Every day at ${time}`
  // A weekday can simply move; the day before the 1st has no fixed number, so a month keeps its day and says the shift.
  if (kind === 'weekly') return `Every ${WEEKDAYS[(Number(arg) + dayShift + 7) % 7]} at ${time}`
  return `Every month on day ${arg}, ${time}${shiftNote(dayShift)}`
}
