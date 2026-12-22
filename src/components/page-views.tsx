'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { report, startAnalytics } from '@/lib/analytics/browser'

/** Mounted by the organizer layout, and nowhere else, when analytics is on. Must come before the page it counts. */
export function PageViews() {
  const path = usePathname()
  useEffect(() => {
    startAnalytics()
    report({ event: '$pageview', path })
  }, [path])
  return null
}
