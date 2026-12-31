import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY, sumOf } from "../src/index.js";
import { keyFor, refused, world } from "./world.js";

const no = (w, code, fn) => refused(assert, w, code, fn);
const move = async (w, who, label, signer = w.keys[who]) => {
  const next = keyFor(label);
  const r = await w.act(who, "rekey", { new_key: next.did }, signer, next);
  w.keys[who] = next;
  return r;
};
const restore = async (w, who, label, steward = "sam") => {
  const next = keyFor(label);
  const old = w.keys[who];
  await w.act(who, "rekey", { new_key: next.did, restored_by: w.acc(steward) }, next, w.keys[steward]);
  w.keys[who] = next;
  return old;
};

test("a new phone with the old one in hand: both keys sign, and the old one is finished", async () => {
  const w = await world("move");
  const old = w.keys.vusi;
  await no(w, "signature_wrong", () => w.act("vusi", "rekey", { new_key: keyFor("n").did }, old));
  await no(w, "key_wrong", () => w.act("vusi", "rekey", { new_key: keyFor("n").did }, old, keyFor("other")));
  await no(w, "key_wrong", () => w.act("vusi", "rekey", { new_key: w.keys.gugu.did }, old, w.keys.gugu));
  await move(w, "vusi", "vusi phone 2");
  await w.pay("vusi", "gugu", 60);
  w.at += 1;
  await w.pay("gugu", "vusi", 90);
  await no(w, "key_wrong", async () => w.push(await w.sign("vusi", "gift", { amount: 1 }, old)));
});

test("a lost phone: the restored account earns at once and pays after seven days", async () => {
  const w = await world("restore");
  await w.pay("gugu", "vusi", 60);
  const mine = await w.hold("vusi", "gugu", 30);
  const cm = await w.claim("gugu", mine);
  await no(w, "not_steward", () => restore(w, "vusi", "thief", "gugu"));
  await no(w, "not_steward", () => restore(w, "sam", "self", "sam"));
  await restore(w, "vusi", "vusi phone 2");
  await no(w, "account_waiting", () => w.hold("vusi", "gugu", 10));
  await no(w, "account_waiting", () => w.release("vusi", mine, cm));
  await no(w, "account_waiting", () => w.act("vusi", "gift", { amount: 1 }));
  await w.pay("gugu", "vusi", 60);
  assert.equal(w.bal("vusi"), 120);
  w.at += 7 * DAY;
  await w.release("vusi", mine, cm);
  await w.hold("vusi", "gugu", 10);
});

test("a restoration nobody asked for: the old phone takes the account back within the week", async () => {
  const w = await world("object");
  await w.pay("gugu", "vusi", 60);
  const old = await restore(w, "vusi", "thief phone");
  const thief = w.keys.vusi;
  const back = keyFor("vusi phone 3");
  await no(w, "key_wrong", () => w.act("vusi", "rekey", { new_key: back.did }, keyFor("stranger"), back));
  w.keys.vusi = back;
  await w.act("vusi", "rekey", { new_key: back.did }, old, back);
  await w.hold("vusi", "gugu", 10);
  w.at += 1;
  await no(w, "key_wrong", async () => w.push(await w.sign("vusi", "gift", { amount: 1 }, thief)));
  // After the week the old key is finished.
  const old2 = await restore(w, "gugu", "gugu phone 2");
  w.at += 8 * DAY;
  await no(w, "key_wrong", () => w.act("gugu", "rekey", { new_key: old2.did }, old2, old2));
});

test("a thief who restores and moves again does not shake the old phone off", async () => {
  const w = await world("shake");
  const old = await restore(w, "vusi", "thief 1");
  await move(w, "vusi", "thief 2");
  await restore(w, "vusi", "thief 3", "sue");
  await no(w, "account_waiting", () => w.hold("vusi", "gugu", 10));
  await w.act("vusi", "rekey", { new_key: old.did }, old, old);
  w.keys.vusi = old;
  await w.hold("vusi", "gugu", 10);
});

test("a steward whose own phone is being restored does nothing for the community meanwhile", async () => {
  const w = await world("swait");
  const h = await w.hold("vusi", "gugu", 60);
  const c = await w.claim("gugu", h);
  await restore(w, "sam", "sam 2", "sue");
  await no(w, "account_waiting", () => w.release("sam", h, c));
  await no(w, "account_waiting", () => w.act("shared", "allowance", { by: "sam", amount: 1, expires_at: w.at + DAY }));
  await no(w, "account_waiting", () => restore(w, "vusi", "x", "sam"));
  await w.release("sue", h, c);
});

test("leaving: what is left goes to the shared account, and what is owed is taken over", async () => {
  const w = await world("leave", ["vusi", "gugu", "zola"]);
  const { r } = await w.pay("vusi", "gugu", 100);
  await no(w, "owes", () => w.act("vusi", "close"));
  const h = await w.hold("vusi", "gugu", 30);
  await no(w, "holds_open", () => w.act("shared", "close", { target: w.acc("vusi") }));
  await no(w, "holds_open", () => w.act("gugu", "close"));
  const c = await w.claim("gugu", h);
  await w.release("vusi", h, c);
  // Gugu never picks up the last 30, and is closed by the community with them.
  await w.act("shared", "close", { target: w.acc("gugu") });
  assert.equal(w.bal("shared"), 130);
  await w.act("shared", "close", { target: w.acc("vusi") });
  assert.deepEqual([w.bal("shared"), sumOf(w.state)], [0, 0]);
  await no(w, "account_closed", () => w.act("gugu", "gift", { amount: 1 }));
  await no(w, "account_unknown", () => w.hold("zola", "gugu", 10));
  await no(w, "account_unknown", () => w.act("shared", "close", { target: w.acc("vusi") }));
  assert.ok(r);
  await w.pay("sam", "zola", 40);
  await w.act("zola", "close");
  await w.receive("shared", { by: "sue" });
  assert.deepEqual([w.bal("zola"), w.bal("shared"), sumOf(w.state)], [0, 40, 0]);
});

test("a leaver's forgotten holds do not keep the account open, and a leaving steward is no longer one", async () => {
  const w = await world("forgot");
  await w.pay("vusi", "gugu", 600);
  const al = await w.act("shared", "allowance", { by: "sam", amount: 100, expires_at: w.at + 90 * DAY });
  await w.hold("vusi", "gugu", 50, { cover: true });
  assert.equal(w.state.allowances[al.hash].left, 50);
  w.at += 31 * DAY;
  await w.act("shared", "close", { target: w.acc("vusi") });
  assert.equal(w.state.allowances[al.hash].left, 100, "the cover returned");
  await w.act("sam", "close");
  assert.deepEqual(w.state.stewards, [w.acc("sue")]);
  assert.equal(sumOf(w.state), 0);
});

test("the community's own key moves too, and signs its policy afterwards", async () => {
  const w = await world("handover");
  const old = w.community;
  const next = keyFor("new custodian");
  await w.act("shared", "rekey", { new_key: next.did }, old, next);
  await no(w, "signature_wrong", () => w.policy({ effective_from: w.at + 20 * DAY }));
  await no(w, "key_wrong", () => w.act("shared", "appoint", { stewards: [] }));
  w.community = next;
  await w.policy({ effective_from: w.at + 20 * DAY });
});
