/**
 * The unfinished Send prizes form, kept in this browser so a refresh or a
 * closed tab does not lose it. What the organizer typed and nothing else:
 * never link keys, claim codes, claim URLs, the backup key or the wallet.
 */
const PREFIX = 'kleym.send-prizes.'
const VERSION = 1
const KEEP_MS = 7 * 86_400_000
/** A Stellar secret key, alone or inside a pasted claim link. */
const SECRET = /S[A-Z2-7]{55}/

/** One form per person, team and network, so nobody is shown somebody else's. */
export const savedFormKey = (network: string, organizationId: string, userId: string) => `${PREFIX}${network}.${organizationId}.${userId}`

export function saveForm(key: string, form: object): void {
  try {
    const value = JSON.stringify({ version: VERSION, at: Date.now(), form })
    // Someone pasted a secret key into a field: keep the last clean copy instead.
    if (SECRET.test(value)) return
    localStorage.setItem(key, value)
  } catch {
    // Storage is full or blocked. The form still works; it just is not kept.
  }
}

export function readForm<T extends object>(key: string, now = Date.now()): T | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!saved) return null
    if (saved.version === VERSION && now - saved.at < KEEP_MS && saved.form) return saved.form as T
    localStorage.removeItem(key)
  } catch {
    // Blocked storage or a damaged entry: start with an empty form.
  }
  return null
}

export function clearForm(key: string): void {
  try { localStorage.removeItem(key) } catch { /* blocked storage kept nothing */ }
}

/** Logging out leaves no names, emails or wallets behind on a shared computer. */
export function clearAllForms(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key)
  } catch { /* blocked storage kept nothing */ }
}
