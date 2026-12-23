// Two counts, to this site only. The ID is random and is gone when the page closes: no cookie, no storage.
const id = crypto.randomUUID()
const send = (event) => void fetch('/ingest', { method: 'POST', keepalive: true, body: JSON.stringify({ event, id }) }).catch(() => undefined)
send('$pageview')
document.addEventListener('click', (e) => {
  if (e.target instanceof Element && e.target.closest('[data-home-app-link]')) send('app_link_clicked')
})
