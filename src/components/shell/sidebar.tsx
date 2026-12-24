'use client'

import { clsx } from 'clsx'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/ui'
import { OrgSwitcher, type OrgOption } from './org-switcher'
import { LogoutButton } from './logout-button'

export type { OrgOption }

interface NavItem {
  href: string
  label: string
  /** Other routes that count as this item being active. */
  match?: string[]
}

/**
 * Three destinations an organizer needs. Templates and history live on Home,
 * approvals appear on Home when an organisation uses them, and the pages stay
 * reachable at their old URLs.
 */
const NAV: NavItem[] = [
  { href: '/dashboard', label: 'Home', match: ['/campaigns', '/history', '/templates', '/approvals'] },
  { href: '/campaigns/new', label: 'Send prizes' },
  { href: '/settings', label: 'Settings' },
]

function isActive(item: NavItem, pathname: string): boolean {
  if (pathname === '/campaigns/new' || pathname.startsWith('/campaigns/new/')) return item.href === '/campaigns/new'
  return [item.href, ...(item.match ?? [])].some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

function NavLinks({ pathname, onNavigate, isAdmin = false }: { pathname: string; onNavigate?: () => void; isAdmin?: boolean }) {
  const items = isAdmin ? [...NAV, { href: '/admin', label: 'Admin' }] : NAV
  return (
    <>
      {items.map((item) => {
        const active = isActive(item, pathname)
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? 'page' : undefined}
            className={clsx(
              'flex min-h-11 items-center rounded-lg px-4 text-body-md font-medium',
              active ? 'bg-secondary-container text-primary' : 'text-on-surface-variant hover:bg-surface-container-low hover:text-primary',
            )}
          >
            {item.label}
          </Link>
        )
      })}
    </>
  )
}

function Brand() {
  return (
    <Link href="/dashboard" className="nav-brand flex min-h-11 items-center gap-sm text-primary">
      {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark */}
      <img src="/brand/kleym-k.png" alt="" width={30} height={30} />
      <span className="text-headline-sm font-bold">Kleym</span>
    </Link>
  )
}

/** Kept as `Sidebar` for its importers; it is now a top bar. */
export function Sidebar({
  organizations,
  activeOrganizationId,
  isAdmin = false,
}: {
  organizations: OrgOption[]
  activeOrganizationId: string | null
  isAdmin?: boolean
}) {
  const pathname = usePathname()
  return (
    <>
      <header className="product-nav sticky top-0 z-20 border-b border-outline-variant bg-surface-container-lowest">
        <div className="mx-auto hidden min-h-16 max-w-[1200px] items-center justify-between gap-lg px-lg lg:flex">
          <Brand />
          <nav aria-label="Main" className="flex items-center gap-xs">
            <NavLinks pathname={pathname} isAdmin={isAdmin} />
          </nav>
          <div className="flex items-center gap-md">
            <OrgSwitcher organizations={organizations} activeOrganizationId={activeOrganizationId} />
            <LogoutButton />
          </div>
        </div>
        <MobileHeader key={pathname} pathname={pathname} organizations={organizations} activeOrganizationId={activeOrganizationId} isAdmin={isAdmin} />
      </header>
      {pathname.startsWith('/admin') && (
        <nav aria-label="Administration" className="admin-nav mx-auto mt-lg max-w-[1200px] px-margin-mobile md:px-lg">
          {[
            ['/admin', 'Overview'],
            ['/admin/users', 'Users'],
            ['/admin/campaigns', 'All campaigns'],
            ['/admin/audit', 'Audit log'],
            ['/admin/reconciliation', 'Reconciliation'],
            ['/admin/privacy', 'Privacy'],
          ].map(([href, label]) => (
            <Link key={href} href={href} aria-current={pathname === href ? 'page' : undefined}>
              {label}
            </Link>
          ))}
        </nav>
      )}
    </>
  )
}

function MobileHeader({
  pathname,
  organizations,
  activeOrganizationId,
  isAdmin,
}: {
  pathname: string
  organizations: OrgOption[]
  activeOrganizationId: string | null
  isAdmin: boolean
}) {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    // Safari does not focus buttons after a pointer click. Escape must still
    // dismiss the open menu when focus remains outside the header.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      toggle.current?.focus()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [open])
  return (
    <div className="px-margin-mobile py-sm lg:hidden">
      <div className="flex min-h-11 items-center justify-between gap-md">
        <Brand />
        <button
          ref={toggle}
          type="button"
          aria-expanded={open}
          aria-controls="mobile-main-menu"
          onClick={() => setOpen(!open)}
          className="flex min-h-11 items-center gap-sm rounded-lg px-sm text-label-md text-primary"
        >
          <Icon name={open ? 'close' : 'menu'} />
          {open ? 'Close menu' : 'Menu'}
        </button>
      </div>
      <div id="mobile-main-menu" hidden={!open}>
        <nav aria-label="Main" className="flex flex-col gap-xs py-sm">
          <NavLinks pathname={pathname} onNavigate={() => setOpen(false)} isAdmin={isAdmin} />
        </nav>
        <div className="flex flex-col gap-sm border-t border-outline-variant py-sm">
          <OrgSwitcher organizations={organizations} activeOrganizationId={activeOrganizationId} />
          <LogoutButton />
        </div>
      </div>
    </div>
  )
}
