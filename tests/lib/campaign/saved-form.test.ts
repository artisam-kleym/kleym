/** The unfinished Send prizes form kept in the browser. SPEC.md §5.3, AGENT.md §1. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { clearAllForms, clearForm, readForm, saveForm, savedFormKey } from '@/lib/campaign/saved-form'

const key = savedFormKey('testnet', 'org', 'user')
const form = { names: 'Ana\nBen' }

beforeEach(() => {
  // Object.keys(localStorage) lists the entries, as it does in a browser.
  const store = Object.create({
    getItem(this: Record<string, string>, k: string) { return this[k] ?? null },
    setItem(this: Record<string, string>, k: string, v: string) { this[k] = v },
    removeItem(this: Record<string, string>, k: string) { delete this[k] },
  })
  vi.stubGlobal('localStorage', store)
})

describe('saved form', () => {
  it('comes back as typed, for that person, team and network only', () => {
    saveForm(key, form)
    expect(readForm(key)).toEqual(form)
    for (const other of [savedFormKey('testnet', 'org', 'other'), savedFormKey('testnet', 'other', 'user'), savedFormKey('public', 'org', 'user')]) expect(readForm(other)).toBeNull()
  })

  it('never stores a secret key, alone or inside a claim link, and keeps the last clean copy', () => {
    const secret = Keypair.random().secret()
    saveForm(key, form)
    for (const names of [secret, `https://kleym.app/claim#${secret}`]) {
      saveForm(key, { names })
      expect(localStorage.getItem(key)).not.toContain(secret)
    }
    expect(readForm(key)).toEqual(form)
  })

  it('expires after seven days and is removed then', () => {
    saveForm(key, form)
    expect(readForm(key, Date.now() + 6.9 * 86_400_000)).toEqual(form)
    expect(readForm(key, Date.now() + 7.1 * 86_400_000)).toBeNull()
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('logging out clears every saved form and nothing else', () => {
    saveForm(key, form)
    saveForm(savedFormKey('testnet', 'other', 'user'), form)
    localStorage.setItem('kleym.other', 'stays')
    clearAllForms()
    expect(Object.keys(localStorage)).toEqual(['kleym.other'])
  })

  it('a damaged entry or blocked storage starts an empty form', () => {
    localStorage.setItem(key, '{broken')
    expect(readForm(key)).toBeNull()
    vi.stubGlobal('localStorage', undefined)
    expect(readForm(key)).toBeNull()
    expect(() => { saveForm(key, form); clearForm(key); clearAllForms() }).not.toThrow()
  })
})
