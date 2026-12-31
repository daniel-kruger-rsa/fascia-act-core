import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY, applyEntry, checkProof, countWitnesses, createLedger, makeCheckpoint, proveAccount, publicEntry, replay, replayAccount, sumOf, waitingFor, witness } from "../src/index.js";
import { POLICY, idFor, world } from "./world.js";

const input = (w, entries = w.log) => ({ communityId: w.id, communityKey: w.community.did, entries });
const own = (w, who, entries = w.log) => entries.filter((e) => e.act?.account === w.acc(who));

test("a replay of the entries reaches the same ledger, whole or in parts", async () => {
  const w = await world("replay");
  for (let i = 0; i < 5; i++) await w.pay(i % 2 ? "vusi" : "gugu", i % 2 ? "gugu" : "vusi", 30 + i);
  assert.deepEqual(replay(input(w)), w.state);
  const half = JSON.parse(JSON.stringify(replay(input(w, w.log.slice(0, 12)))));
  assert.deepEqual(replay(input(w, w.log.slice(12)), half), w.state, "a witness goes on from what it kept");
});

test("an account is checked from its own acts and the ones they name, and nothing else", async () => {
  const w = await world("own", ["vusi", "gugu", "zola"], { levy_bp: 500 });
  await w.pay("vusi", "gugu", 560);
  await w.receive("shared", { by: "sam" });
  await w.act("shared", "allowance", { by: "sam", amount: 300, expires_at: w.at + 200 * DAY });
  await w.pay("vusi", "gugu", 60, { cover: true });
  await w.pay("zola", "vusi", 90);
  const settled = await w.hold("vusi", "gugu", 40);
  await w.release("sue", settled, await w.claim("gugu", settled), 20);
  await w.receive("vusi");
  await w.receive("gugu");
  const dropped = await w.hold("vusi", "zola", 10);
  await w.act("zola", "cancel", { hold: dropped.hash });
  await w.receive("vusi");
  const late = await w.hold("vusi", "zola", 10);
  w.at += 40 * DAY;
  await w.act("vusi", "receipt", { names: [late.hash] });
  for (const who of ["vusi", "gugu", "zola"]) {
    const entries = own(w, who);
    const refs = new Set(entries.flatMap((e) => [...(e.act.names ?? []), e.act.hold, e.act.claim].filter(Boolean)));
    const byHash = new Map(w.log.filter((e) => e.act).map((e, i) => [w.state.accounts[e.act.account].seen[e.act.seq - 1][0], e]));
    for (const h of [...refs]) if (byHash.get(h).act.hold) refs.add(byHash.get(h).act.hold);
    const named = [...refs].map((h) => publicEntry(byHash.get(h)));
    const v = replayAccount({ entries, named, policies: [{ ...POLICY, levy_bp: 500 }] });
    assert.deepEqual([v.balance, v.held, v.seq, v.head, v.key], [w.bal(who), w.a(who).held, w.a(who).seq, w.a(who).head, w.a(who).key], who);
    assert.throws(() => replayAccount({ entries: entries.filter((_, i) => i !== 1), named, policies: [{ ...POLICY, levy_bp: 500 }] }), { code: "chain_behind" });
    // Vusi and Gugu both received acts of other people's; without those there is nothing to check against.
    if (who !== "zola") assert.throws(() => replayAccount({ entries, named: [], policies: [{ ...POLICY, levy_bp: 500 }] }), (e) => ["act_missing", "policy_wrong"].includes(e.code));
  }
});

test("cutting acts off the end is noticed: by the phone whose act went, and by a witness", async () => {
  const w = await world("cut");
  await w.pay("vusi", "gugu", 60);
  const full = makeCheckpoint(w.state, { at: w.at });
  const short = replay(input(w, w.log.slice(0, -1)));
  const cut = makeCheckpoint(short, { at: w.at });
  assert.notEqual(cut.root, full.root);
  for (const who of ["shared", "sam", "sue", "vusi", "gugu"]) assert.equal(checkProof(full, proveAccount(w.state, w.acc(who))), true, who);
  assert.equal(checkProof(cut, proveAccount(w.state, w.acc("gugu"))), false, "Gugu's receipt is gone");
  assert.equal(checkProof(full, { ...proveAccount(w.state, w.acc("gugu")), seq: 1 }), false);
  await assert.rejects(witness(w.keys.sam, w.state, cut, { account: w.acc("sam"), at: w.at }), { code: "checkpoint_wrong" });
});

