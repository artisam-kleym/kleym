# Split prize claims and reclaim on Testnet, 28 December 2026 (#160, #161)

Re-run on the restored build (PR #179, commit cfc89e6) after Week 2 started. Official
Testnet USDC bought on the Testnet DEX; disposable Friendbot accounts signing in a
Node process; the application's own paths against a local database. This is not a
wallet-UI run: the Varial Wallet run through the hosted app is listed on #146.
Every hash below was re-read on Horizon on 2026-12-28: all successful.

## Claim schedule (#160) — `result.json`

One open link, 2 USDC in two parts (1.25 unlocking a few minutes after funding, 0.75
two minutes later).

| Step | Result |
|---|---|
| Funding (sponsored, 2 claimable balances) | [569462b1…](https://stellar.expert/explorer/testnet/tx/569462b151ebdc2d516fb2fe9b6008cc19cfad686cc31ef4d2b358943b730aed) |
| Prepare before part 1 unlocks | refused `locked` with the unlock time, nothing built |
| Round 1: temporary account, then claim of part 1 only | [d397ef7d…](https://stellar.expert/explorer/testnet/tx/d397ef7d4576cd2ab4897a9e9f83f751c0ef67f9b8e94639aa5714b0ef189bda), [8ee7a1dc…](https://stellar.expert/explorer/testnet/tx/8ee7a1dc826a61445c5af9c00cd5e7349bec75971c3248c93151b2e93947fe83) (one `claim_claimable_balance`, part 1's balance); link stays live |
| Prepare after round 1, before part 2 unlocks | refused `locked` again |
| Round 2: claim of part 2, link completed | [7ac8838b…](https://stellar.expert/explorer/testnet/tx/7ac8838b42392e5217b4cfc280bc1e2dba54571225dce61c9ff68554a82d26ee), [64cd39f8…](https://stellar.expert/explorer/testnet/tx/64cd39f82c9e1e7138f18516a08554e15b7f2083414288c3ea99f7c3fd2950b2) |

## Per-part reclaim (#161) — `../kleym-vesting-reclaim-2026-12-28/result.json`

One open link, 3 USDC in three parts of 1; the campaign expires a few minutes after funding.

| Step | Result |
|---|---|
| Funding (3 claimable balances) | [7a0ed54a…](https://stellar.expert/explorer/testnet/tx/7a0ed54a0a5b626ab526044b01b872e5401eaf3404597fa3c5729c7c234ec85e) |
| Part 1 claimed | [3ec2e74e…](https://stellar.expert/explorer/testnet/tx/3ec2e74ec3116b75dd994f4059f7c1bae28a356678804b02ac31a4b2159d2360), [96cb71ae…](https://stellar.expert/explorer/testnet/tx/96cb71ae0eb942caa410d3237b2daa02c773c60ef080600074d3d9ebddc937ab) |
| Reclaim before expiry | refused `not-expired` |
| Reclaim after expiry | [2894f3fe…](https://stellar.expert/explorer/testnet/tx/2894f3fe885a67e6afc736c915fb97b7b56a20996022750bc1d3dcd4501e4ae1): two `claim_claimable_balance` operations by the sender, for exactly part 2's and part 3's balances; sender +2 USDC; part 1 keeps its claim hash |
| Replay of the reclaim | answered from the record; nothing moved; afterwards nothing left to reclaim |

The screenshots in `../kleym-vesting-claim-2026-12-22/` show the same claim screens;
on this build `e2e/claim-page.spec.ts` checks them in a real browser.
