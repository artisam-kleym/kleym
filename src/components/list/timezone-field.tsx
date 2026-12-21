'use client'

import { useSyncExternalStore } from 'react'

const never = () => () => {}

/** Tells a date filter which day the reader means. Without scripts it is UTC, which is what the page then shows. */
export function TimezoneField() {
  const offset = useSyncExternalStore(never, () => new Date().getTimezoneOffset(), () => 0)
  return <input type="hidden" name="tz" value={offset} readOnly />
}