test("a witness signs only what its own replay gives, and only appointed stewards count", async () => {
  const w = await world("witness");
  await w.pay("vusi", "gugu", 60);
  const cp = makeCheckpoint(w.state, { at: w.at });
  const sign = (who, state = w.state, c = cp) => witness(w.keys[who], state, c, { account: w.acc(who), at: w.at });
  const [sam, sue, vusi] = [await sign("sam"), await sign("sue"), await sign("vusi")];
  assert.equal(countWitnesses(w.state, cp, [sam]), 1);
  assert.equal(countWitnesses(w.state, cp, [sam, sam, vusi]), 1);
  assert.equal(countWitnesses(w.state, cp, [sam, sue]), 2);
  assert.equal(countWitnesses(w.state, { ...cp, entries: 1 }, [sam, sue]), 0);
  for (const change of [{ log: "x" }, { root: "x" }, { entries: cp.entries + 1 }, { accounts: 1 }, { extra: 1 }]) {
    await assert.rejects(sign("sam", w.state, { ...cp, ...change }), { code: "checkpoint_wrong" });
  }
  await assert.rejects(sign("sam", w.state, makeCheckpoint(w.state, { at: w.at - 5000 })), { code: "checkpoint_wrong" }, "an act from the future");
  const changed = structuredClone(w.log);
  changed.at(-2).act.amount = 1;
  assert.throws(() => replay(input(w, changed)), (e) => e.code === "signature_wrong" && e.index === w.log.length - 2);
});

test("the same acts in another order are another log", async () => {
  const w = await world("order2", ["vusi", "gugu"]);
  const n = w.log.length;
  await w.hold("vusi", "gugu", 10);
  await w.hold("gugu", "vusi", 10);
  const swapped = [...w.log.slice(0, n), w.log[n + 1], w.log[n]];
  const s = replay(input(w, swapped));
  assert.equal(makeCheckpoint(s, { at: w.at }).root, makeCheckpoint(w.state, { at: w.at }).root);
  assert.notEqual(s.log, w.state.log);
});

// ---- random series

