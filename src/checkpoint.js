// A checkpoint fixes the whole ledger in one hash, so cutting acts off the end is noticed: a tree over
// the latest act of every account (each phone can check its own is in it), and the running hash of the
// log (a witness checks that nothing before it changed or moved).
import { b64url, canonicalBytes, concatBytes, sha256, verifySignature } from "@fascia/passport-core";
import { refuse } from "./errors.js";
import { hashOf } from "./act.js";
import { sumOf } from "./ledger.js";

export const CHECKPOINT = "fascia-act-checkpoint/1";
export const WITNESS = "fascia-act-witness/1";
const SKEW = 600;

const leaf = (account, seq, head) => sha256(concatBytes(Uint8Array.of(0), canonicalBytes({ account, seq, head })));
const node = (l, r) => sha256(concatBytes(Uint8Array.of(1), l, r));
const leaves = (state) => Object.keys(state.accounts).sort().map((id) => [id, leaf(id, state.accounts[id].seq, state.accounts[id].head)]);

// An odd one out moves up unchanged.
const up = (row) => row.reduce((out, x, i) => (i % 2 ? out : [...out, i + 1 < row.length ? node(x, row[i + 1]) : x]), []);

export function makeCheckpoint(state, { at }) {
  if (sumOf(state) !== 0) refuse("ledger_wrong", "the accounts do not add up to zero");
  let row = leaves(state).map(([, l]) => l);
  while (row.length > 1) row = up(row);
  return { v: CHECKPOINT, community_id: state.community_id, at, entries: state.entries, accounts: Object.keys(state.accounts).length, log: state.log, root: row.length ? b64url.encode(row[0]) : null };
}

export function proveAccount(state, account) {
  const all = leaves(state);
  let i = all.findIndex(([id]) => id === account);
  if (i < 0) refuse("account_unknown", "no such account");
  const path = [];
  for (let row = all.map(([, l]) => l); row.length > 1; row = up(row), i >>= 1) {
    const other = i % 2 ? i - 1 : i + 1;
    if (other < row.length) path.push({ side: i % 2 ? "left" : "right", hash: b64url.encode(row[other]) });
  }
  return { account, seq: state.accounts[account].seq, head: state.accounts[account].head, path };
}

export function checkProof(checkpoint, { account, seq, head, path }) {
  try {
    let h = leaf(account, seq, head);
    for (const p of path) h = p.side === "left" ? node(b64url.decode(p.hash), h) : node(h, b64url.decode(p.hash));
    return b64url.encode(h) === checkpoint.root;
  } catch {
    return false;
  }
}

const statement = (checkpoint, account, at) => ({ v: WITNESS, checkpoint: hashOf(checkpoint), account, at });

// A witness signs only what their own replay reaches. state: the witness's own, after the new acts.
export async function witness(signer, state, checkpoint, { account, at }) {
  const mine = makeCheckpoint(state, { at: checkpoint.at });
  for (const k of Object.keys(mine)) if (mine[k] !== checkpoint[k]) refuse("checkpoint_wrong", `the checkpoint's ${k} is not what the acts give`, { field: k });
  if (Object.keys(checkpoint).length !== Object.keys(mine).length) refuse("checkpoint_wrong", "the checkpoint has fields of its own");
  if (state.latest_at > checkpoint.at + SKEW) refuse("checkpoint_wrong", "an act is dated after the checkpoint");
  const s = statement(checkpoint, account, at);
  return { account, at, key: signer.did, sig: b64url.encode(await signer.sign(canonicalBytes(s))) };
}

// How many different appointed stewards have signed it, by the keys and appointments in `state`.
export function countWitnesses(state, checkpoint, signatures) {
  const good = new Set();
  for (const w of signatures) {
    if (!state.stewards.includes(w.account) || state.accounts[w.account].key !== w.key) continue;
    try {
      if (verifySignature(w.key, canonicalBytes(statement(checkpoint, w.account, w.at)), b64url.decode(w.sig))) good.add(w.account);
    } catch {
      continue;
    }
  }
  return good.size;
}
