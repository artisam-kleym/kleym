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
const CANNOT_KEEP = 'This device cannot keep a backup key.'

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

function remember(id: ArrayBuffer): void {
  try {
    localStorage.setItem(SAVED_ID, btoa(String.fromCharCode(...new Uint8Array(id))))
  } catch {
    // Private windows may refuse storage; the picker still finds the passkey.
  }
}

/**
 * Makes the passkey and asks for its secret in the same prompt. A device that
 * only gives the secret afterwards needs a second prompt: the caller gets
 * `confirm` and must ask the person first, because a prompt that comes back by
 * itself looks like the first one failed.
 */
export async function createBackupKey(): Promise<{ phrase: string } | { confirm: () => Promise<string> }> {
  const name = `Kleym backup key (${new Date().toLocaleDateString(undefined, { dateStyle: 'medium' })})`
  const publicKey: PublicKeyCredentialCreationOptions & { hints: string[] } = {
    challenge: random(32),
    rp: { name: 'Kleym' },
    // A fresh user id: reusing the account's would overwrite its sign-in passkey.
    user: { id: random(16), name, displayName: name },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    // This computer's own screen lock before a phone and its QR code.
    hints: ['client-device', 'hybrid'],
    extensions: { prf: { eval: { first: PRF_INPUT } } },
  }
  const credential = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null
  const prf = credential?.getClientExtensionResults().prf
  const secret = prf?.results?.first
  if (!credential || (!secret && !prf?.enabled)) throw new BackupKeyUnsupported(CANNOT_KEEP)
  if (secret) {
    const phrase = phraseFromSecret(new Uint8Array(secret as ArrayBuffer))
    remember(credential.rawId)
    return { phrase }
  }
  const transports = (credential.response as AuthenticatorAttestationResponse).getTransports?.() as AuthenticatorTransport[] | undefined
  const id = new Uint8Array(credential.rawId)
  return { confirm: () => read([{ type: 'public-key', id, ...(transports?.length ? { transports } : {}) }], CANNOT_KEEP) }
}

/** `any` shows the device's passkey picker instead of the one used here last. */
export async function unlockBackupKey(id: 'any' | null = null): Promise<string> {
  const saved = id === 'any' ? null : savedId()
  return read(saved ? [{ type: 'public-key', id: saved }] : [], 'That passkey is not a Kleym backup key.')
}

async function read(allowCredentials: PublicKeyCredentialDescriptor[], failure: string): Promise<string> {
  const credential = (await navigator.credentials.get({
    publicKey: { challenge: random(32), userVerification: 'required', allowCredentials, extensions: { prf: { eval: { first: PRF_INPUT } } } },
  })) as PublicKeyCredential | null
  const secret = credential?.getClientExtensionResults().prf?.results?.first
  if (!credential || !secret) throw new BackupKeyUnsupported(failure)
  const phrase = phraseFromSecret(new Uint8Array(secret as ArrayBuffer))
  remember(credential.rawId)
  return phrase
}
