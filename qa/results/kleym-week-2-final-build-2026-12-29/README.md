# Week 2 features on the final build, Testnet, 29 December 2026 (#160 to #163)

This reruns the four Week 2 Testnet runs on the build that closes the week's code.
That build adds #184 and #185, which change which database side effects a claim
retry runs, after the 28 December run (`../kleym-week-2-e2e-2026-12-28/`).

Setup:

- Build: #185 head edf46a8. It has the same tree as `develop` e6f5f22.
- A local database.
- Disposable Friendbot accounts signing in a Node process.
- Official Testnet USDC (Circle issuer) bought on the Testnet DEX.

Each run goes through the application's own paths. This is not a wallet-UI run.

On 2026-12-29, every hash below was re-read on Horizon, and all were successful.
Each app-path transaction was paid by the run's sponsor (`fee_account`). The
result files hold public keys, balance IDs and hashes only.

## Claim schedule (#160): `claim-schedule.json`

One open link, two parts unlocking two minutes apart.

| Step | Result |
|---|---|
| Funding (sponsored) | [48408cee…](https://stellar.expert/explorer/testnet/tx/48408cee608c985131a4b709c068f367b7b9aa595f8f3e6e1f78e957cebf4e69) |
| Prepare before part 1 unlocks | refused `locked` with the unlock time; nothing sent |
| Round 1 | TX1 [f9030ffb…](https://stellar.expert/explorer/testnet/tx/f9030ffba331d4c680ab8ef4c37ef79bb8140cb74241d4c0b62561c34d6a8415), TX2 [a9c52993…](https://stellar.expert/explorer/testnet/tx/a9c529934d9ec176642884838065681d67650c5834b46c9903e2cc305141e734): part 1 only |
| Prepare before part 2 unlocks | refused `locked` again |
| Round 2 | TX1 [ac3a8868…](https://stellar.expert/explorer/testnet/tx/ac3a886833c5fae5080029272783576c64f65b51a886966036e33745f57a195b), TX2 [9b1c8d83…](https://stellar.expert/explorer/testnet/tx/9b1c8d836d5efbc2c4f086bcf0c0d9996263765f825b8becbf81927fb9883a45): part 2; the link completes |

## Per-part reclaim (#161): `per-part-reclaim.json`

One open link in three parts. The campaign expires a few minutes after funding.

| Step | Result |
|---|---|
| Funding | [815af8f2…](https://stellar.expert/explorer/testnet/tx/815af8f289d4d63402f424b822ce38ed2534fc39398a658a7eac50ff62a01519) |
| Part 1 claimed | TX1 [3d1ae5ea…](https://stellar.expert/explorer/testnet/tx/3d1ae5ea4032a9396143693a39466aa0657e44511faebb405682d351943dfc50), TX2 [7c983b35…](https://stellar.expert/explorer/testnet/tx/7c983b35f8d888c7b25ff7f4195516e810c5beb1efae241ca9ae964227bcc2a3) |
| Reclaim before expiry | refused `not-expired` |
| Reclaim after expiry | [f70ed1a6…](https://stellar.expert/explorer/testnet/tx/f70ed1a68bf9627badbcee08c712907d59b9569044eee30b428612250426c9e0) returned exactly parts 2 and 3 (2 USDC). Part 1 stays claimed |
| Replay, then prepare again | the replay is answered from the record; the next prepare gets `nothing-left` |

## Reconciliation of parts claimed outside Kleym (#162): `reconcile.json`

| Step | Result |
|---|---|
| Funding | [2a68c5fd…](https://stellar.expert/explorer/testnet/tx/2a68c5fd337dbbbcdcb15c2f457a8e70876e1a67978f12c9b63f02ecb053e56a) |
| Part 1 claimed outside Kleym | [0b3c0856…](https://stellar.expert/explorer/testnet/tx/0b3c0856cd02822b910c4c6ace552915a1542dd58de21b69278b21aefe8e628f). Reconciliation corrected part 1 to `CLAIMED`; the link stays `ACTIVE` |
| Part 2 claimed outside Kleym | [a35bcfcc…](https://stellar.expert/explorer/testnet/tx/a35bcfccd07a3b3c56342b6c12f8955fd278d0a77fb59252c5e674f9275991f6). The link completes `CLAIMED` with the ledger's claimant |

## Typed-address claim (#163): `typed-address-claim.json`

| Step | Result |
|---|---|
| Funding | [1f516295…](https://stellar.expert/explorer/testnet/tx/1f5162959b1d28697008bd3d6c1a69be6cb8e433d60a1a525cba5f7c72523434) |
| Typed address with no USDC trustline | refused `recipient-unready` before TX1; nothing built |
| Typed address that does not exist | refused `recipient-unready` before TX1; nothing built |
| Claim to a typed address that holds the trustline | TX1 [e4561c60…](https://stellar.expert/explorer/testnet/tx/e4561c6033216369b08a911a36d5bd7c36926269ee6084924a7255206483a967), TX2 [644d386c…](https://stellar.expert/explorer/testnet/tx/644d386c1aaccb72e874bbe525fe38ba1a44600c9e84b0a12657e901a5cda11e). Only the sponsor and the link key sign |

Reproduce with `LIVE_TESTNET_PROTOCOL=1` and `pnpm verify:vesting-claim-testnet`,
`verify:vesting-reclaim-testnet`, `verify:vesting-reconcile-testnet` and
`verify:typed-claim-testnet`, against a migrated, disposable database.
