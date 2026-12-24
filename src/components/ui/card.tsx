import { clsx } from 'clsx'
import type { ReactNode } from 'react'

/** §5.2 glass card — dashboard. */
export function GlassCard({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return <div className={clsx('glass-card p-lg', className)}>{children}</div>
}

/** §5.2 solid card — wizard. */
export function SolidCard({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      className={clsx(
        'solid-card min-w-0 rounded-xl border border-outline-variant bg-surface-container-lowest p-md sm:p-lg',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** §5.2 claim panel — 4px accent-yellow bar pinned to the top edge. */
export function ClaimPanel({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      className={clsx(
        'claim-card relative overflow-hidden rounded-2xl border-2 border-surface-variant',
        'bg-surface-container-lowest shadow-[0_12px_32px_rgba(26,43,62,0.08)]',
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-1 bg-accent-yellow"
      />
      <div className="p-xl">{children}</div>
    </div>
  )
}
