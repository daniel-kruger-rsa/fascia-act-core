// TRIAL. A register that orders and checks payments it cannot read, and the wallet that can.
// The four steps are those of fascia-act/1: hold, claim, release, receipt. Left out: levy, stewards' release,
// limits set by stewards, allowances, expiry and the policy. The shared account's book is open, in plain numbers.
import { b64url, canonicalBytes, softwareKey, verifySignature } from "@fascia/passport-core";
import { x25519 } from "@noble/curves/ed25519.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { hashOf } from "../../src/act.js";
import * as s from "./sealed.js";

export const BITS = 32;
export const LIMIT = 600;
export const SHARED_LIMIT = 3000;
export const COVER_PER_QUARTER = 600;
export class Refused extends Error {
  constructor(code) { super(code); this.code = code; }
}
const refuse = (code) => { throw new Refused(code); };
const enc = (b) => b64url.encode(b), dec = (t) => b64url.decode(t);
const plain = (n) => s.commit(n, 0n);
const wholeAbove = (x, min) => Number.isSafeInteger(x) && x >= min && x < 2 ** 31;
const contextOf = ({ proof, zero, ...act }) => canonicalBytes(act);

// ---- What is encrypted. A register keeps these and can read none of them.
const packOpening = ({ v, r }) => { const b = new Uint8Array(40); new DataView(b.buffer).setBigInt64(0, BigInt(v)); b.set(s.scalarBytes(r), 8); return b; };
const readOpening = (b) => ({ v: Number(new DataView(b.buffer, b.byteOffset).getBigInt64(0)), r: s.scalarOf(b.subarray(8, 40)) });
const derive = (seed, what) => hkdf(sha256, seed, undefined, utf8ToBytes(`act-sealed-trial ${what}`), 32);
export function toSelf(seed, bytes) {
  const n = randomBytes(24);
  return enc(concatBytes(n, xchacha20poly1305(derive(seed, "memo"), n).encrypt(bytes)));
}
export function fromSelf(seed, text) {
  const b = dec(text);
  return xchacha20poly1305(derive(seed, "memo"), b.subarray(0, 24)).decrypt(b.subarray(24));
}
const shared = (mine, theirs, eph, to) => hkdf(sha256, x25519.getSharedSecret(mine, theirs), undefined, concatBytes(eph, to), 32);
export function sealTo(box, bytes) {
  const to = dec(box), sk = randomBytes(32), eph = x25519.getPublicKey(sk);
  return enc(concatBytes(eph, xchacha20poly1305(shared(sk, to, eph, to), new Uint8Array(24)).encrypt(bytes)));
}
export function unseal(boxSecret, text) {
  const b = dec(text), eph = b.subarray(0, 32);
  return xchacha20poly1305(shared(boxSecret, eph, eph, x25519.getPublicKey(boxSecret)), new Uint8Array(24)).decrypt(b.subarray(32));
}

