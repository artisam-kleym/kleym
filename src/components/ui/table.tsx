import { clsx } from 'clsx'
import type { ReactNode } from 'react'
import { Icon } from './icon'

/** §5.5. Wrapped in overflow-x-auto with min-w so it scrolls rather than squashing. */
export function Table({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <>
      <div
        className="table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Scrollable table"
      >
        <table
          className={clsx(
            'w-full min-w-[800px] border-collapse text-left',
            className,
          )}
        >
          {children}
        </table>
      </div>
      <p className="table-hint">
        <Icon name="arrow_forward" size={16} />
        Scroll sideways to see all columns.
      </p>
    </>
  )
}

export function TableHead({ columns }: { columns: string[] }) {
  return (
    <thead className="border-b border-outline-variant/40 bg-surface-container-low">
      <tr>
        {columns.map((column) => (
          <th
            key={column}
            scope="col"
            className="px-lg py-4 font-mono text-label-sm uppercase tracking-wider text-on-surface-variant"
          >
            {column}
          </th>
        ))}
      </tr>
    </thead>
  )
}

export function TableRow({ children }: { children: ReactNode }) {
  return (
    <tr className="border-b border-outline-variant/20 transition-colors hover:bg-surface-container-low">
      {children}
    </tr>
  )
}

export function TableCell({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <td className={clsx('px-lg py-4 font-mono text-label-md', className)}>
      {children}
    </td>
  )
}

/**
 * §3: every Stellar address, hash or balance ID is mono, truncated, copyable.
 * Never render a raw 56-character key inline — it destroys the layout and is
 * unreadable anyway.
 */
export function StellarAddress({
  value,
  className,
}: {
  value: string
  className?: string
}) {
  const short =
    value.length > 12 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value
  return (
    <span
      className={clsx(
        'font-mono text-label-sm text-on-surface-variant',
        className,
      )}
      title={value}
    >
      {short}
    </span>
  )
}
