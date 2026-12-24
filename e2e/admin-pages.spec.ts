import { test, expect } from '@playwright/test'

/** The seeded e2e account is an Admin, so its name is on /admin/users and in the audit log. */
const NAME = process.env.E2E_USERNAME ?? 'e2e'
const PAGES = ['/admin', '/admin/users', '/admin/campaigns', '/admin/audit', '/admin/privacy', '/admin/reconciliation']

test('an admin can open every staff page', async ({ page }) => {
  for (const path of PAGES) {
    await page.goto(path)
    await expect(page.locator('main').getByRole('heading').first()).toBeVisible()
  }
  await page.goto('/admin/users')
  await expect(page.getByRole('cell', { name: NAME, exact: true })).toBeVisible()
})

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } })
  test('no staff data is in the response body, not just hidden on screen', async ({ request }) => {
    for (const path of PAGES) {
      const body = await (await request.get(path, { maxRedirects: 0 })).text()
      for (const leak of [`>${NAME}<`, `"${NAME}"`, 'Organisations', 'Deactivating', 'auth.', 'recipient data']) expect(body, `${path}: ${leak}`).not.toContain(leak)
    }
  })
})
