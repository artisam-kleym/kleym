# Typed-address claims

SOW feature 9 (#163). On an open or claim-code link, a recipient with a Stellar
account but no wallet in this browser can type the account's address instead of
connecting a wallet.

## What the recipient sees

- Under the Connect button: **No wallet here? Type your Stellar address instead.**
- They type the address (`G…`, 56 characters; anything else is refused as typed),
  press **Review this address** (a malformed address is refused when they leave the field or press the button), and see the full address in groups of four.
- They tick **I checked every character. This is my account, and it already accepts
  USDC (it has a USDC trustline).** Only then is **Claim … to this address** enabled.
- A refusal brings them back to the panel with the address still filled in and the
  reason in words; their funds are untouched.

## The rules

- Nothing in a typed-address claim may need the recipient's signature. So the account
  must **already exist** and **already accept the campaign asset**: a trustline for it,
  authorized by the issuer, with room for the amount after any open buy offers (buying
  liabilities) (`recipientReadiness` in
  `src/lib/stellar/horizon.ts`, one fresh ledger read).
- The check runs at TX1's prepare (`POST /api/claims/prepare/materialise` with
  `recipientPublicKey`), **before** TX1 is built or anything is signed, and again at
  TX2's prepare (`typed: true`), because the account may change in between. A refusal
  is `409 conflict/recipient-unready`.
- TX2 for a typed address is signed by the sponsor and the link key only; a plan that
  would need the recipient's signature is refused, not sent.
- The typed address, and on TX2 the typed mode, are covered by the link-key prepare proof.
- Only open and claim-code links: the claim page offers the typed option on no other policy, and the server refuses a request marked as typed on any other policy. That refusal is a user-experience rule, not a security boundary: the server cannot tell a typed address from a connected wallet. What protects each policy is its own gate (claim code, email code, passkey) on every prepare and submit, and, for assigned-wallet links, the ledger claimant and the wallet-sourced envelope described below.
- **Assigned-wallet links** accept only their own wallet, which must approve the claim:
  the page does not offer a typed address there, and the server refuses one, even the
  assigned address itself.
- A typed address receives the asset as sent: receive-as and exchange deposits (which
  have their own form) are not combined with it.
- A split prize can be claimed to a typed address, one round at a time; the recipient
  types the address again on each visit.

## Tests

- `tests/lib/claim/typed-address.test.ts`: every refusal rule.
- `e2e/claim-page.spec.ts` (typed-address claim): the confirm step, the proof over the
  typed address, no recipient signature on TX2, a refusal before TX1 that keeps the
  address, and no typed option on an assigned-wallet link.
- `LIVE_TESTNET_PROTOCOL=1 pnpm verify:typed-claim-testnet`: refusals and one
  successful claim on Testnet through the application's claim path.
