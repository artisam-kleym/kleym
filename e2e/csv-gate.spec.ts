import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test, expect, type BrowserContext, type Download, type Page, type Request } from '@playwright/test'
import { Keypair } from '@stellar/stellar-sdk'
import { splitCsvLine } from '../src/lib/campaign/csv'
import { BALANCES, USDC, fakeWallet, fillWhat, fitsScreen, markPaid, next, shoot, storedCampaign, stubCampaignApi, stubLookups, typeWallet, useWords } from './send-prizes'

/**
 * Send prizes, in a real browser. SPEC.md §5.3, §10.11.
 *
 * The rule under test: the links file is saved before any wallet approval is
 * asked for, and no seed or backup word ever leaves the page. "The button is
 * disabled" is a claim about a rendered page, so it is checked in one.
 */

const SENDER = Keypair.random().publicKey()

// These tests generate private material. Automatic artifacts must stay off;
// Playwright requires these worker-level settings at file scope.
test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test.describe('mobile sender navigation', () => {
  for (const width of [320, 393]) {
    test(`keeps every destination within the ${width}px screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 })
      await page.goto('/campaigns/new')
      await expect(page.getByLabel('How much does each person get?')).toBeVisible()
      const menuToggle = page.getByRole('button', { name: 'Menu', exact: true })
      await expect(menuToggle).toHaveAttribute('aria-expanded', 'false')
      const header = page.locator('header:visible')
      expect((await header.boundingBox())!.y).toBe(0)
      await menuToggle.click()
      const nav = page.locator('nav[aria-label="Main"]:visible')
      const links = nav.getByRole('link')
      // Home, Send prizes, Settings, and Admin for the seeded administrator.
      await expect(links).toHaveCount(4)
      for (const link of await links.all()) {
        await expect(link).toBeVisible()
        const box = await link.boundingBox()
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
        expect(box!.y + box!.height).toBeLessThanOrEqual(740)
        expect(box!.height).toBeGreaterThanOrEqual(44)
      }
      await page.keyboard.press('Escape')
      await expect(menuToggle).toHaveAttribute('aria-expanded', 'false')
      // The top menu must not cover the last action when the page is scrolled.
      const next = page.getByTestId('next-step')
      await next.scrollIntoViewIfNeeded()
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      const action = await next.boundingBox()
      const menu = await header.boundingBox()
      expect(action!.y).toBeGreaterThanOrEqual(menu!.y + menu!.height)
      expect(action!.y + action!.height).toBeLessThanOrEqual(740)
    })
  }
})

/** Everything the page sent anywhere. */
function recordTraffic(page: Page): Request[] {
  const requests: Request[] = []
  page.on('request', (request) => requests.push(request))
  return requests
}

async function reachCheck(page: Page, options: Parameters<typeof fillWhat>[1] & { policy?: 'open' | 'code' } = {}) {
  await stubLookups(page)
  await fillWhat(page, options)
  await next(page)
  if (options.policy) await page.locator(`input[name="claimPolicy"][value="${options.policy}"]`).check({ force: true })
  await next(page)
  await expect(page.getByRole('heading', { name: 'Check and pay' })).toBeVisible()
}

/** Reads the workbook the way Excel would: the XML inside the zip. */
async function readWorkbook(download: Download): Promise<string[][]> {
  const sheet = execFileSync('unzip', ['-p', (await download.path())!, 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' })
  return [...sheet.matchAll(/<row>(.*?)<\/row>/g)].map(([, row]) => [...row!.matchAll(/<(?:t[^>]*|v)>(.*?)<\/(?:t|v)>/g)].map(([, cell]) => cell!))
}

test.describe('the file is saved before anyone is asked to pay', () => {
  for (const width of [375, 768, 1280]) {
    test(`from amount to links at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const traffic = recordTraffic(page)
      await fakeWallet(page, SENDER)
      const calls = await stubCampaignApi(page)
      await stubLookups(page)
      await fillWhat(page, { people: ['Ana', 'Ben', 'Carla', 'Dan'], name: 'Holiday raffle' })
      await expect(page.getByTestId('running-total')).toHaveText('Total: 40 USDC for 4 people')
      expect(await fitsScreen(page)).toBe(true)
      await shoot(page, `step1-${width}`)
      await next(page)
      await expect(page.locator('input[name="claimPolicy"][value="open"]')).toBeChecked()
      expect(await fitsScreen(page)).toBe(true)
      await shoot(page, `step2-${width}`)
      await next(page)

      const create = page.getByTestId('create-links')
      await expect(create).toBeDisabled()
      await shoot(page, `step3-start-${width}`)
      await page.getByTestId('sender-connect-wallet').click()
      await expect(page.getByText('Enough USDC')).toBeVisible()
      await expect(create).toBeDisabled()
      const words = await useWords(page)
      expect(words).toHaveLength(12)
      await expect(create).toBeEnabled()
      expect(await fitsScreen(page)).toBe(true)
      await shoot(page, `step3-ready-${width}`)

      let callsAtDownload = -1
      page.once('download', () => { callsAtDownload = calls.length })
      const download = page.waitForEvent('download')
      await create.click()
      const file = await download
      expect(file.suggestedFilename()).toBe('kleym-holiday-raffle-links.xlsx')
      expect(callsAtDownload, 'nothing was created or paid before the file').toBe(0)
      const rows = await readWorkbook(file)
      expect(rows[0]).toEqual(['Name', 'Prize (USDC)', 'Claim link'])
      expect(rows.slice(1).map((row) => row.slice(0, 2))).toEqual([['Ana', '10'], ['Ben', '10'], ['Carla', '10'], ['Dan', '10']])
      const seeds = rows.slice(1).map((row) => row[2]!.split('#s=')[1]!)
      expect(seeds.every((seed) => /^S[A-Z2-7]{55}$/.test(seed))).toBe(true)

      await expect(page.getByRole('heading', { name: 'Your prize links are ready' })).toBeVisible()
      expect(calls).toEqual(['create', 'links', 'export', 'prepare', 'submit', 'status'])
      await expect(page.getByTestId('link-list').getByRole('listitem')).toHaveCount(4)
      expect(await fitsScreen(page)).toBe(true)
      await shoot(page, `step4-${width}`)
      const csv = page.waitForEvent('download')
      await page.getByTestId('download-csv').click()
      const csvFile = await csv
      expect(csvFile.suggestedFilename()).toBe('kleym-holiday-raffle-secrets.csv')
      const csvRows = readFileSync((await csvFile.path())!, 'utf8').trim().split('\n').map(splitCsvLine)
      expect(csvRows.slice(1).map((row) => row[2])).toEqual(seeds)

      // AGENT.md §1: no seed and no run of backup words in any request, in storage, the URL or the document.
      const kept = await page.evaluate(() => [JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.cookie, location.href, document.documentElement.outerHTML])
      const sent = traffic.map((request) => `${request.url()} ${request.postData() ?? ''}`)
      for (const text of [...sent, ...kept]) {
        for (const seed of seeds) expect(text.includes(seed), 'seed left the tab').toBe(false)
        for (let i = 0; i < 9; i += 1) expect(new RegExp(words.slice(i, i + 4).join('[^a-z]+'), 'i').test(text), 'backup words left the tab').toBe(false)
      }
    })
  }

  test('a file that cannot be saved stops everything', async ({ page }) => {
    await fakeWallet(page, SENDER)
    const calls = await stubCampaignApi(page)
    await reachCheck(page)
    await page.getByTestId('sender-connect-wallet').click()
    await useWords(page)
    await page.evaluate(() => { URL.createObjectURL = () => { throw new Error('The disk is full.') } })
    await page.getByTestId('create-links').click()
    await expect(page.getByTestId('sender-wallet-error')).toHaveText('The disk is full.')
    expect(calls).toEqual([])
  })

  test('a wrong account keeps the file and allows a second try; Back starts a new campaign', async ({ page }) => {
    await fakeWallet(page, SENDER)
    const calls = await stubCampaignApi(page)
    await reachCheck(page)
    await page.getByTestId('sender-connect-wallet').click()
    await useWords(page)
    await expect(page.getByTestId('create-links')).toBeEnabled()
    // The campaign is created, then the server refuses to prepare the payment.
    await page.route('**/api/campaigns/*/batches/prepare', (route) => route.fulfill({ status: 409, json: { detail: 'Held for review.' } }))
    const seedsOf = async (download: Promise<Download>) => (await readWorkbook(await download)).slice(1).map((row) => row[2])
    const first = page.waitForEvent('download')
    await page.getByTestId('create-links').click()
    const firstLinks = await seedsOf(first)
    await expect(page.getByTestId('sender-wallet-error')).toHaveText('Held for review.')
    await expect(page.getByTestId('sender-connect-wallet')).toHaveCount(0)
    let again = false
    page.on('download', () => { again = true })
    await page.getByTestId('create-links').click()
    await expect.poll(() => calls.filter((call) => call === 'export').length).toBe(2)
    expect(again, 'the same file is not saved twice').toBe(false)
    expect(calls.filter((call) => call === 'create')).toHaveLength(1)

    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await next(page)
    const second = page.waitForEvent('download')
    await page.getByTestId('create-links').click()
    const secondLinks = await seedsOf(second)
    await expect.poll(() => calls.filter((call) => call === 'create').length).toBe(2)
    expect(secondLinks.some((link) => firstLinks.includes(link))).toBe(false)
  })

  test('a declined payment does not call the links ready', async ({ page }) => {
    await fakeWallet(page, SENDER, undefined, 'sign')
    await stubCampaignApi(page)
    await reachCheck(page)
    await page.getByTestId('sender-connect-wallet').click()
    await useWords(page)
    await page.getByTestId('create-links').click()
    await expect(page.getByRole('heading', { name: 'Not finished yet' })).toBeVisible()
    await expect(page.getByTestId('link-list')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Copy all links' })).toHaveCount(0)
    await expect(page.getByTestId('download-xlsx')).toBeVisible()
  })

  test('secret codes are in the file, one per link, and never in the link', async ({ page }) => {
    await fakeWallet(page, SENDER)
    await stubCampaignApi(page)
    await reachCheck(page, { policy: 'code' })
    await page.getByTestId('sender-connect-wallet').click()
    await useWords(page)
    const download = page.waitForEvent('download')
    await page.getByTestId('create-links').click()
    const rows = await readWorkbook(await download)
    expect(rows[0]).toContain('Secret code')
    const codes = rows.slice(1).map((row) => row[3]!)
    expect(codes.every((code) => /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{13}$/.test(code))).toBe(true)
    expect(new Set(codes).size).toBe(3)
    expect(rows.slice(1).every((row) => !row[2]!.includes(row[3]!))).toBe(true)
    await expect(page.getByRole('button', { name: 'Copy code for Ana' })).toBeVisible()
  })
})