function rng(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

for (const seed of [1, 2, 3, 4]) {
  test(`any series of acts adds up to zero, keeps every limit, and replays the same (${seed})`, async () => {
    const R = rng(seed);
    const pick = (list) => list[Math.floor(R() * list.length)];
    const people = ["a", "b", "c", "d", "e"];
    const w = await world(`fuzz${seed}`, people, { levy_bp: seed % 2 ? 300 : 0, member_limit: 200, raised_limit_max: 400 });
    const all = [...people, "sam", "sue"];
    const who = Object.fromEntries([...all, "shared"].map((p) => [w.acc(p), p]));
    const tried = {};
    const codes = {};
    for (let i = 0; i < 450; i++) {
      w.at += Math.floor(R() * 0.3 * DAY);
      const p = pick(all);
      const live = Object.entries(w.state.holds).filter(([, x]) => ["open", "claimed"].includes(x.state));
      const holds = live.length && R() < 0.9 ? live : Object.entries(w.state.holds);
      const [hash, h] = holds.length ? pick(holds) : [];
      const side = (id) => (who[id] === "shared" ? { by: pick(["sam", "sue"]) } : {});
      const moves = {
        hold: () => w.hold(p, pick([...all, "shared"]), 1 + Math.floor(R() * 150), { cover: R() < 0.5, expires_at: w.at + Math.floor(R() * 10 * DAY) + 2, engagement_id: idFor(`f ${seed} ${i}`) }),
        claim: () => { const m = 1 + Math.floor(R() * h.terms.minutes); return w.act(who[h.to], "claim", { hold: hash, minutes: m, amount: m, ...side(h.to) }); },
        release: () => w.act(R() < 0.7 ? who[h.from] : pick(["sam", "sue"]), "release", { hold: hash, claim: h.claim ?? hash, amount: R() < 0.7 ? h.claimed : Math.floor(R() * 150) }),
        cancel: () => { const id = R() < 0.5 ? h.from : h.to; return w.act(who[id], "cancel", { hold: hash, ...side(id) }); },
        gift: () => w.act(p, "gift", { amount: 1 + Math.floor(R() * 60) }),
        allowance: () => w.act("shared", "allowance", { by: pick(["sam", "sue"]), amount: 1 + Math.floor(R() * 200), expires_at: w.at + 5 * DAY }),
        limit: () => w.act(pick(["sam", "sue"]), "limit", { target: w.acc(p), limit: 200 + Math.floor(R() * 200), until: w.at + 9 * DAY }),
        close: () => (R() < 0.05 ? w.act("shared", "close", { target: w.acc(pick(people)) }) : w.receive("shared", { by: "sam" })),
      };
      for (const id of [p, "shared"]) {
        const names = waitingFor(w.state, w.acc(id), w.at + 1);
        if (names.length && R() < 0.8) await w.act(id, "receipt", { names, ...(id === "shared" ? { by: "sue" } : {}) });
      }
      const kind = pick(["hold", "hold", "hold", "claim", "claim", "claim", "release", "release", "release", "cancel", "gift", "gift", "allowance", "limit", "close"]);
      const before = JSON.stringify(w.state);
      const was = Object.fromEntries(Object.entries(w.state.accounts).map(([id, a]) => [id, a.balance - a.held]));
      try {
        const r = await moves[kind]();
        tried[kind] = (tried[kind] ?? 0) + 1;
        const a = w.state.accounts[r.account];
        const free = a.balance - a.held;
        if (["hold", "gift"].includes(kind)) assert.ok(free >= -r.entry.opened.ledger.limit || free === was[r.account], `${kind} passed the limit`);
      } catch (e) {
        if (!e.code || e.code === "ERR_ASSERTION") { if (!(e instanceof TypeError && !hash)) throw e; }
        codes[e.code] = (codes[e.code] ?? 0) + 1;
        assert.equal(JSON.stringify(w.state), before, `a refused ${kind} changed the ledger (${e.code})`);
      }
      assert.equal(sumOf(w.state), 0);
      for (const a of Object.values(w.state.accounts)) assert.ok(a.held >= 0, "held below zero");
      for (const al of Object.values(w.state.allowances)) assert.ok(al.left >= 0 && al.left <= al.amount);
    }
    for (const [k, n] of Object.entries({ hold: 40, claim: 20, release: 15, cancel: 3, gift: 3, allowance: 5, limit: 3 })) assert.ok(tried[k] >= n, `no ${k} was accepted: ${JSON.stringify([tried, codes])}`);
    // Every member's held amount is exactly their holds still in progress.
    for (const [id, a] of Object.entries(w.state.accounts)) {
      if (a.role !== "member") continue;
      const inHolds = a.holding.reduce((n, h) => n + w.state.holds[h].max - w.state.holds[h].cover, 0);
      const coming = Object.values(a.waiting).reduce((n, x) => n + x.h, 0);
      assert.equal(a.held + coming, inHolds, who[id]);
    }
    // The shared account holds what its allowances still have, and what is promised in open holds.
    const s = w.state.accounts[w.state.shared];
    const promised = Object.values(w.state.holds).filter((h) => ["open", "claimed"].includes(h.state)).reduce((n, h) => n + h.cover, 0);
    const left = Object.values(w.state.allowances).reduce((n, x) => n + x.left, 0);
    assert.equal(s.held + Object.values(s.waiting).reduce((n, x) => n + x.h, 0), promised + left);
    const again = createLedger({ communityId: w.id, communityKey: w.community.did });
    for (const e of w.log) applyEntry(again, e);
    assert.deepEqual(again, w.state);
  });
}
