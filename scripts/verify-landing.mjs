import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'

const reservation = createServer()
await new Promise(resolveReady => reservation.listen(0, '127.0.0.1', resolveReady))
const port = reservation.address().port
await new Promise(resolveClosed => reservation.close(resolveClosed))
const child = spawn(process.execPath, [resolve('landing/server.mjs')], {
  env: { PORT: String(port), PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
  windowsHide: true, stdio: 'ignore',
})
const base = `http://127.0.0.1:${port}`, checks = []

async function verifyCounting() {
  const received = []
  const sink = createHttpServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    received.push({ url: request.url, ...JSON.parse(body) })
    response.end('{}')
  })
  await new Promise(done => sink.listen(0, '127.0.0.1', done))
  const free = createServer()
  await new Promise(done => free.listen(0, '127.0.0.1', done))
  const countingPort = free.address().port
  await new Promise(done => free.close(done))
  const server = spawn(process.execPath, [resolve('landing/server.mjs')], {
    env: { PORT: String(countingPort), PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, POSTHOG_KEY: 'phc_test', POSTHOG_HOST: `http://127.0.0.1:${sink.address().port}` },
    windowsHide: true, stdio: 'ignore',
  })
  const site = `http://127.0.0.1:${countingPort}`
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await fetch(site + '/health').then(r => r.ok, () => false)) break
      await setTimeout(100)
    }
    const page = await fetch(site)
    assert.match(page.headers.get('content-security-policy'), /connect-src 'self';/)
    const script = (await page.text()).match(/src="(\/assets\/page\.[^"]+)"/)?.[1]
    assert.equal((await fetch(site + script)).status, 200)
    const id = crypto.randomUUID()
    const post = (body, from = 'same-origin') => fetch(site + '/ingest', { method: 'POST', headers: { 'sec-fetch-site': from }, body: typeof body === 'string' ? body : JSON.stringify(body) })
    for (const refused of ['not json', { event: 'other', id }, { event: '$pageview', id: 'someone@example.com' }, { event: '$pageview', id, pad: 'x'.repeat(300) }]) assert.equal((await post(refused)).status, 204)
    await post({ event: '$pageview', id }, 'cross-site')
    await post({ event: '$pageview', id, email: 'someone@example.com' })
    await post({ event: 'app_link_clicked', id })
    for (let attempt = 0; attempt < 30 && received.length < 2; attempt++) await setTimeout(100)
    assert.deepEqual(received.map(e => e.event).sort(), ['$pageview', 'app_link_clicked'])
    for (const event of received) {
      assert.equal(event.url, '/i/v0/e/'); assert.equal(event.distinct_id, id)
      assert.deepEqual(Object.keys(event.properties).sort(), ['$current_url', '$geoip_disable', '$pathname', '$process_person_profile'])
    }
    assert.doesNotMatch(JSON.stringify(received), /example\.com"|email/)
  } finally {
    const exited = new Promise(done => server.once('exit', done))
    server.kill(); await exited; sink.close()
  }
}
try {
  let ready = false
  for (let attempt = 0; attempt < 60; attempt++) {
    try { ready = (await fetch(base + '/health')).ok } catch {}
    if (ready) break
    await setTimeout(100)
  }
  assert(ready, 'Static server failed to start without app environment')
  const response = await fetch(base)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.match(response.headers.get('content-security-policy'), /connect-src 'none'/)
  assert.doesNotMatch(response.headers.get('content-security-policy'), /unsafe-inline|unsafe-eval/)
  const html = await response.text()
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1)
  assert.match(html, /Open App/)
  assert.doesNotMatch(html, /_next\/|self\.__next_f|<input|<form|data-kleym-wallet/)
  checks.push('Public HTML works without app credentials, cookies, Next runtime or wallet forms')
  const head = await fetch(base, { method: 'HEAD' }); assert.equal(head.status, 200); assert.equal(await head.text(), '')
  const cached = await fetch(base, { headers: { 'If-None-Match': response.headers.get('etag') } }); assert.equal(cached.status, 304)
  checks.push('HEAD and conditional HTML caching work')
  const manifest = JSON.parse(readFileSync('landing/dist/manifest.json', 'utf8'))
  for (const path of Object.keys(manifest.files)) {
    const asset = await fetch(base + path); assert.equal(asset.status, 200)
    assert.equal(asset.headers.get('content-type'), manifest.files[path].contentType)
    if (path.startsWith('/assets/')) assert.match(asset.headers.get('cache-control'), /immutable/)
  }
  checks.push('All allowlisted files have exact content types; hashed assets cache immutably')
  for (const path of ['/api/auth/login', '/login', '/claim', '/.env', '/manifest.json', '/%2e%2e/package.json']) {
    assert.equal((await fetch(base + path)).status, 404, path)
  }
  checks.push('App/API/claim/private-file/traversal paths are absent from the website')
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const refusal = await fetch(base, { method }); assert.equal(refusal.status, 405); assert.equal(refusal.headers.get('allow'), 'GET, HEAD')
  }
  checks.push('Static service refuses mutations')
  assert.doesNotMatch(html, /\/assets\/page\./)
  assert.equal((await fetch(base + '/ingest', { method: 'POST' })).status, 405)
  checks.push('Without an analytics key there is no analytics script or endpoint')
  await verifyCounting()
  checks.push('With a key, only two known events reach PostHog, with a random ID and nothing else the page sent')
  console.log(JSON.stringify({ result: 'PASS', checks, applicationEnvironmentProvided: false }))
} finally { child.kill(); await new Promise(resolveExit => child.once('exit', resolveExit)) }
