import test from "node:test";
import assert from "node:assert/strict";
import { join, openPiece, pieceFor, restore, restoreFromOthers, split, whatIKnow } from "../recover.js";
import { witness } from "../ledger.js";
import { pay, refused, start } from "./world.js";

// Vusi has paid and been paid, has a hold that Gugu has claimed, one that nobody has, and a claim on Thabo's.
async function busy() {
  const w = await start("vusi", "gugu", "thabo", "sam");
  await pay(w.vusi, w.gugu, 100);
  await pay(w.thabo, w.vusi, 40, 60);
  w.h1 = await w.vusi.hold("gugu", 70);
  w.c1 = await w.gugu.claim(w.h1.entry, 50, 70);
  w.h2 = await w.vusi.hold("sam", 25);
  w.h3 = await w.thabo.hold("vusi", 30);
  w.c3 = await w.vusi.claim(w.h3.entry, 30);
  return w;
}
async function carriesOn(w, vusi) {
  assert.deepEqual([vusi.balance, vusi.held], [-60, 95]);
  assert.ok(vusi.agrees());
  const r3 = await w.thabo.release(w.c3.entry, 30);
  await vusi.receive([r3.entry]);
  assert.equal(vusi.balance, -30);
  assert.ok(vusi.agrees());
}

test("any two of three people give the seed back, and one alone learns nothing", async () => {
  const w = await busy();
  const pieces = split(w.vusi.seed, 2, 3), helpers = [w.gugu, w.thabo, w.sam];
  const kept = pieces.map((p, i) => pieceFor(helpers[i].box, p));
  assert.throws(() => openPiece(w.gugu, kept[1]));
  const open = kept.map((k, i) => openPiece(helpers[i], k));
  for (const two of [[0, 1], [0, 2], [1, 2]]) assert.deepEqual(join(two.map((i) => open[i])), w.vusi.seed);
  assert.notDeepEqual(join([open[0]]), w.vusi.seed);
  await assert.rejects(() => restore("vusi", w.register, join([open[0]]), w.sam));
});
test("a lost phone comes back with its balance, its holds and its claims, and the old one is shut out", async () => {
  const w = await busy();
  const old = w.vusi, vusi = await restore("vusi", w.register, old.seed, w.sam);
  await carriesOn(w, vusi);
  await refused("key_wrong", () => old.hold("sam", 1));
  await refused("signature_wrong", () => vusi.send("rekey", { key: vusi.signer.did, box: vusi.box, restored_by: "vusi", memo: "x" }, undefined, vusi)); // nobody restores themselves
  const r1 = await vusi.release(w.c1.entry, 50); // its note was sealed to the old phone
  await w.gugu.receive([r1.entry]);
  assert.equal(vusi.balance, -80);
  const h = await w.gugu.hold("vusi", 10);
  assert.throws(() => old.read(h.entry.act.note, h.entry.act.max), /note_wrong/); // and reads nothing new
  const c = await vusi.claim(h.entry, 10);
  const again = await restore("vusi", w.register, vusi.seed, w.sam); // lost a second time
  await again.receive([(await w.gugu.release(c.entry, 10)).entry]);
  assert.equal(again.balance, -70);
  assert.ok(again.agrees() && w.register.addsUp() && witness(w.register.log));
});
test("with the seed gone too, everyone Vusi dealt with can rebuild the balance together, and not without one of them", async () => {
  const w = await busy();
  const [g, t, m] = [w.gugu, w.thabo, w.sam].map((x) => whatIKnow(x, "vusi"));
  await assert.rejects(() => restoreFromOthers("vusi", w.register, { ...g, ...m }, w.sam), /missing/);
  const wrong = structuredClone(t);
  Object.values(wrong)[0].v += 5;
  Object.values(wrong)[1].v += 5;
  await assert.rejects(() => restoreFromOthers("vusi", w.register, { ...g, ...wrong, ...m }, w.sam), /does not match/);
  await carriesOn(w, await restoreFromOthers("vusi", w.register, { ...g, ...t, ...m }, w.sam));
});
