# Trial: sealed amounts

**A trial, not for use.** No cryptographer has reviewed it. It is not part of the package and changes nothing in it.

The question: can balances live only in each member's wallet, while a register still stops double spending and going past the limit?

## Answer

Yes, with native code on the phone. In the app's JavaScript it is far too slow.

| Measured 31 December 2026 | JavaScript (the app's Hermes engine) | Native (Rust `bulletproofs` 5.0.0) |
| --- | --- | --- |
| Make one proof (two amounts, 32 bits) | 7,050 to 7,200 ms | 14 ms |
| Check one proof | 900 to 1,000 ms | 2 ms |
| Check one P-256 signature | 57 ms | not measured |

On a Samsung Galaxy S21 Ultra (SM-G998B, Android 15), two complete runs, medians. This was a top model in 2021; expect a cheap phone to be slower. An Android emulator on a PC gave 6,200 to 13,300 ms and 7.6 ms for making a proof.

| | Sealed | `fascia-act/1` |
| --- | --- | --- |
| One payment, four acts | 3.9 KB | about 3.0 KB |
| Proof | 672 bytes, one in the hold and one in the release | none |

The sealed figure is for the trial's smaller acts, which leave out some fields, so a full version would be larger.

## How it works

- An amount is sealed as a Pedersen commitment on ristretto255. Sealed amounts can be added and subtracted unread.
- A hold carries a proof that the amount is not below zero and that the payer stays within the limit. A release carries a proof that no more is taken than was held.
- What leaves one account is the same sealed amount that enters the other, so the books add up by construction, and anyone can check it.
- Each phone seals the amount for the other person too, and each checks it before signing.
- The register keeps each member's encrypted memos, so a new phone needs only a 32-byte seed.

## What is still visible to the register

- Which account numbers deal with each other, and when.
- The shared account, whole: what it covers, and for which account. Being covered shows that a member was at their limit.
- **The agreed minutes, through Offers and Needs.** That service stores them with the engagement. If an ACT hold names the engagement, whoever runs both can join them. The trial leaves the engagement out, so its register cannot check that the help was confirmed.

## Getting a wallet back

| Lost | What works | Tested |
| --- | --- | --- |
| The phone | The seed, split among three people the member chose; any two give it back. A steward signs too, as today | Yes, also when lost twice and with payments under way |
| The phone and the seed | Everyone the member dealt with hands over their part. One missing and it fails | Yes |
| Both, and someone will not help | Nothing. The balance cannot be read by anyone | |

The new phone gets a new seed, so the old one can read nothing that comes later. Any two of the three helpers could together read the member's history.

## Not solved here

- **A levy, and a steward's release:** left out. A steward would need the amount from the giver.
- **Leavers and higher limits:** the member shows the balance and cannot show a false one. If they refuse, or are gone, the community cannot learn what they owe or write it off as a number.
- **Rates and price caps:** the register no longer sees them. The two phones can check them.
- **Totals** such as ACT in circulation cannot be counted without members reporting.
- Allowances, expiry, dates and the policy.

## Checks

24 tests, among them altered apps, copied wallets, proofs moved between acts, a witness who can read nothing, and two random series of 20 payments beside a plain ledger. 17 checks were removed one at a time (one by itself after its test was corrected) and all were noticed.

`sealed.js` was written for this trial and has its own format, so the Rust library has not cross-checked it. A real version should use the library.

## Running it

`npm install` here and in the package, then `npm test` and `npm run measure`. On a phone with USB debugging: `phone/build.sh` and `phone/native/build.sh` in WSL once, then `phone/run.sh bench.js` in Git Bash. It installs nothing on the phone and removes its files.
