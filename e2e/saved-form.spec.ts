import { expect, test, type Page } from '@playwright/test'
import { Keypair } from '@stellar/stellar-sdk'
import { fakeWallet, fillWhat, fitsScreen, next, shoot, stubCampaignApi, stubLookups } from './send-prizes'

const SENDER = Keypair.random().publicKey()
const stored = (page: Page) => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('kleym.send-prizes.')).map(([, value]) => value))

test.beforeEach(async ({ page }) => { await stubLookups(page) })

for (const width of [375, 1280]) {
  test(`a refresh brings back every step at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await fillWhat(page, { people: ['Ana', 'Ben'], name: 'Hack night' })
    await expect(page.getByTestId('form-restored')).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('form-restored')).toContainText('We brought back the form')
    await expect(page.getByLabel('How much does each person get?')).toHaveValue('10')
    await expect(page.getByLabel(/One name per line/)).toHaveValue('Ana\nBen')
    await expect(page.getByLabel(/What is this for/)).toHaveValue('Hack night')
    expect(await fitsScreen(page)).toBe(true)
    await shoot(page, `form-restored-${width}`)

    await next(page)
    await page.locator('input[name="claimPolicy"][value="wallet"]').check({ force: true })
    const wallets = [Keypair.random().publicKey(), Keypair.random().publicKey()].join('\n')
    await page.getByLabel('Paste their wallet addresses').fill(wallets)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Who can claim?' })).toBeVisible()
    await expect(page.getByLabel('Paste their wallet addresses')).toHaveValue(wallets)

    await next(page)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Check and pay' })).toBeVisible()
    await expect(page.getByTestId('sender-connect-wallet')).toHaveText(/Connect/)
    await expect(page.getByTestId('create-links')).toBeDisabled()
  })
}

test('Start over asks first, then clears for good', async ({ page }) => {
  await fillWhat(page)
  await page.reload()
  await page.getByTestId('form-start-over').click()
  await page.getByRole('button', { name: 'Keep it' }).click()
  await expect(page.getByLabel('How much does each person get?')).toHaveValue('10')
  await page.getByTestId('form-start-over').click()
  await page.getByTestId('form-clear').click()
  await expect(page.getByLabel('How much does each person get?')).toHaveValue('')
  await expect(page.getByLabel(/One name per line/)).toHaveValue('')
  expect(await stored(page)).toEqual([])
  await page.reload()
  await expect(page.getByLabel('How much does each person get?')).toHaveValue('')
})

test('a pasted secret key is never written down', async ({ page }) => {
  await fillWhat(page)
  const secret = Keypair.random().secret()
  await page.getByLabel(/One name per line/).fill(`Ana\n${secret}`)
  await expect(page.getByText(/is a secret key/)).toBeVisible()
  expect(await stored(page)).toHaveLength(1)
  expect((await stored(page)).join()).not.toContain(secret)
})

test('nothing is kept once the campaign exists, so nobody is paid twice', async ({ page }) => {
  await fakeWallet(page, SENDER)
  await stubCampaignApi(page)
  let atPayment: string[] | null = null
  await page.route('**/api/campaigns/*/batches/prepare', async (route) => {
    atPayment = await stored(page)
    await route.fulfill({ status: 409, json: { detail: 'Held for review.' } })
  })
  await fillWhat(page)
  await next(page)
  await next(page)
  await page.getByTestId('sender-connect-wallet').click()
  await page.getByTestId('backup-skip').click()
  await page.getByTestId('create-links').click()
  // Links exist now, but not one of their keys may be in the kept form.
  expect((await stored(page)).join()).not.toMatch(/S[A-Z2-7]{55}/)
  await page.getByTestId('file-found').click()
  await expect(page.getByTestId('sender-wallet-error')).toHaveText('Held for review.')
  expect(atPayment).toEqual([])
  expect(await stored(page)).toEqual([])
})
