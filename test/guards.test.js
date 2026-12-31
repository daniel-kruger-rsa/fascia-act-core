// Forged acts: ones no honest phone drafts, signed all the same. Each names the guard it is for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { b64url, canonicalBytes } from "@fascia/passport-core";
import { DAY, amountForTerms, applyEntry, checkHoldFor, checkPolicy, createLedger, hashOf, makeCheckpoint, proveAccount, publicEntry, publishPolicy, replayAccount } from "../src/index.js";
import { POLICY, World, idFor, keyFor, rawAct, refused, world } from "./world.js";

// Signs whatever it is given, unlike signAct, which refuses a malformed act.
async function seal(signer, { act, opened }, cosigner) {
  const bytes = canonicalBytes(act);
  const e = { act, opened, key: signer.did, sig: b64url.encode(await signer.sign(bytes)) };
  if (cosigner) e.cosign = { key: cosigner.did, sig: b64url.encode(await cosigner.sign(bytes)) };
  return e;
}
const forge = (w, who, body, opts, signer = w.signerFor(who), cosigner) => rawAct(w, who, body, opts).then((d) => seal(signer, d, cosigner));
const no = (w, code, who, body, opts, signer, cosigner) => refused(assert, w, code, async () => w.push(await forge(w, who, body, opts, signer, cosigner)));
const hold = (w, change = {}) => ({ kind: "hold", to: w.acc("gugu"), engagement_id: idFor("g"), terms: { type: "time", minutes: 60, rate: 60 }, max: 60, expires_at: w.at + DAY, ...change });
const held = { after: { held: 60 } };

test("fields: missing, unknown, negative, fractional or of another type", async () => {
  const w = await world("fields");
  w.push(await forge(w, "vusi", hold(w), held)); // the same act, unforged, is good
  await no(w, "act_malformed", "vusi", { kind: "gift", amount: -5 }, { after: { balance: 5 } });
  await no(w, "act_malformed", "vusi", { kind: "gift", amount: 0 });
  await no(w, "act_malformed", "vusi", { kind: "gift", amount: "5" });
  await no(w, "act_malformed", "vusi", { kind: "gift" });
  await no(w, "act_malformed", "vusi", hold(w, { max: -60 }), { after: { held: 0 } });
  await no(w, "act_malformed", "vusi", hold(w, { to: "gugu" }), held);
  await no(w, "act_malformed", "vusi", hold(w, { v: "fascia-act/2" }), held);
  await no(w, "act_malformed", "vusi", hold(w, { replaces: [] }), held);
  await no(w, "act_malformed", "vusi", hold(w, { by: w.acc("sam") }), held);
  await no(w, "act_malformed", "vusi", { kind: "receipt", names: [hashOf({}), hashOf({})] });
  for (const entry of [{}, { act: null }, { act: [] }, { act: "x" }, null]) await refused(assert, w, "act_malformed", async () => w.push(entry));
  for (const terms of [{ type: "time", minutes: -60, rate: 60 }, { type: "time", minutes: 0, rate: 60 }, { type: "time", minutes: 100001, rate: 60 }, { type: "goods", price: 0 }, { type: "goods", price: -5 }, { type: "goods", price: "5" }, { type: "cash" }]) {
    await no(w, "act_malformed", "vusi", hold(w, { terms, max: 1, engagement_id: idFor("other") }), { after: { held: 61 } });
  }
});

test("time that comes to nothing cannot be held", () => {
  // The smallest rate and one minute round to 1, so only a rate below the policy's range gives 0.
  assert.equal(amountForTerms({ type: "time", minutes: 1, rate: 30 }, POLICY_WITH(30)), 1);
  assert.throws(() => amountForTerms({ type: "time", minutes: 1, rate: 29 }, POLICY_WITH(29)), { code: "act_malformed" });
});
const POLICY_WITH = (rate) => ({ ...POLICY, rates: { slow: rate } });

test("opening: one shared account with no card, members with one, from seq 1", async () => {
  const w = await world("opening");
  const open = (change, signer = keyFor("newcomer")) => [{ kind: "open", role: "member", card: hashOf({}), ...change }, {}, signer];
  await no(w, "account_exists", "second", ...open({ role: "shared", card: undefined }, w.community));
  await no(w, "act_malformed", "second", ...open({ card: undefined }));
  await no(w, "chain_behind", "second", ...open({ seq: 2 }));
  await no(w, "chain_behind", "second", ...open({ prev: hashOf({}) }));
  await no(w, "key_wrong", "second", ...open({}, w.community));
  await no(w, "account_unknown", "second", { kind: "gift", amount: 1 }, {}, keyFor("newcomer"));
  const fresh = new World("opening2");
  await no(fresh, "act_off", "shared", { kind: "open", role: "shared" });
  await fresh.policy();
  await no(fresh, "act_malformed", "shared", { kind: "open", role: "shared", card: hashOf({}) });
});

