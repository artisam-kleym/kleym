# Typed-address claim on Testnet, 28 December 2026 (#163)

`LIVE_TESTNET_PROTOCOL=1 pnpm verify:typed-claim-testnet` on commit 6a0f3a7 (PR #181).
Official Testnet USDC bought on the Testnet DEX; disposable Friendbot accounts signing
in a Node process; the application's own claim path against a local database. Not a
wallet-UI run. Every hash re-read on Horizon on 2026-12-28: all successful.

| Step | Result |
|---|---|
| Funding: one open link of 1 USDC (sponsored) | [56345dc9…](https://stellar.expert/explorer/testnet/tx/56345dc9d0aa403361c97b036145af3fc22289393e02197d1a33ca7140832db3) |
| Typed address with **no USDC trustline** | refused at TX1's prepare, `recipient-unready`: “That account cannot receive USDC yet: it has no USDC trustline…”; no claim attempt prepared, no TX1 on the ledger |
| Typed address that **does not exist** | refused the same way: “That account does not exist on this network yet…” |
| Typed address that holds the USDC trustline: TX1 | [f7a1fd2d…](https://stellar.expert/explorer/testnet/tx/f7a1fd2de0801fcab84969d930bf2a478e70d15d6325ef6cf6ff955122a09170) |
| TX2 to the typed address | [9169a76f…](https://stellar.expert/explorer/testnet/tx/9169a76fb9112d14416eb0d7c086c8b3b68651e75add96259f3f6e9d5c19d9e5): two signatures (sponsor and link key), no operation sourced by the typed account, payment of 1.0000000 USDC to it; the link is CLAIMED by that address |

## Screens (production build, claim API stubbed)

- `typed-confirm-393.png`, `typed-confirm-desktop.png`: the full address in groups of
  four and the confirmation before **Claim 1 USDC to this address** is enabled.
- `typed-refused-393.png`, `typed-refused-desktop.png`: a refused address returns to
  the panel with the address kept and the reason shown; funds untouched.

The assigned-wallet rule (never a typed address, even the assigned one) is decided before
any ledger read and is covered by `tests/lib/claim/typed-address.test.ts` and
`e2e/claim-page.spec.ts`.
