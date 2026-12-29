# Varial Wallet runs for Week 2 on Testnet, 29 December 2026 (#160 to #163)

These are wallet-UI runs of the four Week 2 features, made by the lead developer with
Varial Wallet desktop on the hosted Testnet app
(https://kleym-testnet.up.railway.app). The scripted runs of the same features are in
[`../kleym-week-2-final-build-2026-12-29/`](../kleym-week-2-final-build-2026-12-29/README.md).

- Every campaign has one link and pays official Testnet USDC. Kleym pays the network fee
  and the reserve.
- All 15 transactions below were read again on Horizon on 29 December 2026, and all succeeded.
- Times are UTC. Recordings are kept by the lead developer. Claim links, codes and wallet
  phrases are not in this repository.

## 1. Split prize with a part taken back (#160, #161)

1 USDC in four parts of 0.25 USDC, with a one-hour deadline.

| Step | Time | Result |
|---|---|---|
| Paid in one approval | 04:35 | [aa2362f4…](https://stellar.expert/explorer/testnet/tx/aa2362f4001b6a11f08d16bcdbcd20466ad0d6b0284ff5649b34d717b4e08d29) |
| Part 1 claimed | 04:41 | [bbdcd84e…](https://stellar.expert/explorer/testnet/tx/bbdcd84ea826e9c2782bf2ec375ffe10cdd55ea2c130385626bf754df9efd0a6) |
| Opened again before part 2 unlocked | | Claim unavailable; the page gave the next unlock time |
| Part 2 claimed | 04:52 | [a46b412a…](https://stellar.expert/explorer/testnet/tx/a46b412a0c6ed38ecdc29250ae95b51b9e47742387b14fdd961c211b1b4d0252) |
| Part 3 claimed | 05:02 | [b4225bbe…](https://stellar.expert/explorer/testnet/tx/b4225bbe3bf09089634c01464d3aa58b35e5cd8dbd79545a8457a391bdac337a) |
| Part 4 taken back after the deadline | 06:34 | [2dba6118…](https://stellar.expert/explorer/testnet/tx/2dba6118ad3856a5c507a4d7e88a7a545ac0dc5883ece36e03e11699c997622c): 0.25 USDC returned; parts 1 to 3 stay claimed |

## 2. Split prize at the planned amount (#160)

400 USDC in four parts of 100 USDC, about one hour apart.

| Step | Time | Result |
|---|---|---|
| Paid in one approval | 05:18 | [c051af50…](https://stellar.expert/explorer/testnet/tx/c051af50f665b2f8798d815e11402197284927af9654b59d3b69d86bc4e0c0d3) |
| Part 1 claimed | 05:20 | [2113c42a…](https://stellar.expert/explorer/testnet/tx/2113c42a9cae0a550b17f009be031be1ac2f4c93e010c65ef3524e76237c500f) |
| Opened again before part 2 unlocked | | Claim unavailable; the page gave the next unlock time |
| Part 2 claimed | 06:22 | [a7c91acd…](https://stellar.expert/explorer/testnet/tx/a7c91acdcbf5b9db9260fdb5d6855aeb75d59aeee56c1aa2cb580f7384ae3be8) |
| Part 3 claimed | 07:24 | [38aeebd3…](https://stellar.expert/explorer/testnet/tx/38aeebd39dd2ab50fec5b910434efa0df0c9532c1f6fe6e537e3340dac4804ef) |
| Part 4 claimed | 08:21 | [70813348…](https://stellar.expert/explorer/testnet/tx/70813348ddb95db09093422cd1bc22705b58cd9d189cecbb103e7046f7fddfb6): 400 USDC paid in full |

## 3. Secret-code link at the planned amount

25 USDC, link plus a secret code.

| Step | Time | Result |
|---|---|---|
| Paid | 06:39 | [f7ff851d…](https://stellar.expert/explorer/testnet/tx/f7ff851dacab0f2f45d12417bb8f26b612ccdf0a3c80b7454424cd1f0ff187f7) |
| Wrong codes entered | | Refused; nothing was sent |
| Right code entered and claimed | 06:43 | [a5bec9a9…](https://stellar.expert/explorer/testnet/tx/a5bec9a92fa3caf56f1b2c08503d42a57a56715b8e395a353fe45ebb6555c6cc) |

## 4. Claim to a typed address (#163)

1 USDC, claimed with no wallet connected.

| Step | Time | Result |
|---|---|---|
| Paid | 05:07 | [72e5f5ff…](https://stellar.expert/explorer/testnet/tx/72e5f5ffe83475d08c4589f141eb6fa0594327eb3145d98b7dee60e609d9f861) |
| Address with no USDC trustline | | Refused with the reason; the prize stayed claimable |
| Address that holds the trustline | 05:10 | [990b2dff…](https://stellar.expert/explorer/testnet/tx/990b2dff77c6c3c091d7a7c398c656c60ad60357239c38c9e0baf0213b55bd59) |

## 5. Week 1 split prize

The 1 USDC prize funded on 24 December in four parts (`fe09e563…`).

| Step | Time | Result |
|---|---|---|
| Parts 1 to 3 claimed together | 04:12 | [c263a39c…](https://stellar.expert/explorer/testnet/tx/c263a39c9c07c56b1b1f6e151790ccbe2045fd33f40c2a3eee43bd12acfd57fc) |
| Part 4 | | Not claimed at the time of writing. It unlocks on 30 December at 01:00 |

## Found and fixed during the runs

- After the deadline, a split prize with an unclaimed part was shown as "All claimed", and
  **Get it back** was hidden. Fixed the same day; the take-back in run 1 was made on the
  fixed build.
- History, the CSV export, reminder emails and the single-link view showed the whole prize
  after only some parts were claimed. They now show what was claimed.
- Adding a part now shares the percentages evenly, always to 100%.

## Not covered here

- Reconciliation (#162) runs in the background and has no wallet screen. See the scripted run.
- Android claims and email-verified claims are planned for Week 3.