test("holds: the date, and a cover that names an allowance which is there", async () => {
  const w = await world("holds");
  await no(w, "act_malformed", "vusi", hold(w, { expires_at: w.at }), held);
  const al = await w.act("shared", "allowance", { by: "sam", amount: 100, expires_at: w.at + 5 * DAY });
  await no(w, "cover_wrong", "vusi", hold(w), { ...held, cover: { amount: 0, allowance: al.hash } });
  await w.hold("vusi", "gugu", 600);
  const short = (allowance) => [hold(w, { expires_at: w.at + 30 * DAY }), { after: { held: 600 }, cover: { amount: 60, allowance } }];
  await no(w, "cover_unavailable", "vusi", ...short(hashOf({})));
  await no(w, "cover_unavailable", "vusi", ...short("constructor"));
  await no(w, "cover_unavailable", "vusi", hold(w, { terms: { type: "time", minutes: 101, rate: 60 }, max: 101 }), { after: { held: 600 }, cover: { amount: 101, allowance: al.hash } });
  await no(w, "hold_unknown", "vusi", { kind: "cancel", hold: hashOf({}) });
  await no(w, "hold_unknown", "sam", { kind: "release", hold: hashOf({}), claim: hashOf({}), amount: 1 });
  w.push(await forge(w, "vusi", ...short(al.hash)));
  await no(w, "cover_unavailable", "vusi", hold(w, { engagement_id: idFor("g2"), terms: { type: "time", minutes: 41, rate: 60 }, max: 41 }), { after: { held: 600 }, cover: { amount: 41, allowance: al.hash } });
  w.at += 5 * DAY;
  await no(w, "cover_unavailable", "vusi", hold(w, { engagement_id: idFor("g3"), terms: { type: "time", minutes: 1, rate: 60 }, max: 1 }), { after: { held: 600 }, cover: { amount: 1, allowance: al.hash } });
});

test("claims for goods and jobs: no minutes, and never above the hold", async () => {
  const w = await world("claims");
  const g = await w.hold("vusi", "gugu", 0, { terms: { type: "goods", price: 30 } });
  await no(w, "amount_wrong", "gugu", { kind: "claim", hold: g.hash, amount: 31 });
  await no(w, "amount_wrong", "gugu", { kind: "claim", hold: g.hash, amount: 30, minutes: 30 });
  w.push(await forge(w, "gugu", { kind: "claim", hold: g.hash, amount: 30 }));
});

test("the shared account: only for its own kinds, signed by the steward it names", async () => {
  const w = await world("sharedkinds");
  const allow = { kind: "allowance", amount: 10, expires_at: w.at + DAY, by: w.acc("sam") };
  const ten = { after: { held: 10 } };
  await no(w, "key_wrong", "shared", allow, ten, w.keys.sue);
  await no(w, "key_wrong", "shared", allow, ten, w.community);
  await no(w, "act_malformed", "shared", { ...allow, expires_at: w.at }, ten, w.keys.sam);
  await no(w, "act_malformed", "vusi", allow, ten);
  await no(w, "act_malformed", "shared", { kind: "limit", target: w.acc("vusi"), limit: 700, until: w.at + DAY });
  await no(w, "act_malformed", "shared", { kind: "release", hold: hashOf({}), claim: hashOf({}), amount: 1 });
  await no(w, "act_malformed", "shared", { kind: "close" });
  await no(w, "act_malformed", "vusi", { kind: "close", target: w.acc("gugu") });
  w.push(await forge(w, "shared", allow, ten, w.keys.sam));
});

test("limits: for an open account, with an end that lies ahead", async () => {
  const w = await world("limits");
  const raise = (target, until) => ({ kind: "limit", target, limit: 700, until });
  await no(w, "account_unknown", "sam", raise(idFor("nobody"), w.at + DAY));
  await no(w, "account_unknown", "sam", raise(w.shared, w.at + DAY));
  await no(w, "act_malformed", "sam", raise(w.acc("vusi"), w.at));
});

test("keys: a restore the steward did not sign, and moves that go nowhere", async () => {
  const w = await world("keys");
  const thief = keyFor("thief");
  const restore = (new_key, by = "sam") => ({ kind: "rekey", new_key, restored_by: w.acc(by) });
  await no(w, "key_wrong", "vusi", restore(thief.did), {}, thief, thief);
  await no(w, "key_wrong", "vusi", restore(thief.did), {}, thief, w.keys.sue);
  await no(w, "key_wrong", "vusi", restore(thief.did), {}, w.keys.sam, w.keys.sam);
  await no(w, "key_wrong", "vusi", restore(w.keys.vusi.did), {}, w.keys.vusi, w.keys.sam);
  await no(w, "key_wrong", "vusi", { kind: "rekey", new_key: w.keys.vusi.did }, {}, w.keys.vusi, w.keys.vusi);
  await no(w, "not_steward", "shared", restore(thief.did), {}, thief, w.keys.sam);
});