test.describe('without a backup key', () => {
  for (const width of [375, 1280]) {
    test(`it can be skipped, and payment waits until the file is confirmed, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await fakeWallet(page, SENDER)
      const calls = await stubCampaignApi(page)
      const bodies: string[] = []
      page.on('request', (request) => { if (new URL(request.url()).pathname === '/api/campaigns' && request.method() === 'POST') bodies.push(request.postData() ?? '') })
      await reachCheck(page, { people: ['Ana', 'Ben'], name: 'No key', policy: 'code' })
      await page.getByTestId('sender-connect-wallet').click()
      await expect(page.getByText('Enough USDC')).toBeVisible()
      await shoot(page, `backup-optional-${width}`)
      await page.getByTestId('backup-skip').click()
      await expect(page.getByTestId('backup-skipped')).toContainText('Kleym cannot bring your links back')
      expect(await fitsScreen(page)).toBe(true)
      await shoot(page, `backup-skipped-${width}`)

      const first = page.waitForEvent('download')
      await page.getByTestId('create-links').click()
      const rows = await readWorkbook(await first)
      await expect(page.getByTestId('file-question')).toContainText('kleym-no-key-links.xlsx')
      expect(calls, 'nothing is created or paid before the answer').toEqual([])
      expect(await fitsScreen(page)).toBe(true)
      await shoot(page, `backup-file-question-${width}`)
      const again = page.waitForEvent('download')
      await page.getByTestId('file-again').click()
      expect(await readWorkbook(await again)).toEqual(rows)
      expect(calls).toEqual([])

      await page.getByTestId('file-found').click()
      await expect(page.getByRole('heading', { name: 'Your prize links are ready' })).toBeVisible()
      await expect(page.getByText('It is the only copy of your links', { exact: false })).toBeVisible()
      expect(calls).toEqual(['create', 'links', 'export', 'prepare', 'submit', 'status'])
      // The server must not believe that a key exists.
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).not.toMatch(/derivationIndex|keyFingerprint/)
      expect(rows[0]).toContain('Secret code')
    })
  }

  test('the choice can be changed, and a declined payment does not ask about the file twice', async ({ page }) => {
    await fakeWallet(page, SENDER)
    const calls = await stubCampaignApi(page)
    await reachCheck(page)
    await page.getByTestId('sender-connect-wallet').click()
    await page.getByTestId('backup-skip').click()
    await expect(page.getByTestId('create-links')).toBeEnabled()
    await page.getByRole('button', { name: 'Set up a backup key' }).click()
    await expect(page.getByTestId('create-links')).toBeDisabled()
    await page.getByTestId('backup-skip').click()
    await page.route('**/api/campaigns/*/batches/prepare', (route) => route.fulfill({ status: 409, json: { detail: 'Held for review.' } }))
    await page.getByTestId('create-links').click()
    await page.getByTestId('file-found').click()
    await expect(page.getByTestId('sender-wallet-error')).toHaveText('Held for review.')
    await page.getByTestId('create-links').click()
    await expect.poll(() => calls.filter((call) => call === 'export').length).toBe(2)
    await expect(page.getByTestId('file-question')).toHaveCount(0)

    // Back throws those links away, so the new file is asked about again.
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await next(page)
    await page.getByTestId('create-links').click()
    await expect(page.getByTestId('file-question')).toBeVisible()
  })

  test('the campaign page says the file is the only copy', async ({ page }) => {
    const id = await storedCampaign(SENDER, 'No key', ['ACTIVE'], { status: 'PARTIAL' })
    await page.goto(`/campaigns/${id}`)
    await expect(page.getByTestId('file-only')).toBeVisible()
    await expect(page.getByTestId('regenerate-open')).toHaveCount(0)
  })
})

test.describe('backup key', () => {
  /** WebAuthn needs a host name, so these run on localhost with the same session. */
  async function onLocalhost(page: Page, context: BrowserContext, hasPrf = true) {
    const cookies = await context.cookies()
    await context.addCookies(cookies.map(({ name, value, httpOnly, sameSite }) => ({ name, value, httpOnly, sameSite, secure: true, url: 'https://localhost' })))
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf } })
  }
  test.use({ baseURL: 'http://localhost:3210' })

  /** Counts the prompts; `late` makes the device give the secret only in a second one, as older ones do. */
  async function watchPrompts(page: Page, late = false) {
    await page.addInitScript((late) => {
      const store = CredentialsContainer.prototype
      const counts = { create: 0, get: 0 }
      Object.assign(window, { prompts: counts })
      const create = store.create, get = store.get
      store.create = async function (options) {
        counts.create += 1
        const made = await create.call(this, options) as PublicKeyCredential
        if (late) made.getClientExtensionResults = () => ({ prf: { enabled: true } })
        return made
      }
      store.get = function (options) { counts.get += 1; return get.call(this, options) }
    }, late)
    return () => page.evaluate(() => (window as unknown as { prompts: { create: number; get: number } }).prompts)
  }

  test('a second passkey prompt never opens by itself', async ({ page, context }) => {
    await onLocalhost(page, context)
    const prompts = await watchPrompts(page, true)
    await reachCheck(page)
    await typeWallet(page, SENDER)
    await page.getByTestId('backup-create').click()
    await expect(page.getByText('This device asks once more to finish.', { exact: false })).toBeVisible()
    expect(await prompts()).toEqual({ create: 1, get: 0 })
    await expect(page.getByTestId('backup-skip')).toBeVisible()
    await shoot(page, 'backup-confirm')
    await page.getByTestId('backup-confirm').click()
    await expect(page.getByText('Backup key ready')).toBeVisible()
    expect(await prompts()).toEqual({ create: 1, get: 1 })
  })

  test('one passkey makes the same key for the next campaign', async ({ page, context }) => {
    await onLocalhost(page, context)
    const prompts = await watchPrompts(page)
    const traffic = recordTraffic(page)
    await reachCheck(page)
    await typeWallet(page, SENDER)
    await expect(page.getByTestId('create-links')).toBeDisabled()
    await page.getByTestId('backup-create').click()
    await expect(page.getByText('Backup key ready')).toBeVisible()
    expect(await prompts(), 'one prompt').toEqual({ create: 1, get: 0 })
    await expect(page.getByTestId('create-links')).toBeEnabled()
    await page.getByText('Show a paper copy').click()
    const words = await page.getByTestId('paper-words').locator('li').allInnerTexts()
    expect(words).toHaveLength(12)

    // The unfinished form comes back on this step; the backup key does not.
    await page.goto('/campaigns/new')
    await expect(page.getByRole('heading', { name: 'Check and pay' })).toBeVisible()
    await expect(page.getByText('Backup key ready')).toHaveCount(0)
    await page.getByTestId('backup-unlock').click()
    await page.getByText('Show a paper copy').click()
    expect(await page.getByTestId('paper-words').locator('li').allInnerTexts()).toEqual(words)

    // Even with nothing remembered in this browser, the passkey is enough.
    await page.evaluate(() => localStorage.clear())
    await reachCheck(page)
    await page.getByTestId('backup-existing').click()
    await page.getByText('Show a paper copy').click()
    expect(await page.getByTestId('paper-words').locator('li').allInnerTexts()).toEqual(words)

    const plain = words.map((word) => word.replace(/^\d+\.\s*/, ''))
    const stored = await page.evaluate(() => JSON.stringify(localStorage))
    for (const text of [stored, ...traffic.map((r) => r.url() + (r.postData() ?? ''))]) {
      expect(new RegExp(plain.slice(0, 4).join('[^a-z]+')).test(text)).toBe(false)
    }
  })

  test('brings a campaign’s links back from the campaign page', async ({ page, context }) => {
    await onLocalhost(page, context)
    await fakeWallet(page, SENDER)
    // The real API and database create the campaign; only the payment is refused.
    await page.route('**/api/campaigns/*/batches/prepare', (route) => route.fulfill({ status: 409, json: { detail: 'Held for review.' } }))
    await reachCheck(page, { amount: '2.5', name: 'Lost file' })
    await page.getByTestId('sender-connect-wallet').click()
    await page.getByTestId('backup-create').click()
    const created = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/campaigns' && response.request().method() === 'POST')
    const original = page.waitForEvent('download')
    await page.getByTestId('create-links').click()
    const rows = await readWorkbook(await original)
    await expect(page.getByTestId('sender-wallet-error')).toHaveText('Held for review.')
    const { id } = await (await created).json() as { id: string }

    page.on('dialog', (dialog) => void dialog.accept())
    await page.goto(`/campaigns/${id}`)
    await page.getByTestId('regenerate-open').click()
    const again = page.waitForEvent('download')
    await page.getByTestId('backup-unlock').click()
    expect(await readWorkbook(await again)).toEqual(rows)
    await expect(page.getByTestId('regenerate-done')).toBeVisible()
    await shoot(page, 'campaign-links-file')

    // Nothing to copy while the links hold no money; then one link at a time, and it is that person's.
    await expect(page.getByText('3 of 3 links have no money in them')).toBeVisible()
    await expect(page.getByRole('button', { name: /^Copy link for/ })).toHaveCount(0)
    await markPaid(id)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const traffic = recordTraffic(page)
    await page.reload()
    const copy = page.getByRole('button', { name: 'Copy link for Ana' })
    await copy.click()
    await expect(page.getByRole('heading', { name: 'Unlock your links' })).toBeInViewport()
    await page.getByTestId('backup-unlock').click()
    await expect(page.getByText('Press Copy link next to a person.', { exact: false })).toBeVisible()
    await copy.click()
    await expect(copy).toHaveText('Copied')
    const link = await page.evaluate(() => navigator.clipboard.readText())
    expect(rows.find((row) => row.includes('Ana'))).toContain(link)
    const secret = link.split('#s=')[1]!
    expect(secret).toMatch(/^S[A-Z2-7]{55}$/)
    for (const request of traffic) expect(request.url() + (request.postData() ?? '')).not.toContain(secret)
  })

  test('a device that cannot keep one is told to use words', async ({ page, context }) => {
    await onLocalhost(page, context, false)
    await reachCheck(page)
    await page.getByTestId('backup-create').click()
    await expect(page.getByText('You can use 12 words instead.', { exact: false })).toBeVisible()
    await useWords(page)
    await expect(page.getByText('Backup key ready')).toBeVisible()
  })
})

test.describe('a payment that stopped halfway', () => {
  /** The batch endpoints as the server answers them, with one batch in `first` state. */
  async function stubBatches(page: Page, id: string, first: 'PENDING' | 'FAILED' | 'SUBMITTED') {
    const calls: string[] = []
    let status: string = first
    await page.route('**/api/campaigns/*/batches', async (route) => {
      const now = status
      if (status === 'SUBMITTED') { status = 'CONFIRMED'; await markPaid(id) }
      await route.fulfill({ json: { batches: [{ sequence: 1, status: now, errorCode: null, transactionHash: null }] } })
    })
    await page.route('**/api/campaigns/*/batches/retry', (route) => { calls.push('retry'); status = 'PENDING'; return route.fulfill({ json: { retried: [1] } }) })
    await page.route('**/api/campaigns/*/batches/prepare', (route) => { calls.push('prepare'); return route.fulfill({ json: { sequence: 1, xdr: 'fixture' } }) })
    await page.route('**/api/campaigns/*/batches/submit', (route) => { calls.push('submit'); status = 'SUBMITTED'; return route.fulfill({ json: {} }) })
    return calls
  }

  for (const [first, expected] of [
    ['PENDING', ['prepare', 'submit']],
    ['FAILED', ['retry', 'prepare', 'submit']],
    // Already sent: only wait for it. Asking the wallet again would be a second payment.
    ['SUBMITTED', []],
  ] as const) {
    test(`finishes from the campaign page when the last batch is ${first}`, async ({ page }) => {
      await fakeWallet(page, SENDER)
      const id = await storedCampaign(SENDER, `Stopped ${first}`, ['ACTIVE', first === 'FAILED' ? 'FAILED' : 'PENDING', first === 'FAILED' ? 'FAILED' : 'PENDING'], { status: 'CREATING' })
      const calls = await stubBatches(page, id, first)
      await page.goto(`/campaigns/${id}`)
      await expect(page.getByRole('heading', { name: '2 of 3 links have no money in them' })).toBeVisible()
      await expect(page.getByText('Pay 20 USDC to finish.', { exact: false })).toBeVisible()
      await page.getByTestId('finish-paying').click()
      await expect(page.getByTestId('finish-payment')).toHaveCount(0, { timeout: 20_000 })
      expect(calls).toEqual(expected)
    })
  }

  test('a different or unwilling wallet pays nothing, and can try again', async ({ page }) => {
    await fakeWallet(page, Keypair.random().publicKey())
    const id = await storedCampaign(SENDER, 'Wrong wallet', ['PENDING'], { status: 'CREATING' })
    const calls = await stubBatches(page, id, 'PENDING')
    await page.goto(`/campaigns/${id}`)
    await page.getByTestId('finish-paying').click()
    await expect(page.getByText('That is a different wallet.', { exact: false })).toBeVisible()
    expect(calls).toEqual([])
    await page.evaluate((address) => Object.assign(window, { walletAddress: address, walletDeclines: 'sign' }), SENDER)
    await page.getByTestId('finish-paying').click()
    await expect(page.getByTestId('finish-payment').getByRole('alert')).not.toContainText('different wallet')
    expect(calls).toEqual(['prepare'])
    await expect(page.getByTestId('finish-paying')).toBeEnabled()
  })
})

test.describe('after the deadline', () => {
  test('gets unclaimed money back, after saying what stops working', async ({ page }) => {
    await fakeWallet(page, SENDER)
    const id = await storedCampaign(SENDER, 'Ended raffle', ['CLAIMED', 'EXPIRED', 'EXPIRED'], { status: 'EXPIRED', ended: true })
    const calls: string[] = []
    await page.route('**/api/campaigns/*/reclaim/prepare', (route) => {
      calls.push('prepare')
      return calls.includes('submit')
        ? route.fulfill({ status: 409, json: { type: 'https://kleym.test/conflict/nothing-left', detail: 'Nothing left.' } })
        : route.fulfill({ json: { xdr: 'fixture' } })
    })
    await page.route('**/api/campaigns/*/reclaim/submit', (route) => {
      calls.push('submit')
      return route.fulfill({ json: { transactionHash: 'ab'.repeat(32), amount: '20.0000000', balanceCount: 2 } })
    })

    // It waits under Active, because its sender still has something to do.
    await page.goto('/dashboard')
    const row = page.locator(`a[href="/campaigns/${id}"]`)
    await expect(row).toContainText('Money to take back')
    await row.click()

    await expect(page.getByRole('heading', { name: '20 USDC wasn’t claimed' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Copy link for/ })).toHaveCount(0)
    await page.getByTestId('reclaim-open').click()
    await expect(page.getByText('The 2 unclaimed links stop working')).toBeVisible()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    expect(calls).toEqual([])

    await page.getByTestId('reclaim-open').click()
    await page.getByTestId('reclaim-confirm').click()
    await expect(page.getByRole('heading', { name: '20 USDC came back to your wallet' })).toBeVisible()
    await expect(page.getByTestId('reclaim-panel')).toHaveCount(0)
    expect(calls).toEqual(['prepare', 'submit', 'prepare'])
  })
})

test.describe('what you send', () => {
  test('names refuse an address, and a custom prize stays with its person', async ({ page }) => {
    await stubLookups(page)
    await fillWhat(page, { people: ['Ana', 'Ben'] })
    const names = page.getByLabel(/One name per line/)
    await names.fill(`Ana\n${SENDER}`)
    await expect(page.getByText(/is a Stellar address/)).toBeVisible()
    await expect(page.getByTestId('next-step')).toBeDisabled()
    await names.fill('Ana\nBen\nCarla')
    await expect(page.getByText('3 people', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Give someone a different amount' }).click()
    await page.locator('[name="prize-2"]').fill('0')
    await expect(page.getByRole('alert').filter({ hasText: 'Person 2 has an invalid amount' })).toBeVisible()
    await expect(page.getByTestId('next-step')).toBeDisabled()
    await page.locator('[name="prize-2"]').fill('50')
    await expect(page.getByTestId('running-total')).toHaveText('Total: 70 USDC for 3 people')
    await names.fill('Ben\nCarla')
    await expect(page.getByLabel('Prize for Ben (link 1) in USDC')).toHaveValue('50')
    await expect(page.getByTestId('running-total')).toHaveText('Total: 60 USDC for 2 people')
    await next(page)
    await next(page)
    await expect(page.getByLabel('Prize for Ben (link 1) in USDC')).toHaveValue('50')
    await expect(page.getByLabel('Prize for Ben (link 1) in USDC')).toHaveAttribute('readonly', '')
  })

  test('says what is missing in the wallet, and prices sponsored USDC for a wallet without XLM', async ({ page }) => {
    await reachCheck(page, { amount: '1', people: 3 })
    await stubLookups(page, [{ ...BALANCES[0]!, balance: '0' }, { ...USDC, balance: '2' }])
    await typeWallet(page, SENDER)
    await expect(page.getByText('Not enough USDC')).toBeVisible()
    await expect(page.getByText('You have 2 USDC. This needs 3.')).toBeVisible()
    await stubLookups(page, [{ ...BALANCES[0]!, balance: '0' }, { ...USDC, balance: '3' }])
    await page.getByLabel('Wallet address', { exact: true }).fill(Keypair.random().publicKey())
    await expect(page.getByText('Enough USDC')).toBeVisible()
    await expect(page.getByText('Kleym pays the network costs.', { exact: false })).toBeVisible()
    await page.getByText('Details', { exact: true }).click()
    await expect(page.getByText('Deposit paid by Kleym')).toBeVisible()
    await expect(page.getByTestId('review-link-count')).toHaveText('3')
  })

  test('offers only official USDC, and XLM needs its own balance', async ({ page }) => {
    await stubLookups(page, [BALANCES[0]!, { assetCode: 'USDC', assetIssuer: Keypair.random().publicKey(), balance: '99999' }])
    await fillWhat(page, { people: 2 })
    await next(page)
    await next(page)
    await typeWallet(page, SENDER)
    await expect(page.getByText('Your wallet has no USDC yet')).toBeVisible()
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await page.getByText('More options').click()
    await expect(page.getByLabel('Currency')).toHaveValue(`USDC:${USDC.assetIssuer}`)
    await expect(page.locator('#asset option')).toHaveCount(2)
    await expect(page.getByRole('button', { name: 'Testnet · test funds' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: 'Mainnet · unavailable' })).toBeDisabled()
    await page.getByLabel('Currency').selectOption('XLM:')
    await next(page)
    await next(page)
    await expect(page.getByText('Enough XLM')).toBeVisible()
  })
})

test.describe('who can claim', () => {
  test('deadlines: presets, a typed date, and a refused past date', async ({ page }) => {
    await stubLookups(page)
    await fillWhat(page)
    await next(page)
    await expect(page.getByRole('button', { name: '1 week' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: '1 hour' }).click()
    const deadline = await page.getByTestId('expiry-deadline').innerText()
    await next(page)
    await expect(page.getByText(`Links work until ${deadline}.`, { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(page.getByTestId('expiry-deadline')).toHaveText(deadline)
    await page.getByRole('button', { name: 'Pick a date' }).click()
    await page.getByLabel('Date', { exact: true }).fill('2020-01-01')
    await expect(page.getByText('Choose an expiry in the future.')).toBeVisible()
    await expect(page.getByTestId('next-step')).toBeDisabled()
    await page.getByLabel('Date', { exact: true }).fill('2030-10-07')
    await page.getByLabel('Time', { exact: true }).fill('18:30')
    await next(page)
    await page.getByText('Details', { exact: true }).click()
    await expect(page.getByTestId('review-deadline')).toContainText('2030-10-07')
  })

  test.describe('repeated clock hours', () => {
    test.use({ timezoneId: 'America/New_York' })
    test('keeps the intended instant through a repeated daylight saving hour', async ({ page }) => {
      await page.clock.setFixedTime(new Date('2026-11-01T05:30:00Z'))
      await stubLookups(page)
      await fillWhat(page)
      await next(page)
      await page.getByRole('button', { name: '1 hour' }).click()
      await page.getByRole('button', { name: 'Pick a date' }).click()
      await expect(page.getByLabel('Time', { exact: true })).toHaveValue('01:30')
      await next(page)
      await page.getByText('Details', { exact: true }).click()
      await expect(page.getByTestId('review-deadline')).toContainText('2026-11-01 06:30:00.000Z UTC')
    })
  })

  test('email is unavailable without an email service', async ({ page }) => {
    await stubLookups(page)
    await fillWhat(page)
    await next(page)
    await expect(page.locator('input[name="claimPolicy"][value="email"]')).toBeDisabled()
    await expect(page.locator('input[name="claimPolicy"][value="passkey"]')).toHaveCount(0)
  })

  test('paying in parts counts each part, and a bad split cannot hide', async ({ page }) => {
    await stubLookups(page)
    await fillWhat(page, { people: 1 })
    await next(page)
    await page.getByText('More options').click()
    // Only the box and its name toggle; the explanation is just text.
    await page.getByTestId('vesting-about').click()
    await expect(page.getByTestId('vesting-toggle')).not.toBeChecked()
    await page.getByText('Pay each link in tranches').click()
    await expect(page.getByTestId('vesting-toggle')).toBeChecked()
    // The suggested schedule must be usable as it is, with the default expiry.
    await expect(page.getByTestId('vesting-problem')).toContainText('2 tranches per link')
    await expect(page.getByTestId('next-step')).toBeEnabled()
    await page.getByRole('button', { name: 'Set a time' }).click()
    await expect(page.getByTestId('next-step')).toBeEnabled()
    await page.getByRole('button', { name: 'Add tranche' }).click()
    await page.getByRole('button', { name: 'Add tranche' }).click()
    // Adding or removing a tranche shares the prize out again, always to 100%.
    const shares = async (...expected: string[]) => { for (const [i, share] of expected.entries()) await expect(page.getByLabel(`Tranche ${i + 1} %`)).toHaveValue(share) }
    await shares('25', '25', '25', '25')
    await page.getByRole('button', { name: 'Remove' }).last().click()
    await shares('33.33', '33.33', '33.34')
    await expect(page.getByTestId('vesting-problem')).toContainText('3 tranches per link')
    await page.getByRole('button', { name: 'Add tranche' }).click()
    await shares('25', '25', '25', '25')
    const unlock = (days: number) => {
      const at = new Date(Date.now() + days * 86_400_000)
      return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    }
    for (const [index, days] of [[1, 2], [2, 4], [3, 6]] as const) await page.getByLabel(`Tranche ${index + 1} unlocks`).fill(unlock(days))
    await expect(page.getByTestId('next-step')).toBeEnabled()
    await page.getByLabel('Tranche 4 %').fill('35')
    await expect(page.getByTestId('vesting-problem')).toHaveText('The percentages add up to 110%, not 100%.')
    await expect(page.getByTestId('next-step')).toBeDisabled()
    await page.getByLabel('Tranche 4 %').fill('25')
    await page.setViewportSize({ width: 375, height: 800 })
    expect(await fitsScreen(page)).toBe(true)
    await next(page)
    await page.getByText('Details', { exact: true }).click()
    await expect(page.getByTestId('review-balance-count')).toHaveText('4 (4 parts per link)')
  })

  test('wallet list: pasted in name order, or from the CSV template', async ({ page }) => {
    await stubLookups(page)
    await fillWhat(page, { amount: '5', people: ['Ana', 'Ben'] })
    await next(page)
    await page.locator('input[name="claimPolicy"][value="wallet"]').check({ force: true })
    await expect(page.getByTestId('next-step')).toBeDisabled()
    const wallets = Array.from({ length: 5 }, () => Keypair.random().publicKey())
    const paste = page.getByLabel('Paste their wallet addresses')
    await paste.fill(wallets[0]!)
    await expect(page.getByText('You have 2 people but 1 address.')).toBeVisible()
    await paste.fill(`${wallets[0]}\nnot-an-address`)
    await expect(page.getByText(/Line 2 is not a Stellar wallet address/)).toBeVisible()
    await paste.fill(wallets.slice(0, 2).join('\n'))
    await expect(page.getByTestId('next-step')).toBeEnabled()

    await page.getByText('Use a spreadsheet file instead').click()
    const template = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download CSV template' }).click()
    const header = readFileSync((await (await template).path())!, 'utf8').split(/\r?\n/)[0]!
    expect(header).toBe('label,public_key,secret,claim_url,reference,category,note,amount,claim_code,Wallet Address')
    const upload = (body: string, name = 'workers.csv') => page.getByLabel('Insert recipient CSV').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(body) })
    await upload(`${header}\nWorker,,,,,,,20,,not-an-address`)
    await expect(page.getByRole('alert').filter({ hasText: 'valid Stellar G-address' })).toBeVisible()
    await expect(page.getByTestId('next-step')).toBeDisabled()
    await upload([header, ...wallets.map((wallet, i) => [`Worker ${i + 1}`, '', '', '', '', '', '', ['20', '15', '10', '', ''][i], '', wallet].join(','))].join('\r\n'))
    await expect(paste).toHaveValue(wallets.join('\n'))
    await next(page)
    const items = page.locator('ol li').filter({ hasText: /Link [1-5]/ })
    await expect(items).toHaveCount(5)
    for (let index = 0; index < 5; index += 1) await expect(items.nth(index)).toContainText(wallets[index]!)
    await expect(page.getByLabel('Prize for Worker 1 (link 1) in USDC')).toHaveValue('20')
    await expect(page.getByRole('heading', { name: 'You’ll send 55 USDC to 5 people.' })).toBeVisible()
    // The paying wallet cannot also be a recipient.
    await typeWallet(page, wallets[0]!)
    await expect(page.getByText(/Line 1 is the wallet that pays/)).toBeVisible()
    await expect(page.getByTestId('create-links')).toBeDisabled()
    await page.setViewportSize({ width: 375, height: 800 })
    expect(await fitsScreen(page)).toBe(true)
  })
})
