import test from "node:test";
import assert from "node:assert/strict";
import { b64url, canonicalBytes } from "@fascia/passport-core";
import * as s from "../sealed.js";
import { BITS, Wallet, sealTo, toSelf, witness } from "../ledger.js";
import { pay, refused, start } from "./world.js";
const enc = (b) => b64url.encode(b);

test("a payment moves the amount, both wallets agree with the register, and it adds up", async () => {
  const w = await start("vusi", "gugu");
  await pay(w.vusi, w.gugu, 90, 120);
  assert.deepEqual([w.vusi.balance, w.gugu.balance, w.vusi.held], [-90, 90, 0]);
  assert.ok(w.vusi.agrees() && w.gugu.agrees() && w.register.addsUp());
});
test("the register's whole state and log give no amount away", async () => {
  const shape = async (v, max) => {
    const w = await start("vusi", "gugu");
    await pay(w.vusi, w.gugu, v, max);
    const text = JSON.stringify(w.register.log);
    for (const e of w.register.log) for (const x of Object.values(e.act)) if (typeof x === "number") assert.ok(x <= 5, "only seq, cover and used are numbers");
    return text.length;
  };
  assert.equal(await shape(7, 9), await shape(431, 599)); // the size does not tell either
});
test("nobody can go past the limit, not even with an altered app", async () => {
  const w = await start("vusi", "gugu");
  await pay(w.vusi, w.gugu, 600);
  assert.equal(w.vusi.free, 0);
  const r = s.randomScalar(), o = { v: 50, r };
  const cheat = (value) => w.vusi.send("hold", { to: "gugu", cover: 0, max: enc(s.commit(50, r).toBytes()), memo: "x", note: "x" }, (act, ctx) => {
    act.proof = enc(s.prove([{ v: 50n, r }, { v: value, r: s.addScalars(w.vusi.book.bal.r, -r) }], BITS, ctx));
  });
  await refused("proof_wrong", () => cheat(-50n)); // the truth, which is out of range
  await refused("proof_wrong", () => cheat(550n)); // a lie
  void o;
});
test("a hold or a payment below zero is refused", async () => {
  const w = await start("vusi", "gugu");
  const r = s.randomScalar();
  await refused("proof_wrong", () => w.vusi.send("hold", { to: "gugu", cover: 0, max: enc(s.commit(s.field.create(-100n), r).toBytes()), memo: "x", note: "x" }, (act, ctx) => {
    act.proof = enc(s.prove([{ v: -100n, r }, { v: 700n, r: s.addScalars(-r) }], BITS, ctx));
  }));
});
test("an old copy of a wallet cannot spend again", async () => {
  const w = await start("vusi", "gugu", "thabo");
  const copy = Object.assign(Object.create(Object.getPrototypeOf(w.vusi)), w.vusi, { book: structuredClone(w.vusi.book), register: { accounts: structuredClone({ vusi: { seq: 1, head: w.register.accounts.vusi.head }, thabo: { box: w.thabo.box } }), apply: (e) => w.register.apply(e) } });
  await pay(w.vusi, w.gugu, 600);
  await refused("chain_behind", () => copy.hold("thabo", 600));
  const again = Object.assign(Object.create(Object.getPrototypeOf(w.vusi)), copy, { register: w.register });
  await refused("proof_wrong", () => again.hold("thabo", 600)); // in the right place, but the old balance
});
test("a proof cannot be moved to another act", async () => {
  const w = await start("vusi", "gugu");
  const h = await w.vusi.hold("gugu", 60);
  await refused("proof_wrong", () => w.vusi.send("hold", { ...pick(h.entry.act, ["to", "cover", "max", "memo", "note"]) }, (act) => { act.proof = h.entry.act.proof; }));
});
const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
test("the giver sees at once when the sealed note does not match, or is too little", async () => {
  const w = await start("vusi", "gugu");
  const h = await w.vusi.hold("gugu", 60);
  await refused("amount_wrong", () => w.gugu.claim(h.entry, 60, 90));
  const act = { ...h.entry.act, note: sealTo(w.gugu.box, new Uint8Array(40)) };
  await refused("note_wrong", () => w.gugu.claim({ act }, 60));
});
test("the receiver pays only what they agreed to, and only what is held", async () => {
  const w = await start("vusi", "gugu");
  const h = await w.vusi.hold("gugu", 60);
  const o = { v: 500, r: s.randomScalar() }, bytes = new Uint8Array(40);
  new DataView(bytes.buffer).setBigInt64(0, 500n);
  bytes.set(s.scalarBytes(o.r), 8);
  const c = await w.gugu.send("claim", { hold: h.hash, amount: enc(s.commit(500, o.r).toBytes()), memo: toSelf(w.gugu.seed, bytes), note: sealTo(w.vusi.box, bytes) });
  await refused("amount_wrong", () => w.vusi.release(c.entry, 60));
  await assert.rejects(() => w.vusi.release(c.entry, 500), /cover_wrong/);
});
test("the shared account covers exactly what is short, and the unused part comes back", async () => {
  const w = await start("vusi", "gugu");
  await pay(w.vusi, w.gugu, 560);
  const { h } = await pay(w.vusi, w.gugu, 100);
  assert.equal(h.entry.act.cover, 60);
  assert.deepEqual([w.vusi.balance, w.register.shared, w.gugu.balance], [-600, -60, 660]);
  await pay(w.vusi, w.gugu, 20, 50); // all of it covered, 20 used
  assert.deepEqual([w.register.shared, w.register.covered.vusi, w.register.promised], [-80, 80, 0]);
  assert.ok(w.vusi.agrees() && w.register.addsUp());
});
test("a member cannot ask the shared account for more than is short, or pay with it first", async () => {
  const w = await start("vusi", "gugu");
  const r = s.randomScalar();
  await refused("proof_wrong", () => w.vusi.send("hold", { to: "gugu", cover: 100, max: enc(s.commit(100, r).toBytes()), memo: "x", note: "x" }, (act, ctx) => {
    act.zero = enc(s.proveZero(0n, ctx));
    act.proof = enc(s.proveRange([{ v: 100, r }, { v: 0, r }], BITS, ctx));
  }));
  await pay(w.vusi, w.gugu, 560);
  const h = await w.vusi.hold("gugu", 100), c = await w.gugu.claim(h.entry, 30, 100);
  const a = w.gugu.book.claims[c.hash];
  await refused("proof_wrong", () => w.vusi.send("release", { hold: h.hash, claim: c.hash, used: 30 }, (act, ctx) => { act.zero = enc(s.proveZero(s.addScalars(a.r, -w.vusi.book.holds[h.hash].r), ctx)); }));
});
test("a gift comes from what a member has, never from the limit", async () => {
  const w = await start("vusi", "gugu");
  await pay(w.vusi, w.gugu, 60);
  await w.gugu.gift(60);
  assert.equal(w.register.shared, 60);
  await assert.rejects(() => w.gugu.gift(1), /not in range/);
  await refused("proof_wrong", () => w.gugu.send("gift", { amount: 1 }, (act, ctx) => { act.proof = enc(s.prove([{ v: -1n, r: w.gugu.book.bal.r }], BITS, ctx)); }));
  assert.ok(w.gugu.agrees() && w.register.addsUp());
});
test("a member who leaves can show the balance and cannot show another", async () => {
  const w = await start("vusi", "gugu");
  await pay(w.vusi, w.gugu, 60);
  const { r } = w.vusi.book.bal;
  assert.ok(w.register.shows("vusi", { v: -60, r }));
  assert.ok(!w.register.shows("vusi", { v: 0, r }));
});
test("a witness who can read nothing finds a changed, a false and a missing act", async () => {
  const w = await start("vusi", "gugu");
  await pay(w.vusi, w.gugu, 60);
  await pay(w.gugu, w.vusi, 30);
  assert.ok(witness(w.register.log).addsUp());
  const change = (i, f) => { const log = structuredClone(w.register.log); f(log, log[i]); return () => witness(log); };
  const at = (kind) => w.register.log.findIndex((e) => e.act.kind === kind);
  await refused("signature_wrong", async () => change(at("claim"), (_, e) => { e.act.amount = enc(s.commit(600, 0n).toBytes()); })());
  await refused("receipt_wrong", async () => change(at("release"), (log) => log.splice(at("release"), 1))());
  const i = at("hold"), log = structuredClone(w.register.log.slice(0, i + 1));
  const bytes = b64url.decode(log[i].act.proof);
  bytes[130] ^= 1;
  log[i].act.proof = enc(bytes);
  log[i].sig = enc(await w.vusi.signer.sign(canonicalBytes(log[i].act))); // signed by the member, but false
  await refused("proof_wrong", async () => witness(log));
});
