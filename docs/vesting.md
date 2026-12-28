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
  `claimedAt` from the ledger). The link stays `ACTIVE` while any tranche can
  still reach the recipient. The round that leaves none marks the link
  `CLAIMED` in the same database transaction, with `deliveredAmount` the sum of
  the claimed tranches (a tranche that lapsed unclaimed returns to the sender
  through reclaim), and issues the receipt, valuation and `link.claimed`
  webhook. Earlier rounds are audited as `link.tranche_claim`.
- Prepare holds a new round back while the previous round's transaction is
  submitted or confirmed but not yet recorded, and leaves out a tranche that
  expires within the 180-second signing window.
- Analytics counts `claim_succeeded` once per round, and does not count a
  `conflict/locked` refusal as `claim_failed` (`docs/analytics.md`).
- A vesting prize arrives as the campaign asset: receive-as and exchange
  deposit are not offered for it.

## Reclaim

- After the campaign expires, reclaim reads the sender's claimable balances
  from the ledger and returns every tranche balance of the campaign still on
  it. Claimed tranches are gone from the ledger and are never in the envelope.
- Each returned tranche is marked `RECLAIMED` with `reclaimTxHash`. A vesting
  link with every tranche claimed or returned is finished, whether it is still
  `ACTIVE` or the expiry sweep has made it `EXPIRED`: `CLAIMED` (for the sum
  the recipient received, under its last claim's hash, time and claimant, with
  a claim valuation) when any tranche was claimed, otherwise `RECLAIMED` under
  the reclaim hash. `settleReclaimStatus` does this on every reclaim path,
  including replays, so a stop between the record and the settle heals.
- No receipt or `link.claimed` webhook is issued when reclaim settles a partly
  claimed link.
- The campaign detail lists each part of a vesting link with its state and a
  link to the claim or refund transaction.

## Still to come in Month 1

- Reconciliation and the stranded-account monitor for tranches (#162),
  including tranches claimed outside Kleym (prepare skips a due tranche whose
  balance is gone; until it is recorded the link does not complete).
- The receipt and valuation of a vesting link cite the final round's
  transaction; per-round receipts are not built yet.
