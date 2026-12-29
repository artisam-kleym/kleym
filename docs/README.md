# Kleym documentation

New to Kleym? Start with the [product overview](../README.md) or open the
[Testnet application](https://kleym-testnet.up.railway.app/login).

## Using Kleym

| Guide | Covers |
| --- | --- |
| [Campaign funding](app-sending.md) | Sponsor-paid USDC campaigns and recovery |
| [Claim codes](claim-code-distribution.md) | Additional verification and private exports |
| [Assigned wallets](wallet-bound-distribution.md) | Importing recipients and restricting claims |
| [Typed-address claims](typed-address-claims.md) | Claiming to a typed Stellar address without a wallet |
| [Split prizes](vesting.md) | Parts that unlock over time, claiming them and taking back the rest |
| [Email verification](zender-email-verification.md) | OTP delivery through Zender |
| [Mobile claims](mobile-claims.md) | Phone wallet connection and app return |
| [Wallet support](mobile-wallet-support.md) | Supported flows and qualification limits |

## Building and operating

| Guide | Covers |
| --- | --- |
| [Developer setup](development.md) | Installation, commands and contribution workflow |
| [Specification](../SPEC.md) | Protocol, data model and acceptance requirements |
| [Website and application](website-app-architecture.md) | Public homepage, app and worker boundaries |
| [API and SDK](api.md) | Scoped API keys, public-key registration and webhooks |
| [Railway](railway.md) | Deployment configuration and service identities |
| [Analytics](analytics.md) | PostHog events, what is never sent, how to turn it on |
| [Data handling](data-handling.md) | Private keys, exports, email and retention boundaries |
| [Design system](design-system.md) | Components, tokens and accessibility |
| [Lantern integration](lantern-integration.md) | Bridge requirements and pending qualification |

## Testing and release

- [Varial Wallet runs for Week 2, 29 December 2026](../qa/results/kleym-varial-week-2-2026-12-29/README.md)
  — split prizes of 1 and 400 USDC, a part taken back, a 25 USDC secret-code claim and a typed-address claim.
- [Week 2 features on the final build, Testnet, 29 December 2026](../qa/results/kleym-week-2-final-build-2026-12-29/README.md)
  — scripted runs of the claim schedule, per-part reclaim, reconciliation and typed-address claims.
- [Typed-address claim on Testnet, 28 December 2026](../qa/results/kleym-typed-claim-2026-12-28/README.md)
  — refusals before TX1 and one claim to a typed address with no recipient signature.
- [Split prize reconciliation on Testnet, 28 December 2026](../qa/results/kleym-vesting-reconcile-2026-12-28/README.md)
  — parts claimed outside Kleym recorded from the ledger, and the link completed from its parts.
- [Split prize claims and reclaim on Testnet, 28 December 2026](../qa/results/kleym-vesting-claim-2026-12-28/README.md)
  — early claim refused, two claim rounds on one link, and a reclaim that returns only the unclaimed parts.
- [Varial Wallet desktop claims, 23 December 2026](../qa/results/kleym-varial-desktop-claims-2026-12-23/README.md)
  — funded claims for open, secret-code and specific-wallet links, refused cases, account switch, wrong network, and which email-verification evidence carries forward.
- [Vesting funding recheck on Testnet, 23 December 2026](../qa/results/kleym-vesting-recheck-2026-12-23/README.md)
  — tranche funding, refused early claims and the sponsored-reserve preview checked against the ledger.
- [Varial Wallet regression and polish, 5 November 2026](../qa/results/kleym-varial-polish-2026-11-05/README.md)
  — current compatibility findings, fixes and outstanding wallet/CI checks.
- [Comprehensive test plan v2](../qa/plans/kleym-comprehensive-v2-2026-10-26/README.md)
  — planned cases and scoped execution results, kept distinct.
- [Android Studio setup](android-qa.md) — reusable emulator and wallet-test limits.
- [Mainnet pilot requirements](mainnet-pilot.md) — remaining live-release gates.
- [Open-issue review](reviews/2026-10-26/issue-closure-review.md) — specific unfinished scope.
- [Development checkpoints](checkpoints/) — dated handoffs for continuing work.
- [Historical archive](archive/README.md) — early experiments and previous workflows.

Requirements and historical proof do not mean every feature is release-qualified.
The current application is an internally tested Testnet MVP; Mainnet is disabled.
