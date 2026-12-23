import { createServer, type Server } from 'node:http'
import { test, expect } from '@playwright/test'
import { ANALYTICS_SINK_PORT } from '../playwright.config'

/** docs/analytics.md, in a browser, with a local stand-in where PostHog would be. */
interface Sent { event: string; distinct_id: string; properties: Record<string, unknown> }
let sent: Sent[] = []
let sink: Server

test.beforeAll(async () => {
  sink = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => { sent.push(JSON.parse(body) as Sent); response.end('{}') })
  })
  await new Promise<void>((done) => sink.listen(ANALYTICS_SINK_PORT, '127.0.0.1', done))
})
test.afterAll(() => new Promise<void>((done) => { sink.close(() => done()); sink.closeAllConnections() }))
test.beforeEach(() => { sent = [] })

test('organizer pages and wizard steps are counted through Kleym only', async ({ page, baseURL }) => {
  const foreign: string[] = []
  page.on('request', (request) => { if (!request.url().startsWith(baseURL!) && /^https?:/.test(request.url())) foreign.push(request.url()) })
  await page.goto('/dashboard')
  await page.goto('/campaigns/new')
  await expect.poll(() => sent.map((e) => e.properties.$pathname ?? e.properties.step)).toEqual(expect.arrayContaining(['/dashboard', '/campaigns/new', 1]))
  expect(new Set(sent.map((e) => e.distinct_id)).size).toBe(1)
  expect(foreign).toEqual([])
  expect(await page.evaluate(() => Object.keys(localStorage).concat(document.cookie).join())).not.toMatch(/posthog|ph_/i)
})

test('claim and sign-in pages send nothing', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  const page = await context.newPage()
  const ingest: string[] = []
  page.on('request', (request) => { if (request.url().includes('/ingest')) ingest.push(request.url()) })
  await page.goto('/claim')
  await page.goto('/login')
  await page.waitForLoadState('networkidle')
  // Nor does the endpoint take a count from someone who is not signed in.
  expect(await page.evaluate(async () => (await fetch('/api/ingest', { method: 'POST', body: '{"event":"$pageview","path":"/dashboard"}' })).status)).toBe(204)
  expect(ingest.length).toBe(1)
  expect(sent).toEqual([])
  await context.close()
})