// ---- The register. A witness is the same code, given the log. It never holds an amount, except the shared account's.
export class Register {
  constructor({ together = false } = {}) {
    Object.assign(this, { accounts: {}, holds: {}, shared: 0, promised: 0, covered: {}, log: [], jobs: together ? [] : null });
  }
  ranges(Vs, act) {
    const job = { Vs, bits: BITS, context: contextOf(act), proof: dec(act.proof ?? "") };
    if (this.jobs) this.jobs.push(job);
    else if (!s.verifyRanges([job])) refuse("proof_wrong");
  }
  // For a witness: all the proofs of a log in one sum.
  settle() {
    if (this.jobs.length && !s.verifyRanges(this.jobs)) refuse("proof_wrong");
    this.jobs = [];
  }
  zero(C, act) {
    if (!s.verifyZero(C, contextOf(act), dec(act.zero ?? ""))) refuse("proof_wrong");
  }
  apply(entry) {
    const { act, key, sig } = entry;
    const a = this.accounts[act.account];
    if (!a !== (act.kind === "open")) refuse("account_wrong");
    // After a loss the new key signs, and a steward with it. (Here any other member will do as the steward.)
    const lost = act.kind === "rekey";
    if (key !== (a && !lost ? a.key : act.key)) refuse("key_wrong");
    if (!verifySignature(key, canonicalBytes(act), dec(sig))) refuse("signature_wrong");
    if (lost) {
      const by = act.restored_by !== act.account && this.accounts[act.restored_by];
      if (!by || !entry.cosign || !verifySignature(by.key, canonicalBytes(act), dec(entry.cosign))) refuse("signature_wrong");
    }
    if (act.seq !== (a?.seq ?? 0) + 1 || act.prev !== (a?.head ?? null)) refuse("chain_behind");
    const hash = hashOf(act);
    if (a && Object.keys(a.waiting).length && !["receipt", "rekey"].includes(act.kind)) refuse("receipt_first");
    if (!["open", "rekey", "hold", "claim", "cancel", "release", "receipt", "gift"].includes(act.kind)) refuse("kind_unknown");
    this[`on_${act.kind}`](act, a, hash);
    Object.assign(this.accounts[act.account], { seq: act.seq, head: hash });
    this.log.push(entry);
    return hash;
  }
  on_open(act) {
    this.accounts[act.account] = { key: act.key, box: act.box, bal: s.ZERO, held: s.ZERO, waiting: {} };
  }
  on_rekey(act, a) {
    Object.assign(a, { key: act.key, box: act.box });
  }
  on_hold(act, a, hash) {
    if (!this.accounts[act.to] || act.to === act.account) refuse("account_wrong");
    if (!wholeAbove(act.cover, 0)) refuse("act_malformed");
    const M = s.Point.fromBytes(dec(act.max)), own = M.subtract(plain(act.cover));
    const left = a.bal.add(plain(LIMIT)).subtract(a.held).subtract(own);
    if (act.cover) {
      const used = this.covered[act.account] ?? 0;
      if (used + act.cover > COVER_PER_QUARTER || this.shared - this.promised - act.cover < -SHARED_LIMIT) refuse("cover_unavailable");
      this.zero(left, act); // covered for exactly what is short
      this.ranges([M, own], act);
      this.covered[act.account] = used + act.cover;
      this.promised += act.cover;
    } else this.ranges([M, left], act);
    a.held = a.held.add(own);
    this.holds[hash] = { from: act.account, to: act.to, M, own, cover: act.cover, A: null };
  }
  on_claim(act) {
    const h = this.holds[act.hold] ?? refuse("hold_unknown");
    if (h.to !== act.account) refuse("not_yours");
    h.A = s.Point.fromBytes(dec(act.amount));
    h.claim = hashOf(act);
  }
  on_cancel(act) {
    const h = this.holds[act.hold] ?? refuse("hold_unknown");
    if (act.account !== h.to && (act.account !== h.from || h.A)) refuse("not_yours");
    this.free(act.hold, h, 0);
  }
  free(id, h, used) {
    const from = this.accounts[h.from];
    from.held = from.held.subtract(h.own);
    this.promised -= h.cover;
    if (h.cover) this.covered[h.from] -= h.cover - used;
    delete this.holds[id];
  }
  on_release(act, a, hash) {
    const h = this.holds[act.hold] ?? refuse("hold_unknown");
    if (h.from !== act.account) refuse("not_yours");
    if (!h.A || act.claim !== h.claim) refuse("not_claimed");
    if (!wholeAbove(act.used, 0) || act.used > h.cover) refuse("cover_wrong");
    // The member's own part goes first; the shared account pays only what is over.
    if (act.used) this.zero(h.A.subtract(plain(act.used)).subtract(h.own), act);
    else this.ranges([h.A, h.own.subtract(h.A)], act);
    a.bal = a.bal.subtract(h.A).add(plain(act.used));
    this.shared -= act.used;
    this.accounts[h.to].waiting[hash] = h.A;
    this.free(act.hold, h, act.used);
  }
  on_receipt(act, a) {
    if (!act.names.length || new Set(act.names).size !== act.names.length) refuse("receipt_wrong");
    if (!act.names.every((n) => a.waiting[n])) refuse("receipt_wrong");
    for (const n of act.names) {
      a.bal = a.bal.add(a.waiting[n]);
      delete a.waiting[n];
    }
  }
  on_gift(act, a) {
    if (!wholeAbove(act.amount, 1)) refuse("act_malformed");
    this.ranges([a.bal.subtract(a.held).subtract(plain(act.amount))], act);
    a.bal = a.bal.subtract(plain(act.amount));
    this.shared += act.amount;
  }
  // A member who leaves, or asks for a higher limit, shows the balance. It cannot be a false one.
  shows(account, { v, r }) {
    return s.commit(v, r).equals(this.accounts[account].bal);
  }
  // Every payment takes a sealed amount from one account and adds the same one to another, so all of them
  // together are nothing, sealed with nothing. Anyone can add them up without reading one.
  addsUp() {
    let sum = plain(this.shared);
    for (const a of Object.values(this.accounts)) for (const p of [a.bal, ...Object.values(a.waiting)]) sum = sum.add(p);
    return sum.equals(s.ZERO);
  }
}
export function witness(log) {
  const w = new Register({ together: true });
  for (const e of log) w.apply(e);
  w.settle();
  if (!w.addsUp()) refuse("does_not_add_up");
  return w;
}

