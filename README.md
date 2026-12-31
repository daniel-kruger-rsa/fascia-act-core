# @fascia/act-core

The rules of ACT, the Active Contribution Token: a community's own way of keeping track of what its
members do for one another. One ACT is one minute. All the accounts in a community always add up to zero.

This package makes, checks and replays the signed acts that move ACT. Phones, the ACT service and the
stewards who witness a ledger all run the same code, so nobody has to take the service's word for a
balance. It has no clock, no network and no storage, and it holds no keys.

**Status: 0.1.0, not released and not in use.** The rules may still change.

- [docs/RULES.md](docs/RULES.md): every act and every rule, for someone writing their own checker.
- [schemas/policy.json](schemas/policy.json): what a community's policy may say.
- [vectors/](vectors): a ledger that uses every kind of act, and acts that must be refused, with the code.
- [trials/sealed/](trials/sealed): a trial of amounts that the service could check and not read. Not part of the package.

Licensed under [Apache-2.0](LICENSE).

## Checking a community's ledger

```sh
node bin/act-replay.js export.json --key did:key:z...
```

It checks every signature, balance and limit from the first act, and that the ledger adds up to zero. Take
the key from the community's entry in Fascia Identity, not from the export. Without a checkpoint it cannot
tell that acts are missing from the end, and it says so.

## Using it

```js
import { applyEntry, createLedger, prepareAct, signAct } from "@fascia/act-core";

const state = createLedger({ communityId, communityKey });
for (const entry of entries) applyEntry(state, entry); // throws an ActError with a code; changes nothing if it does

const draft = prepareAct(state, { account, kind: "gift", amount: 30, at });
applyEntry(state, await signAct(signer, draft), { now });
```

| Function | For |
| --- | --- |
| `applyEntry`, `replay` | The service and witnesses: the whole ledger |
| `replayAccount`, `checkHoldFor` | A member's phone: its own account, and ACT set aside for it |
| `makeCheckpoint`, `proveAccount`, `checkProof` | One hash over the ledger, and the proof that an account is in it |
| `witness`, `countWitnesses` | Two stewards vouching for a checkpoint |
| `isTwoHistories` | Proof that one key signed two different acts for one place in an account |
| `publicEntry` | An act without its balance, for the other person |

`signer` is a phone's hardware key or passport-core's `softwareKey()`.

**A phone must keep the last act it signed until the service has answered.** If the service refuses it and the
phone signs another in its place, the new act has to name the refused one in `replaces`. Otherwise the two
together look like cheating.

## Working on it

```sh
npm ci
npm test
npm run vectors    # rewrites vectors/; a test fails if they no longer match the rules
npm run measure    # sizes and times on this machine
npm run simulate -- 125,47,42   # does ACT keep moving in communities of these sizes?
```
