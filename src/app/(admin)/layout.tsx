import type { ReactNode } from 'react'
import { requireAdminPage } from '@/lib/api/admin'
import { AppShell } from '@/components/shell/app-shell'

export const dynamic = 'force-dynamic'

/** Guards the shell only. Each page also calls `requireAdminPage` itself. */
export default async function AdminLayout({
  children,
}: {
  children: ReactNode
}) {
  await requireAdminPage()
  return <AppShell isAdmin>{children}</AppShell>
}