// ---- The wallet. `book` is the member's own: amounts in the clear, in the phone only.
const newSeed = () => s.scalarBytes(s.randomScalar());
export class Wallet {
  constructor(account, register, { seed = newSeed(), signer = softwareKey("P-256", randomBytes(32)) } = {}) {
    Object.assign(this, { account, register, seed, signer });
    this.book = { bal: { v: 0, r: 0n }, holds: {}, claims: {}, boxes: [] };
    this.boxSecret = derive(seed, "box");
    this.boxText = enc(this.boxSecret);
    this.box = enc(x25519.getPublicKey(this.boxSecret));
  }
  get balance() { return this.book.bal.v; }
  get held() { return Object.values(this.book.holds).reduce((n, h) => n + h.v - h.cover, 0); }
  get heldBlind() { return s.addScalars(...Object.values(this.book.holds).map((h) => h.r)); }
  get free() { return this.balance + LIMIT - this.held; }
  // prove(act) fills in the proofs, which cover everything else in the act.
  async send(kind, fields, prove, steward) {
    const a = this.register.accounts[this.account];
    const act = { v: "act-sealed-trial/1", account: this.account, kind, seq: (a?.seq ?? 0) + 1, prev: a?.head ?? null, ...fields };
    prove?.(act, contextOf(act));
    const entry = { act, key: this.signer.did, sig: enc(await this.signer.sign(canonicalBytes(act))) };
    if (steward) entry.cosign = enc(await steward.signer.sign(canonicalBytes(act)));
    return { hash: this.register.apply(entry), entry };
  }
  open() { return this.send("open", { key: this.signer.did, box: this.box }); }
  async hold(to, v) {
    const cover = Math.max(0, v - this.free), r = s.randomScalar(), o = { v, r };
    const left = { v: this.free - (v - cover), r: s.addScalars(this.book.bal.r, -this.heldBlind, -r) };
    const sent = await this.send("hold", { to, cover, max: enc(s.commit(v, r).toBytes()), memo: toSelf(this.seed, packOpening(o)), note: sealTo(this.register.accounts[to].box, packOpening(o)) }, (act, ctx) => {
      if (cover) act.zero = enc(s.proveZero(left.r, ctx));
      act.proof = enc(s.proveRange([o, cover ? { v: v - cover, r } : left], BITS, ctx));
    });
    this.book.holds[sent.hash] = { ...o, cover, to };
    return sent;
  }
  // Both phones open what the other sealed for them and check it against what was signed.
  read(note, commitment) {
    let o;
    for (const box of [this.boxText, ...this.book.boxes]) try { o ??= readOpening(unseal(dec(box), note)); } catch { /* not this one */ }
    if (!o || !(o.v >= 0) || !s.commit(o.v, o.r).equals(s.Point.fromBytes(dec(commitment)))) refuse("note_wrong");
    return o;
  }
  async claim(holdEntry, v, agreed = v) {
    const hold = hashOf(holdEntry.act), max = this.read(holdEntry.act.note, holdEntry.act.max);
    if (max.v < agreed || v > max.v) refuse("amount_wrong");
    const o = { v, r: s.randomScalar() };
    const sent = await this.send("claim", { hold, amount: enc(s.commit(v, o.r).toBytes()), memo: toSelf(this.seed, packOpening(o)), note: sealTo(this.register.accounts[holdEntry.act.account].box, packOpening(o)) });
    this.book.claims[sent.hash] = o;
    return sent;
  }
  async release(claimEntry, agreed) {
    const { hold } = claimEntry.act, h = this.book.holds[hold], a = this.read(claimEntry.act.note, claimEntry.act.amount);
    if (a.v !== agreed) refuse("amount_wrong");
    const own = { v: h.v - h.cover, r: h.r }, used = Math.max(0, a.v - own.v);
    const sent = await this.send("release", { hold, claim: hashOf(claimEntry.act), used }, (act, ctx) => {
      if (used) act.zero = enc(s.proveZero(s.addScalars(a.r, -own.r), ctx));
      else act.proof = enc(s.proveRange([a, { v: own.v - a.v, r: s.addScalars(own.r, -a.r) }], BITS, ctx));
    });
    this.move(-(a.v - used), -a.r);
    delete this.book.holds[hold];
    return sent;
  }
  async receive(releases) {
    const sent = await this.send("receipt", { names: releases.map((e) => hashOf(e.act)) });
    for (const { act } of releases) this.move(this.book.claims[act.claim].v, this.book.claims[act.claim].r);
    return sent;
  }
  async gift(amount) {
    const left = { v: this.balance - this.held - amount, r: s.addScalars(this.book.bal.r, -this.heldBlind) };
    const sent = await this.send("gift", { amount }, (act, ctx) => { act.proof = enc(s.proveRange([left], BITS, ctx)); });
    this.move(-amount, 0n);
    return sent;
  }
  move(v, r) { this.book.bal = { v: this.book.bal.v + v, r: s.addScalars(this.book.bal.r, r) }; }
  agrees() {
    const a = this.register.accounts[this.account];
    return this.register.shows(this.account, this.book.bal) && s.commit(this.held, this.heldBlind).equals(a.held);
  }
}
