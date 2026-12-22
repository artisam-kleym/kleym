/** Organizer pages only, and only to Kleym's own server, which decides what goes on. docs/analytics.md. */
let on = false

export function startAnalytics(): void {
  on = true
}

export function report(body: { event: '$pageview'; path: string } | { event: 'send_prizes_step'; step: number }): void {
  if (!on) return
  void fetch('/api/ingest', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined)
}
