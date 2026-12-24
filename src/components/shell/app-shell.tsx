import type { ReactNode } from 'react'
import { Sidebar, type OrgOption } from './sidebar'

/** Top bar above a centred content column, capped at 1200px. */
export function AppShell({
  children,
  organizations = [],
  activeOrganizationId = null,
  isAdmin = false,
}: {
  children: ReactNode
  organizations?: OrgOption[]
  activeOrganizationId?: string | null
  isAdmin?: boolean
}) {
  return (
    <div className="product-ui">
      <a href="#app-content" className="app-skip-link">
        Skip to content
      </a>
      <Sidebar
        organizations={organizations}
        activeOrganizationId={activeOrganizationId}
        isAdmin={isAdmin}
      />
      <main
        id="app-content"
        tabIndex={-1}
        className="product-main mx-auto min-w-0 max-w-[1200px] px-margin-mobile py-lg md:px-lg md:py-xl"
      >
        {children}
      </main>
    </div>
  )
}
