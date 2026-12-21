import { test, expect } from '@playwright/test'
import { Keypair } from '@stellar/stellar-sdk'
import { fitsScreen, storedCampaign } from './send-prizes'

/** Settings, templates, history, approvals and search, against the real server and database. */
test.use({ timezoneId: 'Asia/Manila' })

const SENDER = Keypair.random().publicKey()

test('search finds a campaign by name and by whether it is finished', async ({ page }) => {
  const name = `Findable ${Date.now()}`
  await storedCampaign(SENDER, name, ['CLAIMED', 'EXPIRED'], { status: 'EXPIRED', ended: true })
  await page.goto('/dashboard')
  await page.getByRole('link', { name: 'Search campaigns' }).click()
  await page.getByLabel('Campaign name').fill(name.toLowerCase())
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByTestId('campaign-list').getByRole('listitem')).toHaveCount(1)
  await expect(page.getByTestId('campaign-list')).toContainText('Money to take back')
  await page.getByLabel('Show').selectOption('finished')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByText('No campaign matches.', { exact: false })).toBeVisible()
  await page.getByRole('link', { name: 'Show all campaigns' }).click()
  await expect(page.getByTestId('campaign-list')).toBeVisible()
})

test('claim history sends the reader’s own time zone with its dates', async ({ page }) => {
  await page.goto('/history')
  await page.getByLabel('From').fill('2026-01-01')
  await page.getByRole('button', { name: 'Show', exact: true }).click()
  await expect(page).toHaveURL(/tz=-480/)
  await expect(page.getByRole('heading', { name: 'Claim history' })).toBeVisible()
})

test('a template is scheduled on the organizer’s own clock', async ({ page }) => {
  const name = `Weekly ${Date.now()}`
  await page.goto('/templates')
  // From the page, so the request carries its session the way Save as template does.
  const status = await page.evaluate(async (body) => (await fetch('/api/templates', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status,
    { name, recipientsCsv: 'Ana\nBen', terms: { network: 'testnet', senderPublicKey: SENDER, assetCode: 'XLM', amountPerLink: '5', expiryDays: 7 } })
  expect(status).toBeLessThan(300)
  await page.goto('/templates')
  await expect(page.getByTestId('template-list')).toContainText('Only when you use it')
  await page.getByRole('link', { name: new RegExp(name) }).click()
  await expect(page.getByTestId('template-terms')).toHaveText('5 XLM each. Links work for 7 days. Anyone with the link can claim.')
  await page.getByTestId('template-cadence').selectOption('weekly')
  await page.getByRole('combobox', { name: 'Day', exact: true }).selectOption({ label: 'Monday' })
  // 01:00 UTC is what the server keeps; Manila reads it as nine in the morning.
  await page.getByRole('combobox', { name: 'Time', exact: true }).selectOption({ label: '9:00 AM' })
  const patch = page.waitForRequest((request) => request.method() === 'PATCH')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await patch).postDataJSON()).toMatchObject({ cadence: 'weekly:1', runHour: 1 })
  await expect(page.getByText('Saved.')).toBeVisible()
  await expect(page.getByText('Every Monday at 9:00 AM', { exact: false })).toBeVisible()
  await page.getByTestId('template-toggle').click()
  await expect(page.getByRole('button', { name: 'Turn schedule on' })).toBeVisible()
  await page.goto('/templates')
  await expect(page.getByRole('link', { name: new RegExp(name) })).toContainText('Paused')
})

test('an owner adds a teammate, changes their role and removes them', async ({ page }) => {
  const username = `mate${Date.now()}`
  await page.goto('/settings')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('What they can do').selectOption('VIEWER')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText(`Send ${username} this invite link.`)).toBeVisible()
  await expect(page.getByLabel('Username')).toHaveValue('')
  const role = page.getByLabel(`Role for ${username}`)
  await expect(role).toHaveValue('VIEWER')
  await role.selectOption('APPROVER')
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible()
  await page.reload()
  await expect(role).toHaveValue('APPROVER')
  page.on('dialog', (dialog) => void dialog.accept())
  await page.getByRole('button', { name: `Remove ${username}` }).click()
  await expect(role).toHaveCount(0)
})

test('the approval rule turns on, reaches Approvals, and turns off', async ({ page }) => {
  await page.goto('/settings')
  const open = () => page.getByText('Approval before paying').click()
  await open()
  await page.getByLabel('Big campaigns need approval').check()
  await page.getByLabel('From this total').fill('1000')
  const rule = page.locator('details', { hasText: 'Approval before paying' })
  await rule.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(rule.getByText('Saved.')).toBeVisible()
  await expect(rule.getByText('From 1000')).toBeVisible()
  await page.goto('/approvals')
  await expect(page.getByText('Campaigns worth 1000 or more need a yes from someone else', { exact: false })).toBeVisible()
  await page.goto('/settings')
  await open()
  await page.getByLabel('Big campaigns need approval').uncheck()
  await rule.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(rule.getByText('Saved.')).toBeVisible()
  await page.goto('/approvals')
  await expect(page.getByText('Approvals are off', { exact: false })).toBeVisible()
})

test('everyone in a campaign fits a phone without a sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  const id = await storedCampaign(SENDER, 'Everyone', ['CLAIMED', 'ACTIVE'], { status: 'PARTIAL' })
  await page.goto(`/campaigns/${id}/links`)
  await expect(page.getByTestId('people').getByRole('listitem')).toHaveCount(2)
  await page.getByRole('button', { name: 'Turn off', exact: true }).click()
  await expect(page.getByText('You cannot undo this.', { exact: false })).toBeVisible()
  // The table this replaced scrolled inside its own box, which the page width alone does not show.
  expect(await page.evaluate(() => [...document.querySelectorAll('main *')].filter((node) => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX === 'auto').length)).toBe(0)
  expect(await fitsScreen(page)).toBe(true)
  await page.getByRole('button', { name: 'Turn off link' }).click()
  await expect(page.getByTestId('people')).toContainText('Turned off')
})

test('nothing runs off a small phone, with every setting open', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  for (const path of ['/campaigns', '/history', '/templates', '/approvals', '/settings', '/settings/security']) {
    await page.goto(path)
    await page.locator('details').evaluateAll((all) => all.forEach((one) => { (one as HTMLDetailsElement).open = true }))
    expect(await fitsScreen(page), path).toBe(true)
  }
})
