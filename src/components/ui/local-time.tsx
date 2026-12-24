'use client'

import { useLocalTime } from '@/lib/campaign/use-expired'

export function LocalTime({ iso }: { iso: string }) {
  return <time dateTime={iso}>{useLocalTime(iso)}</time>
}
