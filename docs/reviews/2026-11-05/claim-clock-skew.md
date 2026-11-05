# Claim proof rejected by device clock skew

## Affected scenario and reproduction

On hosted baseline `c3391ef`, the owner attempted the Desktop and Android links
of campaign `cmw3ket4c00020dn1t1ztg8cu`. Both returned the generic claim-proof
conflict. At 13:37 UTC, three uncached health reads returned HTTP time about
44 seconds behind the host and emulator clocks. Configuration was checked:
APP_URL matched the Railway claim origin and STELLAR_NETWORK was testnet.

A disposable, unrelated key reproduced the exact error with client time +90
seconds (409). Signing the same public fields with HTTP server time +90 seconds
passed proof verification and reached the expected unavailable-link result
(404). No funded link secret was read; no transaction was submitted or asset
moved by this probe. The three original 1-USDC balances were independently read
after the failed claims and remained present at their original funding ledger.
See `qa/results/kleym-varial-regression-2026-11-05/evidences/after-failed-claims.json`.

## Cause and fix

The client used Date.now()+90; the verifier rejected expiry beyond its own
now+120. A device 44 seconds ahead therefore produced a future expiry 134 seconds
ahead of the verifier. The error text did not distinguish this clock issue.

Resolve now returns a public `x-kleym-server-time` header from the same runtime
clock as verification, identically for available, unavailable and lookup-error
outcomes, with no-store caching. The client anchors proof time to that value
plus monotonic elapsed time. Each phase still receives a fresh 90-second proof.
An unavailable/invalid anchor fails closed with a reopen instruction. Signatures,
origin/network/phase/destination binding and the server's 120-second limit stay
unchanged. Device timezone and campaign expiry are separate concerns.

## Validation and remaining proof

23 focused tests passed: clock handling, resolve headers/privacy, reproduced
44-second skew, valid signatures and existing substitution/expiry rejection.
The expanded full suite passed 955 tests / 92 files before adding the three
resolve-header cases; those three passed separately. Strict types passed.
Hosted desktop and Android claims remain failed pending deployment/retest.
Required CI is separately blocked before startup by repository billing/spending;
do not merge or deploy on an empty check rollup. Do not repeat funding.
