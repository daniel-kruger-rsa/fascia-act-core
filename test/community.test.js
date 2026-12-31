import { test } from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { DAY, checkPolicy, hashOf, levyOn, publicEntry, publishPolicy, signAct, sumOf, timeAmount } from "../src/index.js";
import { POLICY, idFor, keyFor, refused, world } from "./world.js";

const no = (w, code, fn) => refused(assert, w, code, fn);
const allowance = (w, amount, extra = {}) => w.act("shared", "allowance", { by: "sam", amount, expires_at: w.at + 30 * DAY, ...extra });

test("gifts go to the shared account, from what a member has", async () => {
  const w = await world("gift");
  await no(w, "gift_too_large", () => w.act("vusi", "gift", { amount: 1 }));
  await w.pay("vusi", "gugu", 120);
  await no(w, "gift_too_large", () => w.act("gugu", "gift", { amount: 121 }));
  await w.act("gugu", "gift", { amount: 50 });
  await no(w, "receipt_first", () => allowance(w, 60));
  await w.receive("shared", { by: "sam" });
  assert.deepEqual([w.bal("gugu"), w.bal("shared"), sumOf(w.state)], [70, 50, 0]);
});

test("covering: the shared account pays what is short, and the giver cannot tell", async () => {
  const w = await world("cover");
  await w.pay("vusi", "gugu", 570);
  await no(w, "cover_unavailable", () => w.hold("vusi", "gugu", 60, { cover: true }));
  const al = await allowance(w, 200);
  assert.deepEqual([w.bal("shared"), w.a("shared").held], [0, 200]);
  await no(w, "over_limit", () => w.hold("vusi", "gugu", 60));
  const h = await w.hold("vusi", "gugu", 60, { cover: true });
  assert.equal(h.entry.opened.cover.amount, 30);
  assert.equal(w.a("vusi").held, 30);
  assert.equal(w.state.allowances[al.hash].left, 170);
  const plain = await w.hold("sue", "gugu", 60);
  assert.deepEqual(Object.keys(publicEntry(h.entry).act), Object.keys(publicEntry(plain.entry).act), "both name a hidden cover");
  assert.equal(JSON.stringify(publicEntry(h.entry)).includes(al.hash), false);
  // 50 of the 60 are released: Vusi's own 30 go first, then 20 of the cover; 10 return to the allowance.
  const c = await w.claim("gugu", h);
  await w.release("vusi", h, c, 50);
  await w.receive("gugu");
  await w.receive("shared", { by: "sue" });
  assert.deepEqual([w.bal("vusi"), w.a("vusi").held, w.bal("shared"), w.a("shared").held], [-600, 0, -20, 180]);
  assert.equal(w.state.allowances[al.hash].left, 180);
  assert.equal(sumOf(w.state), 0);
});

test("a cover is for what is short and no more, and never past a quarter's share", async () => {
  const w = await world("quarter", ["vusi", "gugu"], { shared: { limit: 3000, cover_per_quarter: 100 } });
  await w.pay("vusi", "gugu", 600);
  await allowance(w, 400);
  await no(w, "cover_wrong", async () => {
    const d = w.draft("vusi", "hold", { to: w.acc("gugu"), engagement_id: idFor("q"), terms: { type: "time", minutes: 60, rate: 60 }, expires_at: w.at + DAY, cover: true });
    d.opened.cover.amount = 61;
    d.act.cover = hashOf(d.opened.cover);
    w.push(await signAct(w.keys.vusi, d));
  });
  await w.pay("vusi", "gugu", 60, { cover: true });
  await w.receive("shared", { by: "sam" });
  await no(w, "cover_unavailable", () => w.hold("vusi", "gugu", 41, { cover: true }));
  const h = await w.hold("vusi", "gugu", 40, { cover: true });
  await w.act("vusi", "cancel", { hold: h.hash });
  await w.hold("vusi", "gugu", 40, { cover: true }); // what was not used counts for nothing
  w.at += 91 * DAY;
  await w.act("vusi", "receipt", { names: [...w.a("vusi").holding] });
  await w.act("shared", "receipt", { names: [...Object.keys(w.a("shared").waiting), ...Object.keys(w.state.allowances)], by: "sam" });
  assert.deepEqual([w.a("shared").held, w.bal("shared")], [0, -60]);
  await allowance(w, 100);
  await w.hold("vusi", "gugu", 100, { cover: true });
});

