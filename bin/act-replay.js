#!/usr/bin/env node
// Checks a community's exported ledger: act-replay <export.json | -> [--key did:key:...] [--accounts]
// The export is { communityId, communityKey, entries, checkpoint? }. Give --key with the community's key
// from Identity's register: a key taken from the export itself proves only that the file agrees with itself.
import { readFileSync } from "node:fs";
import { makeCheckpoint, replay, sumOf } from "../src/index.js";

const args = process.argv.slice(2);
const keyAt = args.indexOf("--key");
const key = keyAt >= 0 ? args.splice(keyAt, 2)[1] : null;
const accountsAt = args.indexOf("--accounts");
const list = accountsAt >= 0 && args.splice(accountsAt, 1).length > 0;
if (args.length !== 1 || (keyAt >= 0 && !key)) {
  console.error("usage: act-replay <export.json | -> [--key did:key:...] [--accounts]");
  process.exit(2);
}
const fail = (m) => {
  console.error(m);
  process.exit(1);
};
let data;
try {
  data = JSON.parse(readFileSync(args[0] === "-" ? 0 : args[0], "utf8"));
} catch (e) {
  fail(`cannot read the export: ${e.message}`);
}
if (key && key !== data.communityKey) fail("the export begins from another key than the one given");
let state;
try {
  state = replay(data);
} catch (e) {
  fail(`entry ${(e.index ?? -1) + 1} is refused: ${e.code ?? e.name}: ${e.message}`);
}
if (sumOf(state) !== 0) fail("the accounts do not add up to zero");
if (data.checkpoint) {
  const mine = makeCheckpoint(state, { at: data.checkpoint.at });
  for (const k of Object.keys(mine)) if (mine[k] !== data.checkpoint[k]) fail(`the checkpoint does not match: ${k}`);
}
const accounts = Object.entries(state.accounts);
if (list) for (const [id, a] of accounts) console.log([id, a.role, a.closed ? "closed" : "open", a.balance, a.held].join("\t"));
console.log(`${state.entries} entries, ${accounts.length} accounts: every act checked, and the ledger adds up to zero.`);
if (!data.checkpoint) console.log("No checkpoint was given, so acts missing from the end would not show.");
if (!key) console.log("The community's key came from the export. Compare it with Identity's register, or give --key.");
