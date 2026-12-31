import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY, actHash, applyEntry, checkEntry, checkHoldFor, hashOf, isTwoHistories, prepareAct, publicEntry, signAct, sumOf } from "../src/index.js";
import { POLICY, World, idFor, keyFor, refused, world } from "./world.js";

const no = (w, code, fn) => refused(assert, w, code, fn);

test("hold, claim, release, receipt: two hours move once, and each side signs its own", async () => {
  const w = await world("pay");
  const h = await w.hold("vusi", "gugu", 120);
  assert.deepEqual([w.bal("vusi"), w.a("vusi").held], [0, 120]);
  const c = await w.claim("gugu", h);
  await w.release("vusi", h, c);
  assert.deepEqual([w.bal("vusi"), w.a("vusi").held, w.bal("gugu")], [-120, 0, 0]);
  assert.equal(sumOf(w.state), 0, "what is arriving counts");
  await w.receive("gugu");
  assert.equal(w.bal("gugu"), 120);
  assert.equal(sumOf(w.state), 0);
});

test("less than agreed may be claimed and released, never more", async () => {
  const w = await world("less");
  const h = await w.hold("vusi", "gugu", 120);
  await no(w, "amount_wrong", () => w.claim("gugu", h, 121));
  await no(w, "amount_wrong", () => w.claim("gugu", h, 60, { amount: 90 }));
  const c = await w.claim("gugu", h, 90);
  await no(w, "amount_wrong", () => w.release("vusi", h, c, 91));
  await no(w, "amount_wrong", () => w.release("vusi", h, c, 0));
  await w.release("vusi", h, c, 75);
  await w.receive("gugu");
  assert.deepEqual([w.bal("vusi"), w.a("vusi").held, w.bal("gugu")], [-75, 0, 75]);
});

test("nothing moves without a claim, twice, or by a stranger", async () => {
  const w = await world("strict", ["vusi", "gugu", "zola"]);
  const h = await w.hold("vusi", "gugu", 60);
  await no(w, "hold_unknown", () => w.claim("zola", h));
  await no(w, "not_claimed", () => w.act("vusi", "release", { hold: h.hash, claim: h.hash, amount: 60 }));
  const c = await w.claim("gugu", h);
  await no(w, "hold_ended", () => w.claim("gugu", h));
  await no(w, "own_payment", () => w.release("gugu", h, c));
  await no(w, "not_steward", () => w.release("zola", h, c));
  await w.release("vusi", h, c);
  await no(w, "not_claimed", () => w.release("vusi", h, c));
  const r = await w.receive("gugu");
  await no(w, "receipt_wrong", () => w.act("gugu", "receipt", { names: r.entry.act.names }));
  await no(w, "receipt_wrong", () => w.act("vusi", "receipt", { names: [r.hash] }));
});

test("the limit counts holds, and fifty holds at once never pass it", async () => {
  const w = await world("limit");
  w.at += 1;
  const drafts = await Promise.all(Array.from({ length: 50 }, (_, i) => w.sign("vusi", "hold", { to: w.acc("gugu"), engagement_id: idFor(`many ${i}`), terms: { type: "time", minutes: 60, rate: 60 }, expires_at: w.at + DAY })));
  // All fifty are signed on the same act: one fits, and the rest are not on the chain any more.
  let taken = 0;
  for (const d of drafts) {
    try {
      w.push(d);
      taken++;
    } catch (e) {
      assert.equal(e.code, "two_histories");
    }
  }
  assert.equal(taken, 1);
  for (let i = 0; i < 9; i++) await w.hold("vusi", "gugu", 60);
  assert.equal(w.a("vusi").held, 600);
  await no(w, "over_limit", () => w.hold("vusi", "gugu", 1));
});

test("a stated ledger that is wrong is refused, whichever number it is", async () => {
  const w = await world("ledger");
  w.at += 1;
  for (const [k, by] of [["balance", 100], ["held", -60], ["limit", 600]]) {
    await no(w, "ledger_wrong", async () => {
      const d = w.draft("vusi", "hold", { to: w.acc("gugu"), engagement_id: idFor("x"), terms: { type: "time", minutes: 60, rate: 60 }, expires_at: w.at + DAY });
      d.opened.ledger[k] += by;
      d.act.ledger = hashOf(d.opened.ledger);
      w.push(await signAct(w.keys.vusi, d));
    });
  }
  await no(w, "opened_wrong", async () => {
    const e = await w.sign("vusi", "hold", { to: w.acc("gugu"), engagement_id: idFor("x"), terms: { type: "time", minutes: 60, rate: 60 }, expires_at: w.at + DAY });
    e.opened.ledger.balance = 5000;
    w.push(e);
  });
});