test("an allowance ends: what is unused is freed, and what is promised is kept", async () => {
  const w = await world("allow");
  await w.pay("vusi", "gugu", 600);
  const al = await allowance(w, 200, { expires_at: w.at + 10 * DAY });
  const h = await w.hold("vusi", "gugu", 60, { cover: true });
  w.at += 11 * DAY;
  await no(w, "receipt_first", () => allowance(w, 10));
  await w.act("shared", "receipt", { names: [al.hash], by: "sam" });
  assert.equal(w.a("shared").held, 60);
  const c = await w.claim("gugu", h, 45);
  await w.release("vusi", h, c);
  await w.receive("shared", { by: "sam" });
  await w.receive("gugu");
  assert.deepEqual([w.bal("shared"), w.a("shared").held, sumOf(w.state)], [-45, 0, 0]);
});

test("the shared account: its limit follows the number of accounts, and it pays nobody", async () => {
  const w = await world("sharedlimit");
  await no(w, "shared_over_limit", () => allowance(w, 4 * 120 + 1));
  await allowance(w, 470);
  await no(w, "not_steward", () => w.act("shared", "allowance", { by: "vusi", amount: 1, expires_at: w.at + DAY }));
  await no(w, "shared_cannot_pay", () => w.act("shared", "hold", { to: w.acc("gugu"), engagement_id: idFor("v"), terms: { type: "time", minutes: 60, rate: 60 }, expires_at: w.at + DAY }));
  await no(w, "own_payment", () => w.act("shared", "gift", { amount: 1 }));
  await no(w, "not_shared", () => w.act("vusi", "appoint", { stewards: [] }));
});

test("the community can earn, through a steward who is not the one paying", async () => {
  const w = await world("earn");
  await w.pay("vusi", "shared", 60);
  assert.equal(w.bal("shared"), 60);
  const h = await w.hold("sam", "shared", 60);
  await no(w, "own_payment", () => w.claim("shared", h, 60, { by: "sam" }));
  await w.claim("shared", h, 60, { by: "sue" });
});

test("the levy is paid by the receiver, on top: the giver keeps the full hour", async () => {
  const w = await world("levy", undefined, { levy_bp: 500 });
  const { h } = await w.pay("vusi", "gugu", 120);
  await w.receive("shared", { by: "sam" });
  assert.deepEqual([h.entry.act.max, w.bal("vusi"), w.bal("gugu"), w.bal("shared")], [126, -126, 120, 6]);
  // The hold keeps the levy it was made under.
  const early = await w.hold("vusi", "gugu", 100);
  await w.policy({ effective_from: w.at + 14 * DAY, levy_bp: 1000 });
  w.at += 15 * DAY;
  const c = await w.claim("gugu", early);
  await w.release("vusi", early, c);
  assert.equal(w.bal("vusi"), -231);
  assert.equal(sumOf(w.state), 0);
});

test("a higher limit: from another steward, up to the policy, until its date", async () => {
  const w = await world("raise");
  const raise = (who, target, limit, until = w.at + 30 * DAY) => w.act(who, "limit", { target: w.acc(target), limit, until });
  await no(w, "own_payment", () => raise("sam", "sam", 900));
  await no(w, "not_steward", () => raise("vusi", "gugu", 900));
  await no(w, "limit_wrong", () => raise("sam", "vusi", 1801));
  await no(w, "limit_wrong", () => raise("sam", "vusi", 100));
  await raise("sam", "vusi", 900);
  await w.pay("vusi", "gugu", 800);
  w.at += 31 * DAY;
  // Back to 600: below it already, which is no breach, but no further down.
  await no(w, "over_limit", () => w.hold("vusi", "gugu", 1));
  await w.pay("gugu", "vusi", 250);
  await w.hold("vusi", "gugu", 50);
});

