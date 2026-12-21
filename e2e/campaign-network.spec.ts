import { expect, test, type Page } from '@playwright/test'
import { USDC, fakeWallet, fillWhat, next, stubLookups, typeWallet, useWords } from './send-prizes'

const sender = 'GBV6O3M2T6MEAC452TFCRJIQ7OUDD3GUZR3VXTVSME6WLQDXGFOQQY5A'
const PUBLIC = 'Public Global Stellar Network ; September 2015'

async function reachCheck(page: Page, people: string[] | number = 2) {
  await fillWhat(page, { amount: '5', people })
  await next(page)
  await next(page)
}

for (const width of [393, 1440]) {
  test(`starts each step at the top with accessible focus at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 })
    await stubLookups(page)
    await fillWhat(page, { people: 3 })
    const panel = page.getByTestId('wizard-interactive')
    await page.getByTestId('next-step').scrollIntoViewIfNeeded()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(50)
    for (const [press, title] of [['next', 'Who can claim?'], ['next', 'Check and pay'], ['back', 'Who can claim?'], ['back', 'What are you sending?']] as const) {
      const button = press === 'next' ? page.getByTestId('next-step') : page.getByRole('button', { name: 'Back', exact: true })
      await button.click()
      await expect(panel).toHaveAttribute('aria-label', title)
      await expect(panel).toBeFocused()
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    }
    await expect(page.getByLabel('How many people?')).toHaveValue('3')
  })
}

for (const scenario of ['wrong-network', 'cancelled'] as const) {
  test(`shows ${scenario} wallet feedback before paying`, async ({ page }) => {
    await fakeWallet(page, sender, PUBLIC, scenario === 'cancelled' ? 'access' : null)
    await stubLookups(page)
    await reachCheck(page)
    await page.getByTestId('sender-connect-wallet').click()
    await expect(page.getByTestId('sender-wallet-error')).toHaveText(
      scenario === 'wrong-network' ? 'Switch Varial Wallet to Testnet, then try again.' : 'User declined connection',
    )
    await expect(page.getByText('Connect your wallet')).toBeVisible()
    await expect(page.getByTestId('sender-connect-wallet')).toBeEnabled()
  })
}

test('checks the spendable balance, not the total one', async ({ page }) => {
  await stubLookups(page)
  await page.route('**/api/stellar/account?*', (route) => route.fulfill({ json: { network: 'testnet', exists: true, balances: [
    { ...USDC, balance: '100', availableBalance: '65' },
    { assetCode: 'XLM', assetIssuer: null, balance: '0', availableBalance: '0' },
  ] } }))
  await reachCheck(page, 14)
  await typeWallet(page, sender)
  await expect(page.getByText('You have 65 USDC. This needs 70.')).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByLabel('How many people?').fill('13')
  await next(page)
  await next(page)
  await expect(page.getByText('Enough USDC')).toBeVisible()
})

test('does not query an invalid address, and retries a provider failure without calling it an absent account', async ({ page }) => {
  let reads = 0
  await stubLookups(page)
  await page.route('**/api/stellar/account?*', (route) => {
    reads++
    return reads === 1 ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: { network: 'testnet', exists: true, balances: [{ ...USDC, balance: '20', availableBalance: '15' }] } })
  })
  await reachCheck(page)
  await typeWallet(page, 'G'.repeat(56))
  await expect(page.getByText('That is not a wallet address')).toBeVisible()
  await page.waitForTimeout(150)
  expect(reads).toBe(0)
  await page.getByLabel('Wallet address', { exact: true }).fill(sender)
  await expect(page.getByRole('button', { name: 'Retry balance check' })).toBeVisible()
  await expect(page.getByText('This wallet is not active yet')).toHaveCount(0)
  await page.getByRole('button', { name: 'Retry balance check' }).click()
  await expect(page.getByText('You have 15 USDC. This needs 10.')).toBeVisible()
  expect(reads).toBe(2)
})

test('follows a switched wallet account and blocks a wrong network (#151)', async ({ page }) => {
  const second = 'GDQNY3PBOJOKYZSRMK2S7LHHGWZIUISD4QORETLMXEWXBI7KFZZMKTL3'
  await fakeWallet(page, sender)
  await stubLookups(page)
  await reachCheck(page)
  await page.getByTestId('sender-connect-wallet').click()
  await expect(page.getByText('Paying from GBV6…QY5A.')).toBeVisible()
  await useWords(page)
  await expect(page.getByTestId('create-links')).toBeEnabled()

  await page.evaluate((address) => { (window as unknown as { walletAddress: string }).walletAddress = address }, second)
  await expect(page.getByText('Paying from GDQN…KTL3.')).toBeVisible()
  await expect(page.getByTestId('sender-wallet-notice')).toHaveCount(0)

  await page.evaluate((passphrase) => { (window as unknown as { walletPassphrase: string }).walletPassphrase = passphrase }, PUBLIC)
  await expect(page.getByTestId('sender-wallet-notice')).toHaveText('Switch Varial Wallet to Testnet. Kleym will not prepare a transaction on another network.')
  await expect(page.getByTestId('create-links')).toBeDisabled()
  await page.evaluate(() => { (window as unknown as { walletPassphrase: string }).walletPassphrase = 'Test SDF Network ; September 2015' })
  await expect(page.getByTestId('sender-wallet-notice')).toHaveCount(0)
  await expect(page.getByTestId('create-links')).toBeEnabled()
})
