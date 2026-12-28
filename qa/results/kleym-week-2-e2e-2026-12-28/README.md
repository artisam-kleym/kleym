# Week 2 end-to-end run on Testnet, 28 December 2026 (#160 to #163)

The four Week 2 features run one after another on Stellar Testnet. Each run goes
through the application's own paths: link registration, sponsored funding, the claim
routes' prepare/submit, reclaim and reconciliation. Setup for all four:

- Build: `develop` 705a054 (#179 to #182). The claim schedule run used 656dbbf, which
  adds only the script's wait fix from this PR.
- A local database.
- Disposable Friendbot accounts signing in a Node process.
- Official Testnet USDC (Circle issuer) bought on the Testnet DEX.

This is not a wallet-UI run. The Varial Wallet run through the hosted app is listed
on #146.

On 2026-12-28, every hash below was re-read on Horizon: all successful. Each
app-path transaction's fee was paid by the run's sponsor.

## Claim schedule (#160): `claim-schedule.json`

One open link, 2 USDC in two parts, unlocking two minutes apart.

| Step | Result |
|---|---|
| Funding (sponsored, 2 claimable balances) | [5dfc70cc…](https://stellar.expert/explorer/testnet/tx/5dfc70cc6379885fc7b19eec6710c86a769cc2a50616d1ad2cf66d9c43015fe5) |
| Prepare before part 1 unlocks | refused `locked` with the unlock time; nothing built |
| Round 1 | TX1 [f412caf6…](https://stellar.expert/explorer/testnet/tx/f412caf6ed52c0c7d22e8e367731fb338e6d9c09262e1750cdeee1f3e6dc43e3), TX2 [3a32b8ed…](https://stellar.expert/explorer/testnet/tx/3a32b8eda12262d02b9f792c495baf938760ddcdefa30156aec48f0491d136f1): part 1 only; the link stays live |
| Prepare before part 2 unlocks | refused `locked` again |
| Round 2 | TX1 [8ec83583…](https://stellar.expert/explorer/testnet/tx/8ec83583449601cf6798f782ddb66104b34b5b7dc3343251793b86f61236b066), TX2 [e3d0b2db…](https://stellar.expert/explorer/testnet/tx/e3d0b2db395a87a549c4745d3a56fc7f4276fb5f57b6115e33bcbf38fc044a21): part 2; the link completes |

The first attempt on 705a054 stopped at round 1 with `locked`. The server was right:
a ledger had closed inside the unlock second, before the exact stored unlock time.
The script now waits for a ledger past the exact time.

## Per-part reclaim (#161): `per-part-reclaim.json`

One open link, 3 USDC in three parts. The campaign expires a few minutes after funding.

| Step | Result |
|---|---|
| Funding (3 claimable balances) | [19612ecc…](https://stellar.expert/explorer/testnet/tx/19612eccc5ced0b7be44477152abb0cf595e45a333b8c8d47c3a05b276db9871) |
| Part 1 claimed | TX1 [9d2dbd88…](https://stellar.expert/explorer/testnet/tx/9d2dbd8815e43a78f642971176011325042c445d125e3c4e1d51039184d17643), TX2 [edef9535…](https://stellar.expert/explorer/testnet/tx/edef95351c84133bd40995cbd3e83a1492f4dd74b50e2fdd2fae2502658dbefe) |
| Reclaim before expiry | refused `not-expired` |
| Reclaim after expiry | [316f834d…](https://stellar.expert/explorer/testnet/tx/316f834d3bfb8d07b7ae998c7473f482dfc9406eec20b701833b511db82ef595): exactly parts 2 and 3. The sender gets +2 USDC; part 1 stays claimed |
| Replay, then prepare again | the replay is answered from the record; then `nothing-left` |

## Reconciliation of parts claimed outside Kleym (#162): `reconcile.json`

One open link, 1.5 USDC in two parts. Both parts are claimed by the link key directly
on the ledger, not through Kleym.

| Step | Result |
|---|---|
| Funding | [64132853…](https://stellar.expert/explorer/testnet/tx/64132853da896c9de1690bdfeb706aed9db291f8be2c0d8db6ce7fabed267e8e) |
| Part 1 claimed outside Kleym | [2e998be3…](https://stellar.expert/explorer/testnet/tx/2e998be30a4cf59f03064a8af7c83a2a7829645a7812dae9e321068116183f81). Reconciliation corrected part 1 to `CLAIMED` from the ledger; the link stays `ACTIVE` |
| Part 2 claimed outside Kleym | [2238e49c…](https://stellar.expert/explorer/testnet/tx/2238e49c897c812546f6990751a34bf48ee90a6fa57666e123027c3770f5c9e5). The link completes `CLAIMED` for 1.5 with the ledger's claimant |
| Rerun | nothing corrected |

## Typed-address claim (#163): `typed-address-claim.json`

| Step | Result |
|---|---|
| Funding | [55088519…](https://stellar.expert/explorer/testnet/tx/55088519842d6a2874df4cf029160cbf00df58b10b657274a6f27db435c88972) |
| Typed address with no USDC trustline | refused `recipient-unready` before TX1; nothing built |
| Typed address that does not exist | refused `recipient-unready` before TX1; nothing built |
| Claim to a typed address that holds the trustline | TX1 [86974f3b…](https://stellar.expert/explorer/testnet/tx/86974f3b4cb08769d6d047cf84ee90c80555711f47b97f2139b896f8462808c5), TX2 [70b1926a…](https://stellar.expert/explorer/testnet/tx/70b1926af17b2483266aa40289845c88fe40401cf657b2ac47fdd516abb4be7e). Only the sponsor and the link key sign; the recipient does not |

The result files hold public keys, balance IDs and hashes only.
