import { beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ user: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ getSessionUser: session.user }))
vi.mock('@/lib/db/client', () => ({ prisma: {} }))
// Both throw in Next.js; that throw is what stops the page from reading anything.
vi.mock('next/navigation', () => ({
  redirect: (to: string) => { throw new Error(`redirect ${to}`) },
  notFound: () => { throw new Error('not found') },
}))

import { requireAdminPage } from '@/lib/api/admin'

beforeEach(() => session.user.mockReset())

describe('requireAdminPage', () => {
  it('sends a signed-out visitor to sign in', async () => {
    session.user.mockResolvedValue(null)
    await expect(requireAdminPage()).rejects.toThrow('redirect /login')
  })
  it('answers a signed-in organizer as if the page did not exist', async () => {
    session.user.mockResolvedValue({ id: 'u1', username: 'organizer', role: 'SENDER' })
    await expect(requireAdminPage()).rejects.toThrow('not found')
  })
  it('lets an admin through', async () => {
    session.user.mockResolvedValue({ id: 'u2', username: 'admin', role: 'ADMIN' })
    await expect(requireAdminPage()).resolves.toBeUndefined()
  })
})
