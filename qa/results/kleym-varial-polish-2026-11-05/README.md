# Kleym / Varial Wallet regression and polish — v4

Application source: `e94405a9c76a4fc237e012d74ad45989c143ebe2`.
Network: Stellar Testnet. Mainnet distribution remains disabled.

- [Results summary](kleym-varial-results-summary-v4.pdf) — current assessment and remaining gates.
- [Comprehensive test plan](kleym-comprehensive-test-plan-v4.pdf) — 400 detailed cases with stable IDs and expected results.
- [Excel tracker](kleym-varial-regression-v4.xlsx) — statuses, findings, execution and release gates.
- `evidences/` — public receipts, safe screenshots, logs, observations and generators.

## Current evidence

958 tests / 93 files passed, plus strict types, lint, production app build,
static homepage build/verifier and zero dependency audit findings. The public
claim/recovery browser suite passed 32 cases; one configured WalletConnect fixture
was skipped. Source checks cover 24 pages, 121 API methods and 296 static controls;
that inventory does not establish runtime coverage of every action.

On the deployed app, 21 route/viewport observations passed across Dashboard,
Campaigns, Templates, Approvals, History, Settings and Admin at 1440, 393 and 320px.
Settings password fields remain usable, the mobile header menu closes on navigation,
and 14 creator-input observations covered invalid amounts/counts, CSV requirements,
policy eligibility, committed past dates, negative custom prizes and 3+2+1 review.
No keys or campaign were created by those UI checks.

Forward and Back navigation now resets scroll to zero and focuses the labelled
current panel at 393/1440px. Inputs remain intact. Visible wallet labels say
**Varial Wallet**; legacy SDK identifiers, provider IDs and deep links are retained.
Both the app and static homepage release succeeded in the approved Railway project.
See `polish-deployment.json` for immutable deployment IDs and source digests.

An actual agent-operated Brave/Varial desktop claim delivered exactly 1 official
Testnet USDC at ledger 5572767, hash
`515ffefbb96686ff78c400b45156fee74244512d359b6894a7c32fffdd1660d9`.
Recipient remained at zero XLM; consumed balance and temporary account were removed.
That receipt is on source `2f4adae`, before the later copy/scroll changes, and belongs
to original campaign `cmw3ket4c00020dn1t1ztg8cu`. It is not an Android receipt or
proof that the newer campaign was claimed.

## Qualification limits

The tracker contains 400 planned cases, **not 400 passes**. Its current statuses
are 18 Passed, 378 Not Run, 2 For Re-test and 2 Blocked. Narrow observations and
unit assertions do not promote inherited full-journey cases. Historical workbook
sheets retain their earlier dates and build identities.

GitHub Actions cannot start because of account billing/spending; Windows denied
starting Docker's service, so the isolated Postgres/Redis and complete authenticated
E2E gate did not run. A local backend browser case previously returned rate-limiter
429 without Redis; its exact hosted rerun passed and that failure is preserved.
The owner explicitly approved the Testnet deployment exception; PR #145 remains
unmerged and CI is not represented as passed.

Fresh actual Android Varial connection/claim/rejection/background proofs, current
Android Chrome qualification and actual in-app expiry reclaim confirmation remain
open. The saved emulator retains Varial 1.28.29; its old claim tab was inspected
without discarding its keys. No private CSV was opened. Mainnet is not approved.

## Reproduce the artifacts

Run `evidences/scripts/inventory.mjs` from the repository root, then
`evidences/scripts/build-report.py` using Python with reportlab/openpyxl/pypdf.
The internal `evidences/baseline/` files retain the reused v3 case/workbook input.
PDF layout was rendered and checked, including all-page text bounds and all 400
case IDs. Workbook counts, formulas, status validation and frozen panes were reopened
and verified. Excel recalculates formulas on open; cached results were not evaluated.

Never add recovery phrases, seeds, private claim URLs, CSV exports, OTPs, passwords
or session credentials to this package.