test("a policy change needs notice, and switching off lets what is in progress finish", async () => {
  const w = await world("policy");
  await w.pay("vusi", "gugu", 60);
  const h = await w.hold("vusi", "gugu", 60);
  await no(w, "policy_invalid", () => w.policy({ effective_from: w.at + 13 * DAY, active: false }));
  const old = w.state.policies[0].hash;
  await w.policy({ effective_from: w.at + 14 * DAY, active: false });
  await w.hold("vusi", "gugu", 10); // still on until then
  w.at += 14 * DAY;
  await no(w, "act_off", () => w.hold("vusi", "gugu", 60));
  await no(w, "act_off", () => w.open("late"));
  await no(w, "policy_wrong", async () => {
    const e = await w.sign("gugu", "claim", { hold: h.hash, minutes: 60, amount: 60 });
    e.act.policy = old;
    w.push(await signAct(w.keys.gugu, e));
  });
  const c = await w.claim("gugu", h);
  await w.release("vusi", h, c);
  await w.receive("gugu");
  await w.act("gugu", "gift", { amount: 20 });
  assert.equal(sumOf(w.state), 0);
  const stranger = await publishPolicy(keyFor("stranger"), w.id, { ...POLICY, effective_from: w.at + 60 * DAY }, w.at);
  await no(w, "signature_wrong", () => w.push(stranger));
});

test("the policy description and the rules agree on what a policy may say", () => {
  const schema = JSON.parse(readFileSync(new URL("../schemas/policy.json", import.meta.url), "utf8"));
  const valid = new Ajv({ allErrors: true, strict: true }).compile(schema);
  const agree = (p, ok) => {
    let rules = true;
    try { checkPolicy(p); } catch (e) { assert.equal(e.code, "policy_invalid"); rules = false; }
    assert.equal(rules, ok, JSON.stringify(p));
    assert.equal(valid(p), ok, JSON.stringify(valid.errors));
  };
  agree(POLICY, true);
  const bad = [
    { rate_per_hour: 61 }, { rates: { "a.b": 121 } }, { rates: { "a.b": 29 } }, { rates: { "A b": 60 } }, { jobs: { x: 4 } }, { jobs: { x: 481 } },
    { member_limit: 1201 }, { member_limit: -1 }, { raised_limit_max: 2401 }, { levy_bp: 1001 }, { levy_bp: 2.5 }, { active: "yes" }, { note: "x" },
    { goods: { open: true, max_per_sale: 1201, barred: [] } }, { goods: { open: true, barred: [] } }, { goods: { open: true, max_per_sale: 1, barred: ["No"] } },
    { shared: { limit: 1 } }, { shared: { limit: 1, cover_per_quarter: 1, x: 1 } }, { schema: "fascia.act/2" }, { rules: "fascia-act/2" }, { effective_from: "now" },
  ];
  for (const change of bad) agree({ ...POLICY, ...change }, false);
  for (const k of Object.keys(POLICY)) agree(Object.fromEntries(Object.entries(POLICY).filter(([x]) => x !== k)), false);
  // One rule a schema cannot say: the raised limit is not below the ordinary one.
  assert.throws(() => checkPolicy({ ...POLICY, raised_limit_max: 599 }), { code: "policy_invalid" });
});

test("rounding is to the nearest whole ACT, halves up", () => {
  assert.deepEqual([timeAmount(1, 30), timeAmount(1, 29), timeAmount(45, 90), timeAmount(100000, 120)], [1, 0, 68, 200000]);
  assert.deepEqual([levyOn(120, 500), levyOn(10, 500), levyOn(9, 500), levyOn(0, 1000)], [6, 1, 0, 0]);
});
