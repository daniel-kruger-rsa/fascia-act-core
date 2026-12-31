import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ACT_KINDS, applyEntry, checkProof, makeCheckpoint, replay, sumOf } from "../src/index.js";
import { asText, makeVectors } from "../scripts/make-vectors.js";

const path = (f) => fileURLToPath(new URL(`../vectors/${f}`, import.meta.url));
const read = (f) => readFileSync(path(f), "utf8").replaceAll("\r\n", "\n");
const ledger = JSON.parse(read("ledger.json"));
const { cases } = JSON.parse(read("refused.json"));

test("the vectors are what the rules make today", async () => {
  for (const [name, v] of Object.entries(await makeVectors())) assert.equal(asText(v), read(name), name);
});

test("the ledger replays to what it says, and uses every kind of act", () => {
  const s = replay(ledger);
  const { expect } = ledger;
  assert.equal(sumOf(s), expect.sum);
  for (const [id, a] of Object.entries(expect.accounts)) for (const [k, v] of Object.entries(a)) assert.equal(s.accounts[id][k], v, `${id} ${k}`);
  assert.deepEqual(makeCheckpoint(s, { at: expect.checkpoint.at }), expect.checkpoint);
  assert.equal(checkProof(expect.checkpoint, expect.proof), true);
  assert.deepEqual([...new Set(ledger.entries.flatMap((e) => e.act?.kind ?? []))].sort(), [...ACT_KINDS].sort());
});

test("each refused act is refused, with its code", () => {
  for (const c of cases) {
    const s = replay({ ...ledger, entries: ledger.entries.slice(0, c.after) });
    assert.throws(() => applyEntry(s, c.entry), { code: c.code }, c.name);
  }
});

test("act-replay checks an export, and fails on a shortened or changed one", () => {
  const run = (args, input) => spawnSync(process.execPath, [fileURLToPath(new URL("../bin/act-replay.js", import.meta.url)), ...args], { encoding: "utf8", input });
  const exported = { communityId: ledger.communityId, communityKey: ledger.communityKey, entries: ledger.entries, checkpoint: ledger.expect.checkpoint };
  const good = run(["-"], JSON.stringify(exported));
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /adds up to zero/);
  const short = run(["-"], JSON.stringify({ ...exported, entries: exported.entries.slice(0, -1) }));
  assert.equal(short.status, 1);
  assert.match(short.stderr, /checkpoint/);
  const changed = structuredClone(exported);
  changed.entries[8].act.at += 1;
  const bad = run(["-"], JSON.stringify(changed));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /entry 9 .*signature_wrong/);
  assert.equal(run([]).status, 2);
  assert.equal(run(["-", "--key", "did:key:zother"], JSON.stringify(exported)).status, 1);
});
