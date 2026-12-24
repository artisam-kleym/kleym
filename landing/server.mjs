import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// No application modules, database access, authentication, wallet SDK or request logging.
const root = resolve(dirname(fileURLToPath(import.meta.url)), 'dist')
const manifest = JSON.parse(readFileSync(root + '/manifest.json', 'utf8'))
if (manifest.version !== 1) throw new Error('Unsupported static manifest')
const assets = new Map(
  Object.entries(manifest.files).map(([path, entry]) => {
    if (
      !path.startsWith('/') ||
      !/^[a-zA-Z0-9./-]+$/.test(entry.file) ||
      entry.file.includes('..')
    )
      throw new Error('Invalid static asset manifest')
    return [path, { ...entry, body: readFileSync(root + '/' + entry.file) }]
  }),
)
const port = Number(process.env.PORT ?? 8080)
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('PORT must be a valid TCP port')

// Analytics (docs/analytics.md). Without a key the page has no analytics script and may connect to nothing.
const analyticsKey = process.env.POSTHOG_KEY ?? ''
const analyticsHost = process.env.POSTHOG_HOST || 'https://us.i.posthog.com'
const counting = analyticsKey !== '' && /^(https:\/\/(us|eu)\.i\.posthog\.com|http:\/\/127\.0\.0\.1:\d+)$/.test(analyticsHost)
if (analyticsKey && !counting) console.warn('analytics is off: POSTHOG_HOST must be a PostHog Cloud address')
if (counting) {
  const script = [...assets.keys()].find((path) => path.startsWith('/assets/page.'))
  const page = assets.get('/index.html')
  page.body = Buffer.from(page.body.toString('utf8').replace('</head>', `<script type="module" src="${script}"></script></head>`))
  page.etag = `"${createHash('sha256').update(page.body).digest('hex')}"`
}
let windowStart = 0
let sentInWindow = 0
/** Two events, one random ID, nothing else. At most 300 a minute, so nobody can use up the PostHog quota. */
async function count(request) {
  if (request.headers['sec-fetch-site'] !== 'same-origin') return
  let body = ''
  for await (const chunk of request) if ((body += chunk).length > 200) return
  const { event, id } = JSON.parse(body)
  if (!['$pageview', 'app_link_clicked'].includes(event) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return
  if (Date.now() - windowStart > 60_000) [windowStart, sentInWindow] = [Date.now(), 0]
  if (++sentInWindow > 300) return
  await fetch(analyticsHost + '/i/v0/e/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      api_key: analyticsKey,
      event,
      distinct_id: id,
      timestamp: new Date().toISOString(),
      properties: { $pathname: '/', $current_url: manifest.site + '/', $process_person_profile: false, $geoip_disable: true },
    }),
    signal: AbortSignal.timeout(3000),
  })
}
const csp =
  `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src ${counting ? "'self'" : "'none'"}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`

createServer((request, response) => {
  response.setHeader('Content-Security-Policy', csp)
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader(
    'Strict-Transport-Security',
    'max-age=63072000; includeSubDomains; preload',
  )
  response.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  )
  if (counting && request.method === 'POST' && request.url === '/ingest') {
    count(request).catch(() => undefined)
    response.writeHead(204)
    response.end()
    return
  }
  if (!['GET', 'HEAD'].includes(request.method ?? '')) {
    response.writeHead(405, {
      Allow: 'GET, HEAD',
      'Content-Type': 'text/plain; charset=utf-8',
    })
    response.end('Method not allowed')
    return
  }
  let path
  try {
    path = new URL(request.url ?? '/', 'http://localhost').pathname
  } catch {
    response.writeHead(400)
    response.end()
    return
  }
  if (path === '/health') {
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    })
    response.end(
      request.method === 'HEAD'
        ? undefined
        : '{"ok":true,"service":"kleym-landing"}',
    )
    return
  }
  // Manifest lookup, never a filesystem path constructed from a visitor's input.
  const asset = assets.get(path === '/' ? '/index.html' : path)
  if (!asset) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end(request.method === 'HEAD' ? undefined : 'Page not found')
    return
  }
  response.setHeader('Content-Type', asset.contentType)
  response.setHeader(
    'Cache-Control',
    path.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=0, must-revalidate',
  )
  response.setHeader('ETag', asset.etag)
  if (request.headers['if-none-match'] === asset.etag) {
    response.writeHead(304)
    response.end()
    return
  }
  response.setHeader('Content-Length', asset.body.length)
  response.writeHead(200)
  response.end(request.method === 'HEAD' ? undefined : asset.body)
}).listen(port, '0.0.0.0', () =>
  console.log(JSON.stringify({ service: 'kleym-landing', listening: port })),
)