test("policies come in order, and take effect in order", async () => {
  const w = await world("policies");
  await w.policy({ effective_from: w.at + 30 * DAY });
  await refused(assert, w, "policy_invalid", () => w.policy({ effective_from: w.at + 20 * DAY }));
  await refused(assert, w, "policy_invalid", () => w.policy({ effective_from: w.at + 60 * DAY }, w.at - 100));
  for (const change of [{ shared: null }, { goods: "open" }, { rates: null }, { jobs: [] }, { goods: { open: "yes", max_per_sale: 1, barred: [] } }]) {
    assert.throws(() => checkPolicy({ ...POLICY, ...change }), { code: "policy_invalid" });
  }
  await assert.rejects(publishPolicy(w.community, w.id, { ...POLICY, levy_bp: 5000 }, w.at), { code: "policy_invalid" });
});

test("a checkpoint is not made of a ledger that does not add up, nor a proof of an account it lacks", async () => {
  const w = await world("sum");
  const s = structuredClone(w.state);
  s.accounts[w.acc("vusi")].balance = 1;
  assert.throws(() => makeCheckpoint(s, { at: w.at }), { code: "ledger_wrong" });
  assert.throws(() => proveAccount(w.state, idFor("nobody")), { code: "account_unknown" });
  assert.throws(() => createLedger({ communityId: "x", communityKey: "y" }), TypeError);
  assert.throws(() => applyEntry(w.state, undefined), { code: "act_malformed" });
});

test("a member's own copy: every kind of tampering shows", async () => {
  const w = await world("copy");
  const { r } = await w.pay("vusi", "gugu", 60);
  const mine = w.log.filter((e) => e.act?.account === w.acc("gugu"));
  const named = w.log.filter((e) => e.act).map(publicEntry);
  const check = (entries) => () => replayAccount({ entries, named, policies: [POLICY] });
  assert.equal(check(mine)().balance, 60);
  const last = mine.at(-1).act;
  const chain = { seq: last.seq + 1, prev: hashOf(last) };
  const next = async (body, after, signer = w.keys.gugu, cosigner) => [...mine, await forge(w, "gugu", { ...chain, ...body }, { after }, signer, cosigner)];
  assert.throws(check(await next({ kind: "receipt", names: [r.hash] }, { balance: 120 })), { code: "receipt_wrong" });
  assert.throws(check(await next({ kind: "gift", amount: 10 }, { balance: 60 })), { code: "ledger_wrong" });
  assert.throws(check(await next({ kind: "gift", amount: 10 }, { balance: 50, held: 5 })), { code: "ledger_wrong" });
  assert.throws(check(await next({ kind: "gift", amount: 10 }, { balance: 50 }, w.keys.vusi)), { code: "key_wrong" });
  assert.throws(check(await next({ kind: "rekey", new_key: keyFor("t").did }, {}, keyFor("t"), keyFor("t"))), { code: "key_wrong" });
  assert.throws(check(await next({ kind: "open", role: "member", card: hashOf({}) }, {})), { code: "act_malformed" });
  assert.throws(check(await next({ kind: "gift", amount: 10, account: w.acc("vusi") }, { balance: 50 })), { code: "not_yours" });
  assert.throws(check([await forge(w, "new", { kind: "gift", amount: 1 }, { after: { balance: -1 } }, w.keys.gugu)]), { code: "act_malformed" });
  assert.throws(check(w.log.filter((e) => e.act?.account === w.shared)), { code: "not_yours" });
  assert.equal(check(await next({ kind: "gift", amount: 10 }, { balance: 50 }))().balance, 50);

  const h = await w.hold("vusi", "gugu", 45);
  const q = { entry: publicEntry(h.entry), account: w.acc("gugu"), engagementId: h.entry.act.engagement_id, policy: POLICY };
  assert.throws(() => checkHoldFor({ ...q, policy: { ...POLICY, levy_bp: 100 } }), { code: "policy_wrong" });
  const cheap = await forge(w, "vusi", hold(w, { max: 10 }), { after: { held: 10 } });
  assert.throws(() => checkHoldFor({ entry: publicEntry(cheap), account: w.acc("gugu"), engagementId: idFor("g"), policy: POLICY }), { code: "amount_wrong" });
});
