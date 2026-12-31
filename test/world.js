// A community on paper: software keys, fixed ids and salts, and a clock the test moves by hand.
import { b64url, sha256, softwareKey, utf8 } from "@fascia/passport-core";
import { DAY, applyEntry, createLedger, hashOf, prepareAct, publishPolicy, signAct } from "../src/index.js";

const bytes = (label) => sha256(utf8.encode(`fascia-act-core test ${label}`));
export const keyFor = (label) => softwareKey("P-256", bytes(`key ${label}`));
export const idFor = (label) => {
  const h = Buffer.from(bytes(`id ${label}`)).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
export const T0 = 1801440000;
export const POLICY = {
  kind: "policy-profile", schema: "fascia.act/1", rules: "fascia-act/1", active: true, effective_from: T0,
  rate_per_hour: 60, rates: { "service.repair.electrical": 90 }, jobs: { "service.garden.lawn": 45 },
  goods: { open: true, max_per_sale: 600, barred: [] },
  member_limit: 600, raised_limit_max: 1800, shared: { limit: 3000, cover_per_quarter: 600 }, pass_on_from: 1200, levy_bp: 0,
};

export class World {
  constructor(name = "w") {
    this.name = name;
    this.community = keyFor(`${name} community`);
    this.id = idFor(`${name} community`);
    this.state = createLedger({ communityId: this.id, communityKey: this.community.did });
    this.shared = idFor(`${name} shared`);
    this.keys = {};
    this.log = [];
    this.at = T0;
    this.n = 0;
  }
  salt() {
    return b64url.encode(bytes(`salt ${this.name} ${this.n++}`).slice(0, 16));
  }
  acc(who) {
    return who === "shared" ? this.shared : idFor(`${this.name} ${who}`);
  }
  push(entry) {
    const r = applyEntry(this.state, entry);
    this.log.push(entry);
    return { ...r, entry };
  }
  async policy(change = {}, at = this.at) {
    return this.push(await publishPolicy(this.community, this.id, { ...POLICY, ...change }, at));
  }
  signerFor(who, by) {
    return who === "shared" ? (by ? this.keys[by] : this.community) : this.keys[who];
  }
  draft(who, kind, { by, ...fields } = {}) {
    if (by) fields.by = this.acc(by);
    return prepareAct(this.state, { account: this.acc(who), kind, at: this.at, salts: [this.salt(), this.salt()], ...fields });
  }
  async sign(who, kind, fields = {}, signer = this.signerFor(who, fields.by), cosigner) {
    return signAct(signer, this.draft(who, kind, fields), cosigner);
  }
  async act(who, kind, fields = {}, signer, cosigner) {
    this.at += 1;
    return this.push(await this.sign(who, kind, fields, signer, cosigner));
  }
  async open(...people) {
    for (const p of people) {
      this.keys[p] = keyFor(`${this.name} ${p}`);
      await this.act(p, "open", { role: "member", card: hashOf({ card: p }) });
    }
  }
  // Policy, shared account, the people, and Sam and Sue as appointed stewards.
  async start(people = ["vusi", "gugu"], change = {}) {
    await this.policy(change);
    await this.act("shared", "open", { role: "shared" });
    await this.open("sam", "sue", ...people);
    await this.act("shared", "appoint", { stewards: [this.acc("sam"), this.acc("sue")] });
    return this;
  }
  hold(from, to, minutes, extra = {}) {
    return this.act(from, "hold", { to: this.acc(to), engagement_id: idFor(`engagement ${this.n}`), terms: { type: "time", minutes, rate: 60 }, expires_at: this.at + 30 * DAY, ...extra });
  }
  claim(to, held, minutes = held.entry.act.terms.minutes, extra = {}) {
    return this.act(to, "claim", { hold: held.hash, minutes, amount: minutes, ...extra });
  }
  release(who, held, claimed, amount = claimed.entry.act.amount) {
    return this.act(who, "release", { hold: held.hash, claim: claimed.hash, amount });
  }
  receive(who, extra = {}) {
    const names = Object.keys(this.a(who).waiting);
    return this.act(who, "receipt", { names, ...extra });
  }
  async pay(from, to, minutes, extra) {
    const h = await this.hold(from, to, minutes, extra);
    const c = await this.claim(to, h, minutes, to === "shared" ? { by: "sam" } : {});
    const r = await this.release(from, h, c);
    await this.receive(to, to === "shared" ? { by: "sam" } : {});
    return { h, c, r };
  }
  a(who) {
    return this.state.accounts[this.acc(who)];
  }
  bal(who) {
    return this.a(who).balance;
  }
}
export const world = async (name, people, change) => new World(name).start(people, change);

// Runs fn, expects this refusal, and that the ledger is exactly as it was.
export async function refused(assert, w, code, fn) {
  const before = JSON.stringify(w.state);
  const at = w.at;
  let got = null;
  try {
    await fn();
  } catch (e) {
    got = e;
  }
  assert.ok(got, `expected ${code}, but it was accepted`);
  assert.equal(got.code, code, `${got.code ?? got.stack}: ${got.message}`);
  assert.equal(JSON.stringify(w.state), before, "a refused act changed the ledger");
  w.at = at;
  return got;
}

// An act the rules would not draft: the caller's fields as they are, and by default the ledger the account
// last stated. `after` changes that ledger, `cover` the hidden cover; undefined fields are left out.
export async function rawAct(w, who, body, { after = {}, cover = { amount: 0, allowance: null } } = {}) {
  w.at += 1;
  const a = w.a(who) ?? { balance: 0, held: 0, seq: 0, head: null };
  const opened = { ledger: { salt: w.salt(), balance: a.balance, held: a.held, limit: who === "shared" ? 3000 : 600, ...after } };
  const act = { v: "fascia-act/1", community_id: w.id, account: w.acc(who), seq: a.seq + 1, prev: a.head, policy: w.state.policies.at(-1)?.hash ?? hashOf({}), at: w.at, ...body };
  if (body.kind === "hold") {
    opened.cover = { salt: w.salt(), ...cover };
    act.cover = hashOf(opened.cover);
  }
  act.ledger = hashOf(opened.ledger);
  for (const k of Object.keys(act)) if (act[k] === undefined) delete act[k];
  return { act, opened };
}
