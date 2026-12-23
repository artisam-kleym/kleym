# Varial Wallet desktop claims on Testnet (Week 1: #150, #151)

- Runs: 2026-12-23, Varial Wallet desktop, hosted Testnet app (https://kleym-testnet.up.railway.app). Recordings are kept by the lead developer, not in the repository.
- Each campaign: 1 link, 1 USDC (official Testnet USDC, issuer `GBBD…LLA5`), 1-day expiry, deposit paid by Kleym.
- Checked on Horizon on 2026-12-24: every transaction below succeeded, and each claim spent the balance its own funding created. Details in `horizon.json`.

| Policy (wizard label) | Refused first | Funding | Claim | Build |
|---|---|---|---|---|
| Anyone with the link | wrong network | [199473d3…](https://stellar.expert/explorer/testnet/tx/199473d339356eb0e9d1ee26c06644e87cbbe54b13162f4cebecf393437b3694) | [30b4db13…](https://stellar.expert/explorer/testnet/tx/30b4db134f2be633fd2d2e5098dc7e17e20b850e2c232f27de0bed1284d612d6) | bbd364d |
| Link plus a secret code | wrong code | [29baf3d9…](https://stellar.expert/explorer/testnet/tx/29baf3d95de4c1461e85580efde88c1b71d1061d70e9136a21715c0bdcb38fae) | [3641a208…](https://stellar.expert/explorer/testnet/tx/3641a20870659dbe1b90736d540013a3fe905e0bda848eb54a164885907ee48f) | 10989f4 |
| Only a specific wallet | wrong wallet | [48012ded…](https://stellar.expert/explorer/testnet/tx/48012ded86640291618078805972234a8735f70419af42ab8d7a62f8c97cc1e6) | [81d01c47…](https://stellar.expert/explorer/testnet/tx/81d01c477f8f836748930b63f93a636e0e9d581b2a90224c860c661c199ab1e2) | 10989f4 |

## What the ledger shows
- **Funding (all three):** the sponsor opens `begin_sponsoring_future_reserves` for the organizer, the organizer creates one claimable balance of 1 USDC, and the sponsor pays the fee and the reserve. Two claimants: the claim key (or the assigned wallet) before expiry, and the organizer after expiry.
- **Open and secret-code claims:** the claim key claims the balance, pays 1 USDC to the connected Varial account, removes its trustline and merges into that account. The sponsor pays the fee.
- **Specific-wallet claim:** the assigned wallet claims the balance directly in one operation; the sponsor pays the fee.
- The refused attempts were stopped in the app before anything was submitted, so they have no hashes.

## Wallet behaviour (#151)
- **Account switch:** the destination changed to the new account before Claim; the pay page also followed the switch.
- **Wrong network:** failed on 10989f4 (Varial on Mainnet hid the address, no warning, Claim stayed enabled; nothing was prepared). Fixed in #172 and passed on bbd364d: the wrong-network message appeared and Claim was disabled.

## Wallet identifiers (#150)
- Desktop: the Varial extension connected and supplied the destination for all three claims above, and signed the specific-wallet claim.
- Android (Varial v1.32.30, real phone): tapping Connect opened Varial and the connection worked. No claim was made there; Android claim runs are Week 3.

## Not run
- The optional vesting campaign through the hosted wizard. Vesting funding is covered by `../kleym-vesting-recheck-2026-12-23/`.
