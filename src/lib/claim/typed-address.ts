/**
 * Typed-address claims (#163, SOW feature 9).
 *
 * On an open or claim-code link the recipient may type a Stellar address
 * instead of connecting a wallet. Nothing in the claim may then need the
 * recipient's signature, so the account must already exist and already accept
 * the campaign asset. The decision is made from a fresh ledger read BEFORE TX1
 * is built, and again before TX2, and refused in plain words otherwise.
 * Assigned-wallet links accept only their own wallet, which signs: a typed
 * address is never enough there.
 */
import type { RecipientReadiness } from '@/lib/stellar/horizon'

export interface TypedAddressInput {
  /** The typed address (already a valid G… key: the request schema checks the shape). */
  address: string
  ephemeralPublicKey: string
  /** The assigned wallet of an assigned-wallet link; null for open and claim-code links. */
  assignedWallet: string | null
  /** The campaign's claim policy as stored (OPEN, CODE, EMAIL, PASSKEY, WALLET). */
  policy: string
  assetCode: string
  amount: string
}

/** Why a typed address cannot be paid; null when it can. `readiness` is read only when the rules before it pass. */
export function typedAddressRefusal(input: TypedAddressInput, readiness: RecipientReadiness | null): string | null {
  if (input.address === input.ephemeralPublicKey) return 'That is this link’s own key, not your address. Type the address of your Stellar account.'
  if (input.assignedWallet) {
    return input.address === input.assignedWallet
      ? 'This link pays its assigned wallet, and that wallet must approve the claim. Connect it in Varial Wallet instead of typing it.'
      : 'This link can only be claimed by the wallet it was assigned to. A typed address cannot claim it.'
  }
  if (input.policy !== 'OPEN' && input.policy !== 'CODE') return 'This link cannot be claimed to a typed address. Connect a wallet instead.'
  if (!readiness) return null
  if (!readiness.exists) {
    return 'That account does not exist on this network yet. A typed address must be an active account that already holds ' +
      `${input.assetCode}. Connect a wallet instead and Kleym sets it up for you.`
  }
  if (!readiness.trusts) {
    return `That account cannot receive ${input.assetCode} yet: it has no ${input.assetCode} trustline. Add ${input.assetCode} in that wallet first, ` +
      'or connect the wallet instead and Kleym sets it up for you.'
  }
  if (!readiness.authorized) return `The issuer has not authorized that account to hold ${input.assetCode}, so it cannot receive it.`
  if (!readiness.room) return `That account’s ${input.assetCode} trustline limit is too low to receive ${input.amount} ${input.assetCode}.`
  return null
}
