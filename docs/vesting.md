# Vesting claim links

A vesting link pays its amount in up to four tranches. Each tranche is its own
sponsored claimable balance (`ClaimTranche.balanceId`); the link itself keeps
`balanceId` null. Single-payout links are unchanged.

## Funding

Each tranche balance has two claimants (`src/lib/stellar/batch.ts`,
`claimantsFor`):

- the link key (or the assigned wallet), from `unlockAt` until `expiresAt`;
- the sender, from `expiresAt` on.

The two predicates never overlap, and before `unlockAt` nobody can claim.

## Claiming

- `GET /api/claims/resolve` returns `schedule` for a live vesting link: each
  tranche's amount, unlock time and state (`claimed`, `unlocked`, `locked`,
  `expired`). Unavailable answers carry `schedule: []`, so the shape stays the
  same for every unknown, expired or claimed key.
- Prepare decides which tranches are due by the close time of the latest
  ledger, the same clock the unlock predicate uses. Before the first unlock it
  refuses with `conflict/locked` and the unlock time, and builds nothing.
- One claim round takes every due tranche in one transaction: one
  `claimClaimableBalance` per tranche, then a single payment of their sum (or,
  for an assigned wallet, the wallet claims each balance itself).
- Each round has its own ledger-attempt scope, `claim:<linkId>:r<n>` and
  `materialise:<linkId>:r<n>`, where `n` is the number of tranches already
  claimed. An earlier round's record is never overwritten, so replays answer
  from it.
- Submit records the claim on the tranche rows (`status`, `claimTxHash`,
  `claimedAt`). The link stays `ACTIVE` until its last tranche is claimed; that
  round marks the link `CLAIMED` for the whole amount and issues the receipt,
  valuation and `link.claimed` webhook. Earlier rounds are audited as
  `link.tranche_claim`.
- A vesting prize arrives as the campaign asset: receive-as and exchange
  deposit are not offered for it.

## Still to come in Month 1

- Per-tranche reclaim after expiry (#161).
- Reconciliation and the stranded-account monitor for tranches (#162).
