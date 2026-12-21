import Link from 'next/link'
import type { ReactNode } from 'react'

/** The way back, the title and one line about the page. The same on every organizer page. */
export function PageTop({ back, title, children, action }: {
  back?: { href: string; label: string }
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div>
      {back && <Link href={back.href} className="inline-flex min-h-11 items-center text-label-md text-primary hover:underline">Back to {back.label}</Link>}
      <div className="flex flex-wrap items-start justify-between gap-md">
        <div className="min-w-0">
          <h1 className="break-words text-headline-lg font-bold text-primary">{title}</h1>
          {children && <div className="mt-xs max-w-2xl text-on-surface-variant">{children}</div>}
        </div>
        {action}
      </div>
    </div>
  )
}
