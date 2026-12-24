'use client'

import { LocalTime } from '@/components/ui'
import { useExpired } from '@/lib/campaign/use-expired'

/** Turns over at the deadline without a reload, together with the Get it back banner. */
export function Deadline({ expiresAt, expired }: { expiresAt: string; expired: boolean }) {
  return (
    <>
      <p className="text-label-md text-on-surface-variant">{useExpired(expiresAt, expired) ? 'Ended' : 'Links work until'}</p>
      <p className="mt-[6px] text-body-lg font-semibold text-on-surface"><LocalTime iso={expiresAt} /></p>
    </>
  )
}