test("changed, repeated, out of order, or signed by the wrong key", async () => {
  const w = await world("tamper", ["vusi", "gugu"]);
  const h = await w.hold("vusi", "gugu", 60);
  await no(w, "repeat", () => w.push(h.entry));
  await no(w, "signature_wrong", () => w.push({ ...h.entry, act: { ...h.entry.act, max: 1 } }));
  w.at += 1;
  await no(w, "key_wrong", async () => w.push(await w.sign("vusi", "cancel", { hold: h.hash }, keyFor("stranger"))));
  await no(w, "chain_behind", async () => {
    const e = await w.sign("gugu", "claim", { hold: h.hash, minutes: 60, amount: 60 });
    e.act.seq += 1;
    w.push(await signAct(w.keys.gugu, e));
  });
  await no(w, "wrong_community", async () => {
    const e = await w.sign("gugu", "claim", { hold: h.hash, minutes: 60, amount: 60 });
    e.act.community_id = idFor("another");
    w.push(await signAct(w.keys.gugu, e));
  });
  await no(w, "act_malformed", async () => {
    const e = await w.sign("gugu", "claim", { hold: h.hash, minutes: 60, amount: 60 });
    e.act.note = "R100";
    w.push(await signAct(w.keys.gugu, e));
  });
  await no(w, "time_wrong", async () => {
    const e = await w.sign("vusi", "cancel", { hold: h.hash });
    e.act.at = h.entry.act.at - 1;
    w.push(await signAct(w.keys.vusi, e));
  });
  await no(w, "kind_unknown", () => w.act("gugu", "payout", {}));
  await no(w, "kind_unknown", () => w.act("gugu", "constructor", {}));
});

test("a service checks that an act is dated now; a replay does not", async () => {
  const w = await world("now");
  w.at += 1;
  const e = await w.sign("vusi", "hold", { to: w.acc("gugu"), engagement_id: idFor("n"), terms: { type: "time", minutes: 60, rate: 60 }, expires_at: w.at + DAY });
  await no(w, "time_wrong", () => applyEntry(w.state, e, { now: w.at + 601 }));
  applyEntry(w.state, e, { now: w.at + 600 });
});

test("a silent receiver: a steward who took no part releases, and it is received before anything else", async () => {
  const w = await world("silent", ["vusi", "gugu"]);
  const h = await w.hold("vusi", "gugu", 60);
  const c = await w.claim("gugu", h);
  await w.release("sam", h, c, 45);
  assert.equal(sumOf(w.state), 0);
  const e = await no(w, "receipt_first", () => w.hold("vusi", "gugu", 10));
  assert.equal(e.names.length, 1);
  await w.receive("vusi");
  await w.receive("gugu");
  assert.deepEqual([w.bal("vusi"), w.a("vusi").held, w.bal("gugu")], [-45, 0, 45]);
  // A steward in the engagement cannot settle it, on either side.
  const h2 = await w.hold("sam", "gugu", 60);
  const c2 = await w.claim("gugu", h2);
  await no(w, "amount_wrong", () => w.release("sam", h2, c2, 0));
  await w.release("sue", h2, c2, 0);
  await w.receive("sam");
  assert.deepEqual([w.bal("sam"), w.a("sam").held], [0, 0]);
  const h3 = await w.hold("vusi", "sam", 60);
  const c3 = await w.claim("sam", h3);
  await no(w, "own_payment", () => w.release("sam", h3, c3));
});

test("cancelling: the giver at any time, the receiver until it is claimed", async () => {
  const w = await world("cancel", ["vusi", "gugu", "zola"]);
  const a = await w.hold("vusi", "gugu", 60);
  await no(w, "not_yours", () => w.act("zola", "cancel", { hold: a.hash }));
  await w.act("vusi", "cancel", { hold: a.hash });
  assert.equal(w.a("vusi").held, 0);
  const engagement_id = idFor("again");
  const b = await w.hold("vusi", "gugu", 60, { engagement_id });
  await no(w, "hold_exists", () => w.hold("vusi", "gugu", 60, { engagement_id }));
  await w.claim("gugu", b);
  await no(w, "hold_claimed", () => w.act("vusi", "cancel", { hold: b.hash }));
  await w.act("gugu", "cancel", { hold: b.hash });
  await no(w, "receipt_first", () => w.hold("vusi", "gugu", 60, { engagement_id }));
  await w.receive("vusi");
  assert.equal(w.a("vusi").held, 0);
  await w.hold("vusi", "gugu", 60, { engagement_id });
});

test("an unclaimed hold ends by itself; a claimed one does not", async () => {
  const w = await world("expire");
  const a = await w.hold("vusi", "gugu", 60);
  const b = await w.hold("vusi", "gugu", 30);
  const cb = await w.claim("gugu", b);
  w.at += 31 * DAY;
  await no(w, "hold_ended", () => w.claim("gugu", a));
  await no(w, "receipt_first", () => w.release("vusi", b, cb));
  await w.act("vusi", "receipt", { names: [a.hash] });
  assert.equal(w.a("vusi").held, 30);
  await w.release("vusi", b, cb);
  assert.equal(w.bal("vusi"), -30);
});

