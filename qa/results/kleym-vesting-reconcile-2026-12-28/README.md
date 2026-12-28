# Split prize reconciliation on Testnet, 28 December 2026 (#162)

`LIVE_TESTNET_PROTOCOL=1 pnpm verify:vesting-reconcile-testnet` on the #162 branch.
Official Testnet USDC bought on the Testnet DEX; disposable Friendbot accounts; the
app's funding path and `reconcileCampaign` with the live ledger readers (claimable
balance lookups and Horizon's operation history) against a local database. Every hash
re-read on Horizon on 2026-12-28: all successful.

| Step | Result |
|---|---|
| Funding: one open link, 1 + 0.5 USDC in two parts (sponsored) | [607c37ef…](https://stellar.expert/explorer/testnet/tx/607c37ef09101ae0629bf31bb5ccb810789d594998145807266aaba9e0f8748a) |
| Part 1 claimed **outside Kleym** (the link key claims its balance directly) | [872e96e3…](https://stellar.expert/explorer/testnet/tx/872e96e3f1f2c517267586210f76ec5aa1fdd9201c10ad32f8714138a77c687b) |
| Reconciliation | part 1 recorded CLAIMED with that hash and its ledger time (00:42:55 UTC); link stays ACTIVE; one `claimed_on_chain` finding naming part 1 |
| Part 2 claimed outside Kleym after it unlocked | [d6abd69e…](https://stellar.expert/explorer/testnet/tx/d6abd69e6fa0c79b6e69f12722b1b073b89bac51eb56de191fcd36c925079862) |
| Reconciliation | link CLAIMED under part 2's hash, claimant read from the ledger (the link key account), delivered 1.5 USDC |
| Another run | nothing corrected |
