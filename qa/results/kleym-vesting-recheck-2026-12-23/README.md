# Week 1 vesting recheck on `develop` 14b7360 (2026-12-23)

This run re-checks #148 (tranche funding) and #149 (reserve preview) on the `develop` that the Testnet app serves, after #167 reverted the early Week 2 merges.

**Setup**
- Stellar Testnet, official Testnet USDC (Circle issuer) bought on the Testnet DEX.
- Disposable Friendbot accounts signing in Node; this is not a wallet UI run.
- App path: `registerLinks -> prepareBatch -> submitBatch (x2) -> confirmOne`, against a local database.
- Command: `LIVE_TESTNET_PROTOCOL=1 pnpm verify:vesting-testnet`. Add `VESTING_SHAPE=wizard` for the wizard shape.
- All hashes were checked again on Horizon after the run.

| Shape | Result | Funding | What it shows |
|---|---|---|---|
| Wizard (open link, 4 × 25%) | PASS | [7f8879e5…](https://stellar.expert/explorer/testnet/tx/7f8879e57721174a1386e79731fab080c00cd922859154f1b78a10fe5f2c0a81), 6 operations | Preview 4 XLM = prepared 4 XLM = ledger 8 sponsored reserve units × 0.5 XLM |
| Wallet-assigned (4-tranche link + single payout) | PASS | [d27274ba…](https://stellar.expert/explorer/testnet/tx/d27274babdeb1b75b72a14058d610219bc1dcffe8439ec3b3d6cb6fc09fe7908), 7 operations | The ledger enforces the schedule (below) |

**Wallet-assigned shape: the ledger enforces the schedule**
- Sponsor reserve: prepared 5 XLM = ledger 10 sponsored reserve units × 0.5 XLM (4 tranches + 1 single payout, 2 claimants each). The `wizardPreview` block in `wallet-assigned.json` is the script's fixed wizard comparison (one link, 4 tranches), not this shape's reserve.
- Tranche 1 claimed at funding: [5eda0d84…](https://stellar.expert/explorer/testnet/tx/5eda0d84be631fbd3ce3522e9786abe399ca022ed1e762ed71ce9fb899c215e6).
- Tranches 2 and 3 refused before unlock with `op_cannot_claim`: [05a8a26d…](https://stellar.expert/explorer/testnet/tx/05a8a26dd45702fc580f2b749d9bc585d5b6157dc368b1ef2ee75fce41e1046b) and [13b922a5…](https://stellar.expert/explorer/testnet/tx/13b922a5f3adc750aefc75c7bf78682ce32d81d8619a149d786e74c01e649317).
- Tranche 2 claimed after unlock: [1673b302…](https://stellar.expert/explorer/testnet/tx/1673b302f56cb3276cefed2d422c50e3ac1113a535c0d1a8a399da9937a44da9).
- Single payout claimed: [5758553d…](https://stellar.expert/explorer/testnet/tx/5758553dd84fcb21c1d29cb5e4d05bf4e658a9304130725ad3babf560bf83646).

The JSON files hold public keys, balance IDs and hashes only. The keys were discarded, so the remaining tranches stay on the ledger until they expire.