test("the amount follows the policy: rates, jobs and goods", async () => {
  const w = await world("rates");
  const h = await w.hold("vusi", "gugu", 45, { terms: { type: "time", minutes: 45, rate: 90 } });
  assert.equal(h.entry.act.max, 68, "67.5 rounds up");
  await w.hold("vusi", "gugu", 0, { terms: { type: "job", amount: 45 } });
  await w.hold("vusi", "gugu", 0, { terms: { type: "goods", price: 31 } });
  await no(w, "rate_wrong", () => w.hold("vusi", "gugu", 0, { terms: { type: "time", minutes: 45, rate: 80 } }));
  await no(w, "rate_wrong", () => w.hold("vusi", "gugu", 0, { terms: { type: "job", amount: 46 } }));
  await no(w, "over_cap", () => w.hold("vusi", "gugu", 0, { terms: { type: "goods", price: 601 } }));
  await no(w, "act_malformed", () => w.hold("vusi", "gugu", 0, { terms: { type: "goods", price: 10, rand: 50 } }));
  await no(w, "amount_wrong", () => w.hold("vusi", "gugu", 60, { max: 61 }));
  await no(w, "own_payment", () => w.hold("vusi", "vusi", 60));
  const shut = await world("shut", undefined, { goods: { open: false, max_per_sale: 0, barred: [] } });
  await no(shut, "goods_closed", () => shut.hold("vusi", "gugu", 0, { terms: { type: "goods", price: 10 } }));
});

test("what the giver sees: the amount and the date, and no balance", async () => {
  const w = await world("giver");
  const h = await w.hold("vusi", "gugu", 120);
  const seen = publicEntry(h.entry);
  assert.equal(seen.opened, undefined);
  checkEntry(seen);
  const q = { entry: seen, account: w.acc("gugu"), engagementId: seen.act.engagement_id, policy: POLICY };
  assert.equal(checkHoldFor(q).amount, 120);
  assert.throws(() => checkHoldFor({ ...q, account: w.acc("sam") }), { code: "hold_unknown" });
});

test("two histories: the pair proves it, and an honest second try does not", async () => {
  const w = await world("fork", ["vusi", "gugu"]);
  const h0 = await w.hold("gugu", "vusi", 60);
  const c0 = await w.claim("vusi", h0);
  w.at += 1;
  const fields = { to: w.acc("gugu"), engagement_id: idFor("first"), terms: { type: "time", minutes: 60, rate: 60 }, expires_at: w.at + DAY };
  const first = await w.sign("vusi", "hold", fields);
  await w.release("gugu", h0, c0);
  // Vusi's phone signed `first` without knowing that ACT had arrived, so it is refused.
  await no(w, "receipt_first", () => w.push(first));
  // The phone now signs the receipt in the same place, and says which act that replaces.
  const honest = await w.receive("vusi", { replaces: [actHash(first.act)] });
  assert.equal(honest.entry.act.seq, first.act.seq);
  assert.equal(isTwoHistories(first, honest.entry), false);
  await no(w, "two_histories", () => w.push(first));

  // A second act for a place already taken, which does not own up to the first.
  w.at += 1;
  const x = await w.sign("vusi", "hold", { ...fields, engagement_id: idFor("x") });
  const y = await w.sign("vusi", "hold", { ...fields, engagement_id: idFor("y") });
  w.push(x);
  const e = await no(w, "two_histories", () => w.push(y));
  assert.equal(e.other, actHash(x.act));
  assert.equal(isTwoHistories(x, y), true);
  assert.equal(isTwoHistories(publicEntry(x), publicEntry(y)), true, "anyone can check the pair");
  assert.equal(isTwoHistories(x, x), false);
  assert.equal(isTwoHistories(x, { ...y, act: { ...y.act, max: 1 } }), false, "a forged half proves nothing");
});

test("two stewards who sign for the shared account at once are not two histories", async () => {
  const w = await world("stewards");
  await w.pay("vusi", "gugu", 60);
  await w.act("gugu", "gift", { amount: 60 });
  w.at += 1;
  const names = Object.keys(w.a("shared").waiting);
  const a = await w.sign("shared", "receipt", { names, by: "sam" });
  const b = await w.sign("shared", "receipt", { names, by: "sue" });
  w.push(a);
  await no(w, "chain_behind", () => w.push(b));
  assert.equal(isTwoHistories(a, b), false);
});

test("the shared account and two stewards come before any payment", async () => {
  const w = new World("order");
  await no(w, "act_off", () => w.act("shared", "open", { role: "shared" }));
  await w.policy();
  await no(w, "shared_missing", () => w.open("vusi"));
  await no(w, "key_wrong", () => w.act("shared", "open", { role: "shared" }, keyFor("stranger")));
  await w.act("shared", "open", { role: "shared" });
  await w.open("vusi", "gugu");
  await no(w, "account_exists", () => w.act("shared", "open", { role: "shared" }));
  await no(w, "key_wrong", async () => { w.keys.twin = w.keys.vusi; w.at += 1; w.push(await w.sign("twin", "open", { role: "member", card: hashOf({}) })); });
  await w.act("shared", "appoint", { stewards: [w.acc("gugu")] });
  await no(w, "stewards_missing", () => w.hold("vusi", "gugu", 60));
  await no(w, "account_unknown", () => w.act("shared", "appoint", { stewards: [w.acc("nobody")] }));
  assert.throws(() => prepareAct(w.state, { account: w.acc("vusi"), kind: "hold", at: 1 }), { code: "act_off" });
});
