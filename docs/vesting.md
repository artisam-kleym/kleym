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
- Two submits of the same round at once (a double-click) both answer `ok`, but
  the round's side effects run once. For an earlier round, the submit that
  records the tranches counts it and writes the `link.tranche_claim` audit
  row. For the last round, the submit that moves the round's own claim
  attempt from `CONFIRMED` to `SETTLED` completes the link: the `link.claim`
  audit row, the `link.claimed` webhook, the analytics count and the receipt
  email. Reconciliation never writes that attempt, so a last round it
  recorded from the ledger, while the submit was in flight or after a submit
  stopped, is still completed: by that submit, by a retry of it, or by the
  attempt-recovery worker, whichever settles the attempt first. A late
  confirmation of the same bytes never moves a `SETTLED` attempt back.
  While every part is recorded but the link is not settled yet, a retry
  answers as a replay and leaves the attempt `CONFIRMED` for that rule.
  An attempt still `SUBMITTED` (Horizon timed out before the submit saw the
  result) is first confirmed by looking up its exact hash, never by
  resubmitting; until Horizon indexes it, the retry answers "awaiting
  confirmation". This applies to every recorded round, final or not, so no
  attempt stays open on the sponsor source. Only the link's final round
  completes the link this way: a round that left parts open (later taken back
  or lapsed) is not, and with no ledger time for the round, only a link whose
  every part is claimed counts it as final. Known gap: an earlier round that
  reconciliation recorded instead of its submit has no `link.tranche_claim`
  audit row or count. Completion keeps the ledger time reconciliation
  recorded when the attempt has none, and the `link.claimed` webhook sends
  that time.
  Single-payout links use the same rule, gated on the claim record
  (`claimedUnder`) that only the submit path writes, so a single payout that
  reconciliation recorded is also completed by a retry or the
  attempt-recovery worker.
- Remaining case: the attempt is settled before the side effects run, so a
  process that stops between the two leaves that round without its audit
  row, webhook and email. The link is still `CLAIMED` with its valuation, and
  the receipt is issued on its first fetch.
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
- A link can read CLAIMED while a part nobody claimed still waits on the
  ledger. That part stays outstanding (`HOLDS_MONEY` in
  `src/lib/campaign/tranches.ts`): the campaign stays under Active as "Money to
  take back", **Get it back** is offered, and the campaign is not RECLAIMED until
  the part is returned. Progress on Home and the campaign page counts parts.
- Settling a partly claimed link through reclaim sends no receipt email and no
  `link.claimed` webhook. Its receipt, for the sum claimed, is issued the first
  time the organisation downloads its receipts.
- The campaign detail lists each part of a vesting link with its state and a
  link to the claim or refund transaction.

- Reports state what moved: History shows the parts claimed, the regulator
  export adds `claimedAmount` beside the whole `amount`, a reminder email states
  what is still to come, and turning off one link states what is left in it.

## Reconciliation and the stranded-account monitor (#162)

- Reconciliation reads every part's balance, on the scheduled pass and the
  admin trigger alike, and judges each part the way it judges a single-payout
  balance: a part gone from the ledger while ACTIVE here is corrected from its
  claim operation (CLAIMED with the claimant's hash and ledger time, or
  RECLAIMED when the sender took it); a part recorded as settled but still on
  the ledger, or holding a different amount, is critical and left alone; a part
  whose operation is not indexed yet is re-read next run. Findings stay one per
  link and kind, and name the parts.
- Every read happens before any write. The link then follows its parts, on
  every run, with the same rules as the claim and reclaim paths: once no part
  can still reach the recipient it reads CLAIMED (for the sum claimed, under
  the last claim, with the claimant the ledger names) or, with every part
  returned, RECLAIMED. A lapsed part stays on the ledger for the sender's
  reclaim. The link is never settled while one of its parts is critical, and
  the lapsed rule waits while a part is unresolved (it may yet prove claimed).
- If a part proves claimed after its link was completed (it looked lapsed),
  the link's delivered amount is updated and the finding says that the
  valuation still shows the amount at completion.
- A part the sender took back outside Kleym gets its own reversal in the
  accounting export, valued at that part's ledger time. A part returned through
  Kleym stays in its refund batch's entry, and a wholly returned split prize has
  no entry for the link itself, so no part is counted twice.
- The expiry sweep needs nothing per part: a part's state follows from its own
  times and the sweep only moves ACTIVE links to EXPIRED, so a partly claimed
  link becomes reclaimable and a finished one is untouched. Part rows keep
  their claim hashes.
- Outstanding amounts on the campaign page, suspension and reminders count a
  split prize once, for its parts not yet claimed or returned.
- The stranded-account monitor watches split prizes too. Each claim round
  creates and merges its own temporary account, so an account left an hour
  after a round's TX1 while any open part is still on the ledger is reported
  with its locked reserve; with every open part already gone, the claim
  succeeded and the campaign goes to reconciliation.
- `verify:reconcile` (sections 14 to 21) and `verify:stranded` (sections 12
  and 13) cover these cases against real Postgres;
  `verify:vesting-reconcile-testnet` runs the outside-claim case on Testnet.

## Still to come in Month 1

- The receipt and valuation of a vesting link cite the final round's
  transaction; per-round receipts are not built yet.
