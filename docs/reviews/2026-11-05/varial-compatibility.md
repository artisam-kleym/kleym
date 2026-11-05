# Varial compatibility regression — 5 November 2026

Baseline application: `c3391efceb24f8eff5bd174b85daf141b1945d46`.
The team Railway web deployment reports SUCCESS at that exact commit. Local
changes must be distinguished from this hosted baseline until deployment is verified.

## Official compatibility facts

- SDF announced Freighter's rebrand to Varial on 29 October. Existing integrations
  are directed to update branding: https://stellar.org/blog/foundation-news/freighter-is-now-varial
- The official Chrome marketplace retains extension ID
  `bcacfldlkkdogcmkkibnjlakofdplcbk`. Installed Brave manifest: Varial Wallet 5.51.0.
- Official repository remains https://github.com/stellar/freighter. Its SDK package
  is now named `@stellar/varial-sdk` 7.0.0; the inspected connection/access/signing
  functions retain their existing request and response shapes. This is source
  compatibility evidence. The owner subsequently confirmed that connection works
  after switching Varial to Testnet; fresh transaction signing remains unverified.
- Android v1.28.29 was installed from Google Play in `kleym-qa-api36`.
  Package remains `org.stellar.freighterwallet`, build code 1793219158. The package
  manager resolves `freighterwallet://wc-redirect` to its MainActivity.
  The tagged manifest, Gradle configuration and WalletConnect event hook retain
  the legacy scheme and encoded pairing-URI handling.

The app deliberately retains `@stellar/freighter-api`, legacy protocol identifiers
and the verified mobile URI. Replacing an established transport is not required
by changing the displayed wallet name. Direct mobile SDK support described as
upcoming in the announcement is not assumed to have shipped.

## Fixes found during the run

1. Visible wallet names and messages still said Freighter. Update current creator,
   recipient, handoff and marketing copy to Varial. Historical reports keep their
   original version names. No signing payload or network rule changes.
2. Three template failure-boundary tests expired with their hard-coded September
   clock. The production validator correctly refused a past expiry. Align only
   the test's Date clock with its injected fixture time; all four focused cases
   then pass, including post-commit audit and notification failures.
3. `follow-redirects` 1.16.1 is flagged High by GHSA-mrwp-f3q8-3g9p. Raise its
   existing override to 1.16.2. The advisory explicitly does not demonstrate the
   issue through Axios 1.20.0; do not infer a Kleym credential leak from the audit.
4. `minimatch` 10.2.6 is flagged Moderate by GHSA-g3hv-75wg-m249. The owner approved
   the focused 11.0.1 override for tooling. Lint and typecheck pass; the audit gate
   remains enabled without ignores or severity reductions.
5. Funding setup caught connection errors in `wizard.error` but rendered that
   error only in Review. After wallet recovery the owner approved a connection
   without a populated funding address; switching Varial to Testnet resolved it.
   Display the error beside Funding account, show pending connection state and
   prevent repeated clicks. Two focused tests failed before the change; all
   three feedback tests and 100 wallet boundary tests pass afterward. Hosted
   confirmation of the changed feedback still awaits deployment.

## Evidence and limits

The dated package in `qa/results/kleym-varial-regression-2026-11-05` records current
results, its full inherited case catalog and wallet-specific additions. Unit
assertions, source inspection and narrow UI observations are kept separate from
complete manual financial cases. Earlier receipts are historical, not fresh Varial
funding/claim/reclaim proof.

Local Docker could not expose its Linux engine, so isolated database and browser
harnesses must be qualified in CI rather than pointed at the live campaign
database. Do not seed or reset the team's live database for testing. CI run
42030306638 could not start because of the repository owner's billing/spending
limit, as stated in the actual GitHub run annotation. It has no jobs or failing
test output. Do not treat its empty check rollup as a passing CI gate or change
the owner's billing settings. The draft PR must not merge on that basis.

The desktop connection request was retried after the user reported no prompt.
Connection on Testnet is now owner-confirmed; network/account switching, real wallet signing and Android
setup/approval outcomes must be recorded from actual results, not assumed from
the preserved extension ID or a package installation. No private phrase, key,
claim URL, OTP or current session credential belongs in the evidence package.

Mainnet remains disabled. The October expiry-refund/renewal qualification and
other release gates stay open until independently evidenced.
