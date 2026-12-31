// Writes vectors/: one ledger that uses every kind of act, and acts that must be refused, with the code.
// Keys, ids and salts are fixed and P-256 signing here is deterministic, so the files never change by themselves.
import { mkdirSync, writeFileSync } from "node:fs";
import { DAY, applyEntry, hashOf, makeCheckpoint, proveAccount, signAct } from "../src/index.js";
import { idFor, keyFor, rawAct, world } from "../test/world.js";

export async function makeVectors() {
  const w = await world("vectors", ["vusi", "gugu", "zola"], { levy_bp: 500 });
  const refused = [];
  const refuse = async (name, make) => {
    const saved = [w.at, w.n];
    const push = w.push;
    let entry;
    w.push = (e) => { entry = e; return { entry: e }; };
    await make();
    w.push = push;
    let code = null;
    try { applyEntry(structuredClone(w.state), entry); } catch (e) { code = e.code; }
    if (!code) throw new Error(`vector was accepted: ${name}`);
    refused.push({ name, after: w.log.length, code, entry });
    [w.at, w.n] = saved;
  };
  const forge = (who, d) => signAct(w.keys[who], d).then((e) => w.push(e));
  const holdFields = (to, minutes) => ({ to: w.acc(to), engagement_id: idFor(`vector ${minutes}`), terms: { type: "time", minutes, rate: 60 }, expires_at: w.at + DAY });
  const receiveShared = () => w.receive("shared", { by: "sam" });

  // Help, with the levy; then goods.
  const h1 = await w.hold("vusi", "gugu", 120);
  await refuse("the same act again", async () => w.push(h1.entry));
  await refuse("an amount changed after signing", async () => w.push({ ...h1.entry, act: { ...h1.entry.act, max: 1 } }));
  await refuse("a second act for the same place", async () => { const d = w.draft("vusi", "cancel", { hold: h1.hash }); Object.assign(d.act, { seq: h1.entry.act.seq, prev: h1.entry.act.prev }); await forge("vusi", d); });
  await refuse("signed by another key", () => w.act("vusi", "cancel", { hold: h1.hash }, keyFor("stranger")));
  const c1 = await w.claim("gugu", h1);
  await refuse("a balance higher than it is", async () => { const d = w.draft("vusi", "release", { hold: h1.hash, claim: c1.hash, amount: 120 }); d.opened.ledger.balance = 0; d.act.ledger = hashOf(d.opened.ledger); await forge("vusi", d); });
  await refuse("a ledger shown that was not the one signed", async () => { const e = await w.sign("vusi", "release", { hold: h1.hash, claim: c1.hash, amount: 120 }); e.opened.ledger.balance = 0; w.push(e); });
  const r1 = await w.release("vusi", h1, c1);
  await refuse("released twice", async () => forge("vusi", await rawAct(w, "vusi", { kind: "release", hold: h1.hash, claim: c1.hash, amount: 120 })));
  await refuse("signing before receiving what is waiting", async () => { const d = await rawAct(w, "gugu", { kind: "gift", amount: 1 }); await forge("gugu", d); });
  await w.receive("gugu");
  await refuse("received twice", async () => { const d = await rawAct(w, "gugu", { kind: "receipt", names: [r1.hash] }); await forge("gugu", d); });
  await receiveShared();
  const g = await w.hold("gugu", "zola", 0, { terms: { type: "goods", price: 30 } });
  const cg = await w.act("zola", "claim", { hold: g.hash, amount: 30 });
  await w.release("gugu", g, cg);
  await w.receive("zola");
  await receiveShared();

  // A gift, a higher limit, an allowance, and a hold the shared account covers in part.
  await w.act("gugu", "gift", { amount: 40 });
  await receiveShared();
  await w.act("shared", "allowance", { by: "sue", amount: 200, expires_at: w.at + 90 * DAY });
  await w.act("sam", "limit", { target: w.acc("zola"), limit: 900, until: w.at + 60 * DAY });
  await w.hold("vusi", "gugu", 420);
  await refuse("over the limit", async () => { const f = holdFields("gugu", 60); const d = await rawAct(w, "vusi", { kind: "hold", ...f, max: 63 }); await forge("vusi", d); });
  const h2 = await w.hold("vusi", "gugu", 60, { cover: true });
  await w.release("vusi", h2, await w.claim("gugu", h2));
  await w.receive("gugu");
  await receiveShared();

  // Settled by a steward; cancelled by the giver; left to lapse.
  const h3 = await w.hold("gugu", "zola", 60);
  const c3 = await w.claim("zola", h3);
  await refuse("a release by someone who is no steward", async () => { const d = await rawAct(w, "vusi", { kind: "release", hold: h3.hash, claim: c3.hash, amount: 60 }); await forge("vusi", d); });
  await w.release("sue", h3, c3, 45);
  await w.receive("gugu");
  await w.receive("zola");
  await receiveShared();
  const h4 = await w.hold("gugu", "zola", 20);
  await w.act("zola", "cancel", { hold: h4.hash });
  await w.receive("gugu");
  const h5 = await w.hold("gugu", "zola", 25, { expires_at: w.at + 5 * DAY });
  w.at += 6 * DAY;
  await w.act("gugu", "receipt", { names: [h5.hash] });

  // A new phone; a lost phone; a leaver.
  const next = keyFor("vectors gugu 2");
  await w.act("gugu", "rekey", { new_key: next.did }, w.keys.gugu, next);
  const old = w.keys.gugu;
  w.keys.gugu = next;
  await refuse("signed by the phone that was replaced", () => w.act("gugu", "gift", { amount: 1 }, old));
  const found = keyFor("vectors zola 2");
  await w.act("zola", "rekey", { new_key: found.did, restored_by: w.acc("sam") }, found, w.keys.sam);
  w.keys.zola = found;
  await refuse("paying before the restoration counts", async () => { const d = await rawAct(w, "zola", { kind: "gift", amount: 1 }); await forge("zola", d); });
  w.at += 40 * DAY;
  await w.act("shared", "close", { target: w.acc("vusi") });

  const checkpoint = makeCheckpoint(w.state, { at: w.at });
  const accounts = Object.fromEntries(Object.entries(w.state.accounts).map(([id, a]) => [id, { balance: a.balance, held: a.held, seq: a.seq, head: a.head, closed: a.closed }]));
  return {
    "ledger.json": { note: "Replay the entries in order. Every one is accepted, and the result is `expect`.", communityId: w.id, communityKey: keyFor("vectors community").did, entries: w.log, expect: { sum: 0, accounts, checkpoint, proof: proveAccount(w.state, w.acc("gugu")) } },
    "refused.json": { note: "Each entry follows the first `after` entries of ledger.json, and is refused with `code`.", cases: refused },
  };
}

export const asText = (v) => `${JSON.stringify(v, null, 1)}\n`;
if (process.argv[1]?.endsWith("make-vectors.js")) {
  mkdirSync("vectors", { recursive: true });
  for (const [name, v] of Object.entries(await makeVectors())) {
    writeFileSync(`vectors/${name}`, asText(v));
    console.log(name, asText(v).length, "bytes", (v.entries ?? v.cases).length);
  }
}
