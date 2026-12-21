/**
 * One backup key per organizer, kept by a passkey. BROWSER ONLY. AGENT.md §1.
 *
 * The recovery phrase (#77) is DERIVED from the passkey's PRF output, so there
 * is nothing to store: the same passkey gives the same phrase on every
 * campaign and on every device the passkey syncs to. The PRF output and the
 * phrase never leave this tab, and no WebAuthn response is sent to Kleym.
 * localStorage holds only the credential's public id, to skip the picker.
 *
 * A passkey belongs to one website address. If Kleym moves to another domain,
 * an organizer needs the twelve words (shown on request) for older campaigns.
 */
import 'client-only'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { entropyToMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'

const text = (value: string) => new TextEncoder().encode(value)
// Changing either constant changes every organizer's backup key. Never do.
const PRF_INPUT = text('kleym/backup-key/v1')
const PHRASE_INFO = text('kleym/recovery-phrase/v1')
const SAVED_ID = 'kleym-backup-key-id'

export class BackupKeyUnsupported extends Error {}

/** Twelve words (128 bits) from the passkey's 32-byte secret. */
export function phraseFromSecret(secret: Uint8Array): string {
  if (secret.length !== 32) throw new BackupKeyUnsupported('This device returned an unexpected passkey result.')
  return entropyToMnemonic(hkdf(sha256, secret, undefined, PHRASE_INFO, 16), wordlist)
}

export async function backupKeySupported(): Promise<boolean> {
  if (typeof PublicKeyCredential === 'undefined' || !navigator.credentials) return false
  const capabilities = await PublicKeyCredential.getClientCapabilities?.().catch(() => undefined)
  return capabilities?.['extension:prf'] !== false
}

export function hasSavedBackupKey(): boolean {
  return savedId() !== null
}

function savedId(): Uint8Array<ArrayBuffer> | null {
  try {
    const value = localStorage.getItem(SAVED_ID)
    return value ? Uint8Array.from(atob(value), (c) => c.charCodeAt(0)) : null
  } catch {
    return null
  }
}

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length))

/** Makes the passkey, then reads the phrase back through it: proof that it can be read again later. */
export async function createBackupKey(): Promise<string> {
  const name = `Kleym backup key (${new Date().toLocaleDateString(undefined, { dateStyle: 'medium' })})`
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: random(32),
      rp: { name: 'Kleym' },
      // A fresh user id: reusing the account's would overwrite its sign-in passkey.
      user: { id: random(16), name, displayName: name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      extensions: { prf: {} },
    },
  })) as PublicKeyCredential | null
  if (!credential?.getClientExtensionResults().prf?.enabled) {
    throw new BackupKeyUnsupported('This device cannot keep a backup key.')
  }
  return unlockBackupKey(new Uint8Array(credential.rawId))
}

/** `any` shows the device's passkey picker instead of the one used here last. */
export async function unlockBackupKey(id: Uint8Array<ArrayBuffer> | 'any' | null = savedId()): Promise<string> {
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      userVerification: 'required',
      allowCredentials: id && id !== 'any' ? [{ type: 'public-key', id }] : [],
      extensions: { prf: { eval: { first: PRF_INPUT } } },
    },
  })) as PublicKeyCredential | null
  const secret = credential?.getClientExtensionResults().prf?.results?.first
  if (!credential || !secret) throw new BackupKeyUnsupported('That passkey is not a Kleym backup key.')
  const phrase = phraseFromSecret(new Uint8Array(secret as ArrayBuffer))
  try {
    localStorage.setItem(SAVED_ID, btoa(String.fromCharCode(...new Uint8Array(credential.rawId))))
  } catch {
    // Private windows may refuse storage; the picker still finds the passkey.
  }
  return phrase
}
