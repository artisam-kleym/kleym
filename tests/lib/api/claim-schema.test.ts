import { describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { claimSchema } from '@/lib/api/claims'

/*
 * AGENT.md §5.4: every Stellar address is validated with
 * `StrKey.isValidEd25519PublicKey`, not by shape alone. A typed address (#163)
 * reaches the TX2 request as typed by a person, so a single wrong character
 * must be a 400 here rather than a Horizon error further in.
 */
const ephemeralPublicKey = Keypair.random().publicKey()

describe('claimSchema recipientPublicKey', () => {
  it('accepts a valid public key', () => {
    const recipientPublicKey = Keypair.random().publicKey()
    expect(claimSchema.safeParse({ ephemeralPublicKey, recipientPublicKey, typed: true }).success).toBe(true)
  })

  it('refuses a key of the right shape whose checksum is wrong', () => {
    const valid = Keypair.random().publicKey()
    const last = valid.at(-1) === 'A' ? 'B' : 'A'
    const recipientPublicKey = valid.slice(0, -1) + last
    expect(recipientPublicKey).toMatch(/^G[A-Z2-7]{55}$/)
    expect(claimSchema.safeParse({ ephemeralPublicKey, recipientPublicKey, typed: true }).success).toBe(false)
  })
})
