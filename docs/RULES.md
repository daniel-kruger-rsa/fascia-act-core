# The rules, `fascia-act/1`

What a ledger is, and when an act is refused. The code in `src/` follows this, and the vectors test it.

## Conventions

As in `@fascia/passport-core`: canonical JSON (RFC 8785) with whole numbers only, SHA-256, base64url without
padding, Unix seconds, `did:key` for Ed25519 or P-256, and low-s P-256 signatures of 64 bytes. A hash is written
`sha256-` and 43 characters.

## A ledger

A ledger is a list of entries, in the order the service accepted them. It starts from the community's id and the
key the register shows for it. An entry is a published policy or an act:

- **Policy:** `{ policy, at, sig }`, signed by the community's key over `{ community_id, kind: "policy-profile", hash, at }`, as Identity publishes it.
- **Act:** `{ act, key, sig, opened, cosign? }`. `sig` is over the canonical bytes of `act`. `opened` goes to the service and the witnesses only.

Every act has `v`, `community_id`, `account`, `kind`, `seq` (from 1), `prev` (the hash of the account's previous act, or null), `policy` (the hash of the one in force at `at`), `at` and `ledger`. A field that is not listed here is refused.

**The ledger in every act.** `ledger` is the hash of `{ salt, balance, held, limit }` as they stand after the act. Whoever has `opened` recomputes and compares them. Salts are 16 random bytes.

## The acts

| Kind | Fields | Signed by |
| --- | --- | --- |
| `open` | `role` (`member`, `shared`); `card` for a member, a salted hash | The new account's key; the community's key for `shared` |
| `rekey` | `new_key`; `restored_by` after a loss | The old key, and `cosign` by the new one. After a loss: the new key, and `cosign` by the steward |
| `hold` | `to`, `engagement_id`, `terms`, `max`, `cover`, `expires_at` | The receiver of the help or goods |
| `cancel` | `hold` | Either side; the receiver only until it is claimed |
| `claim` | `hold`, `amount`; `minutes` for time | The giver |
| `release` | `hold`, `claim`, `amount` | The receiver; or an appointed steward who is on neither side |
| `receipt` | `names`: up to 200 hashes | The account |
| `allowance` | `amount`, `expires_at` | A steward, for the shared account |
| `gift` | `amount` | A member |
| `appoint` | `stewards`: the whole list | The community's key |
| `limit` | `target`, `limit`, `until` | A steward, never for themselves |
| `close` | `target` when the community closes it | The member, or the community's key |

For the shared account a steward signs `allowance`, `claim`, `cancel` and `receipt`, with their own account's key, and `by` names their account. Any act may carry `replaces` (see [Two histories](#two-histories)).

**`terms`** is `{ type: "time", minutes, rate }`, `{ type: "job", amount }` or `{ type: "goods", price }`. The rate or job amount must be one the policy has. The category is not in the act, so that witnesses do not learn what help someone needed. The service checks it against the engagement.

**Amounts.** Time is minutes × rate ÷ 60. The levy is amount × `levy_bp` ÷ 10,000. Both go to the nearest whole ACT, halves up. `max` is the amount and its levy.

## What moves

| Act | The signer's own account | Waiting for others |
| --- | --- | --- |
| `hold` | Held goes up by `max`, less what is covered | |
| `release` by the receiver | Balance goes down by the amount and levy, less what is covered; the whole hold is freed | Giver: the amount. Shared: the levy, less what it covered |
| `release` by a steward | Nothing | The same, and the receiver's side waits for the receiver |
| `cancel` | The receiver: the hold is freed | By the giver: the receiver's hold is freed |
| `receipt` | Whatever the named acts did | |
| `gift` | Down by the amount | Shared: up by it |
| `allowance` | Shared: held goes up by the amount | |
| `close` | By the member: to zero. By the community: the shared account takes the balance and what is waiting | Shared: what the member had |

**Waiting comes first.** While anything waits for an account, it can sign only `receipt` and `rekey`. Each item is received once.

**Dates.** An unclaimed hold ends at `expires_at`, by the `at` of whoever acts on it, and its holder names it in a receipt. A claimed hold does not end by itself. An allowance ends the same way: what is unused is freed, and what is promised to a hold stays until that hold is done. An account's acts never go back in time. The service also refuses an act not dated within ten minutes of now.

## Limits

- **A hold** is refused if the balance less what is held would pass the limit. Being below a lowered limit is no breach, but there is no going further.
- **Covering.** A hold may name an allowance for exactly what is short, no more. The receiver's own part is spent first. One member is covered for at most `cover_per_quarter` in 90 days, counting what was used and what is promised. `cover` is always present and always hashed, so the giver cannot tell.
- **The shared account** may go below zero by `shared.limit`, or 120 for each open member's account if that is less. It cannot sign a hold in this version.
- **A gift** comes from what a member has, never from their limit.
- **Before the first hold** a community needs its shared account and two appointed stewards.

## Keys

- One key belongs to one account, for good.
- **After a restore** the account can `claim`, `receive`, `cancel` and `rekey`. It can pay after 7 days. Until then the key from before the restore can take the account back with a `rekey`, even if the new one has moved again.
- A steward whose own account is being restored signs nothing for others meanwhile.

## Policy

The first may start at once. Each later one takes effect at least 14 days after it was signed, and after the one before it. A hold keeps the levy it was made under. With `active: false` there are no new accounts, holds or allowances, and the rest goes on.

## Two histories

Two different acts by the same key, for the same account and `seq`, are proof of cheating, unless one names the other in `replaces`. An honest phone signs twice for one place when the service refused the first, for instance because ACT had arrived in the meantime. It says so, and the pair proves nothing. Two stewards who sign for the shared account at the same moment use different keys, so that is no proof either.

## Checkpoints

`{ v, community_id, at, entries, accounts, log, root }`. `log` is a running hash over the entries in order: it starts as the hash of `{ v: "fascia-act/1/log" }` and becomes the hash of `{ prev, entry }`, where `entry` is the act's hash, or the hash of `{ policy, at }`. `root` is a tree over the accounts in order of their id: a leaf is SHA-256 of the byte 0 and the canonical bytes of `{ account, seq, head }`, a node SHA-256 of the byte 1 and its two children, and an odd one out moves up unchanged.

A witness replays the new entries, compares every field, and signs `{ v: "fascia-act-witness/1", checkpoint, account, at }`. Only appointed stewards count, each once.

## What a replay cannot tell

- That the help happened, or that the engagement exists and is confirmed.
- That the rate fits the category, or that goods are not barred.
- That an account belongs to a real member, or that one person has only one.
- That the service showed everyone the same ledger, unless the checkpoints are compared.

## Codes

`account_closed`, `account_exists`, `account_unknown`, `account_waiting`, `act_malformed`, `act_missing`, `act_off`, `amount_wrong`, `chain_behind`, `checkpoint_wrong`, `cover_unavailable`, `cover_wrong`, `gift_too_large`, `goods_closed`, `hold_claimed`, `hold_ended`, `hold_exists`, `hold_unknown`, `holds_open`, `key_wrong`, `kind_unknown`, `ledger_wrong`, `limit_wrong`, `not_claimed`, `not_shared`, `not_steward`, `not_yours`, `opened_wrong`, `over_cap`, `over_limit`, `own_payment`, `owes`, `policy_invalid`, `policy_wrong`, `rate_wrong`, `receipt_first`, `receipt_wrong`, `repeat`, `shared_cannot_pay`, `shared_missing`, `shared_over_limit`, `signature_wrong`, `stewards_missing`, `time_wrong`, `two_histories`, `wrong_community`.
