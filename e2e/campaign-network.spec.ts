import { expect, test } from '@playwright/test'

const sender = 'GBV6O3M2T6MEAC452TFCRJIQ7OUDD3GUZR3VXTVSME6WLQDXGFOQQY5A'
const issuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'

for (const width of [393, 1440]) {
  test(`starts campaign steps at the top with accessible focus at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 })
    await page.route('**/api/stellar/account?*', route => route.fulfill({ json: { network: 'testnet', exists: true, balances: [
      { assetCode: 'USDC', assetIssuer: issuer, balance: '100', availableBalance: '100' },
      { assetCode: 'XLM', assetIssuer: null, balance: '0', availableBalance: '0' },
    ] } }))
    await page.goto('/campaigns/new')
    await page.getByLabel('Campaign name').fill('Step navigation regression')
    await page.getByLabel('Funding account', { exact: true }).fill(sender)
    await page.getByLabel('Amount per link', { exact: true }).fill('1')
    const next = page.getByTestId('next-step')
    await expect(next).toBeEnabled()
    await next.scrollIntoViewIfNeeded()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100)
    await next.click()
    const panel = page.getByTestId('wizard-interactive')
    await expect(panel).toHaveAttribute('aria-label', 'Recipients & expiry')
    await expect(panel).toBeFocused()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    await page.getByLabel('Number of links', { exact: true }).fill('3')
    await next.scrollIntoViewIfNeeded()
    await next.click()
    await expect(panel).toHaveAttribute('aria-label', 'Review & create')
    await expect(panel).toBeFocused()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(panel).toHaveAttribute('aria-label', 'Recipients & expiry')
    await expect(panel).toBeFocused()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    await expect(page.getByLabel('Number of links', { exact: true })).toHaveValue('3')
    // No keys, campaign registration, wallet approval or chain submission.
  })
}

for (const scenario of ['wrong-network', 'cancelled'] as const) {
  test(`shows ${scenario} wallet feedback on funding setup`, async ({ page }) => {
    // Clean Chromium profile: emulate the documented extension message boundary,
    // not a real wallet or signature. Real Varial Wallet acceptance is recorded separately.
    await page.addInitScript(({ sender, scenario }) => {
      window.addEventListener('message', (event) => {
        const request = event.data
        if (event.source !== window || request?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return
        const replies: Record<string, Record<string, unknown>> = {
          REQUEST_CONNECTION_STATUS: { isConnected: true },
          REQUEST_ACCESS: scenario === 'cancelled'
            ? { apiError: { code: -4, message: 'User declined connection' } }
            : { publicKey: sender },
          REQUEST_PUBLIC_KEY: { publicKey: sender },
          REQUEST_NETWORK: { network: 'PUBLIC', networkPassphrase: 'Public Global Stellar Network ; September 2015' },
          // @stellar/freighter-api 6 asks for network details; an unanswered request never settles.
          REQUEST_NETWORK_DETAILS: { networkDetails: { network: 'PUBLIC', networkPassphrase: 'Public Global Stellar Network ; September 2015' } },
        }
        const response = replies[request.type as string]
        if (response) window.postMessage({ ...response, source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: request.messageId }, location.origin)
      })
    }, { sender, scenario })
    await page.goto('/campaigns/new')
    await page.getByTestId('sender-connect-wallet').click()
    await expect(page.getByTestId('sender-wallet-error')).toHaveText(
      scenario === 'wrong-network' ? 'Switch Varial Wallet to Testnet, then try again.' : 'User declined connection',
    )
    await expect(page.getByLabel('Funding account', { exact: true })).toHaveValue('')
    await expect(page.getByTestId('sender-connect-wallet')).toBeEnabled()
  })
}

test('shows unavailable Mainnet and retains manual spendable-balance prize entry', async ({ page }) => {
  await page.route('**/api/stellar/account?*', (route) => route.fulfill({ json: { network: 'testnet', exists: true, balances: [
    { assetCode: 'USDC', assetIssuer: issuer, balance: '100', availableBalance: '65' },
    { assetCode: 'XLM', assetIssuer: null, balance: '0', availableBalance: '0' },
  ] } }))
  await page.goto('/campaigns/new')
  await expect(page.getByRole('button', { name: 'Testnet · test funds', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Mainnet · unavailable', exact: true })).toBeDisabled()
  await page.getByLabel('Campaign name').fill('Wallet-sized prizes')
  await page.getByLabel('Funding account', { exact: true }).fill(sender)
  await expect(page.getByLabel('Asset', { exact: true }).locator('option', { hasText: 'USDC — 65 available' })).toHaveCount(1)
  await page.getByLabel('Amount per link', { exact: true }).fill('5')
  await expect(page.getByTestId('next-step')).toBeEnabled()
  await page.getByTestId('next-step').click()
  await page.getByLabel('Number of links', { exact: true }).fill('13')
  await expect(page.getByTestId('next-step')).toBeEnabled()
  await page.getByLabel('Number of links', { exact: true }).fill('14')
  await expect(page.getByText('This account does not hold enough of that asset.', { exact: true })).toBeVisible()
  await expect(page.getByTestId('next-step')).toBeDisabled()
})

test('does not query an invalid funding address, and retries a provider failure without calling it an absent account', async ({ page }) => {
  let reads = 0
  await page.route('**/api/stellar/account?*', (route) => {
    reads++
    return reads === 1 ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: { network: 'testnet', exists: true, balances: [
      { assetCode: 'USDC', assetIssuer: issuer, balance: '20', availableBalance: '15' },
      { assetCode: 'XLM', assetIssuer: null, balance: '0', availableBalance: '0' },
    ] } })
  })
  await page.goto('/campaigns/new')
  await page.getByLabel('Funding account', { exact: true }).fill('G'.repeat(56))
  await page.waitForTimeout(150)
  expect(reads).toBe(0)
  await page.getByLabel('Funding account', { exact: true }).fill(sender)
  await expect(page.getByRole('button', { name: 'Retry balance check' })).toBeVisible()
  await expect(page.getByText('This account does not exist on the selected network yet.', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Retry balance check' }).click()
  await expect(page.getByLabel('Asset', { exact: true }).locator('option', { hasText: 'USDC — 15 available' })).toHaveCount(1)
  expect(reads).toBe(2)
})

test('funding setup follows a switched wallet account and blocks a wrong network (#151)', async ({ page }) => {
  const second = 'GDQNY3PBOJOKYZSRMK2S7LHHGWZIUISD4QORETLMXEWXBI7KFZZMKTL3'
  await page.route('**/api/stellar/account?*', route => route.fulfill({ json: { network: 'testnet', exists: true, balances: [
    { assetCode: 'USDC', assetIssuer: issuer, balance: '100', availableBalance: '100' },
    { assetCode: 'XLM', assetIssuer: null, balance: '0', availableBalance: '0' },
  ] } }))
  // Extension message boundary only: no real wallet, no signature.
  await page.addInitScript(({ sender }) => {
    const fixture = window as unknown as { walletAddress: string; walletPassphrase: string }
    fixture.walletAddress = sender
    fixture.walletPassphrase = 'Test SDF Network ; September 2015'
    window.addEventListener('message', (event) => {
      const request = event.data
      if (event.source !== window || request?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return
      const network = fixture.walletPassphrase.startsWith('Test') ? 'TESTNET' : 'PUBLIC'
      const replies: Record<string, Record<string, unknown>> = {
        REQUEST_CONNECTION_STATUS: { isConnected: true },
        REQUEST_ACCESS: { publicKey: fixture.walletAddress },
        REQUEST_PUBLIC_KEY: { publicKey: fixture.walletAddress },
        REQUEST_NETWORK: { network, networkPassphrase: fixture.walletPassphrase },
        REQUEST_NETWORK_DETAILS: { networkDetails: { network, networkPassphrase: fixture.walletPassphrase } },
      }
      const response = replies[request.type as string]
      if (response) window.postMessage({ ...response, source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: request.messageId }, location.origin)
    })
  }, { sender })
  await page.goto('/campaigns/new')
  await page.getByLabel('Campaign name').fill('Wallet follow')
  await page.getByLabel('Amount per link', { exact: true }).fill('1')
  await page.getByTestId('sender-connect-wallet').click()
  const funding = page.getByLabel('Funding account', { exact: true })
  await expect(funding).toHaveValue(sender)
  await expect(page.getByTestId('next-step')).toBeEnabled()

  await page.evaluate((address) => { (window as unknown as { walletAddress: string }).walletAddress = address }, second)
  await expect(funding).toHaveValue(second)
  await expect(page.getByTestId('sender-wallet-notice')).toHaveCount(0)

  await page.evaluate(() => { (window as unknown as { walletPassphrase: string }).walletPassphrase = 'Public Global Stellar Network ; September 2015' })
  await expect(page.getByTestId('sender-wallet-notice')).toHaveText('Switch Varial Wallet to Testnet. Kleym will not prepare a transaction on another network.')
  await expect(page.getByTestId('next-step')).toBeDisabled()
  await page.evaluate(() => { (window as unknown as { walletPassphrase: string }).walletPassphrase = 'Test SDF Network ; September 2015' })
  await expect(page.getByTestId('sender-wallet-notice')).toHaveCount(0)
  await expect(page.getByTestId('next-step')).toBeEnabled()
})
