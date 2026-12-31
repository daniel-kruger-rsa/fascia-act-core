// TRIAL. Getting a wallet back. The register holds every sealed act and its encrypted memos, so a new phone
// needs only the seed. The seed is split among people the member chose: any two of three can give it back.
import { hashOf } from "../../src/act.js";
import * as s from "./sealed.js";
import { Wallet, fromSelf, sealTo, toSelf, unseal } from "./ledger.js";

const F = s.field;
// Shamir's scheme over the scalar field: `need` pieces give the secret, fewer give nothing at all.
export function split(seed, need, of) {
  const c = [s.scalarOf(seed), ...Array.from({ length: need - 1 }, s.randomScalar)];
  return Array.from({ length: of }, (_, i) => ({ x: i + 1, y: s.scalarBytes(c.reduceRight((acc, k) => F.create(acc * BigInt(i + 1) + k), 0n)) }));
}
export function join(pieces) {
  return s.scalarBytes(pieces.reduce((sum, { x, y }) => {
    const l = pieces.reduce((q, p) => (p.x === x ? q : F.create(q * BigInt(p.x) * F.inv(F.create(BigInt(p.x - x))))), 1n);
    return F.create(sum + s.scalarOf(y) * l);
  }, 0n));
}
export const pieceFor = (box, piece) => ({ x: piece.x, sealed: sealTo(box, piece.y) });
export const openPiece = (guardian, { x, sealed }) => ({ x, y: unseal(guardian.boxSecret, sealed) });

const opening = (b) => ({ v: Number(new DataView(b.buffer, b.byteOffset).getBigInt64(0)), r: s.scalarOf(b.subarray(8, 40)) });
const pack = (book) => {
  const text = JSON.stringify(book, (_, x) => (typeof x === "bigint" ? { n: x.toString() } : x));
  const all = new TextEncoder().encode(text), out = new Uint8Array(Math.ceil((all.length + 1) / 1024) * 1024).fill(32); // so its length says little
  out.set(all);
  return out;
};
const unpack = (b) => JSON.parse(new TextDecoder().decode(b), (_, x) => (x && typeof x === "object" && typeof x.n === "string" ? BigInt(x.n) : x));

// Reads the member's own acts in order, after entry `at`. `openingOf(act, hash)` finds the amount of a hold or a claim.
function rebuild(book, log, account, openingOf, at = -1) {
  for (const { act } of log.slice(at + 1)) {
    const hash = hashOf(act);
    const mine = act.account === account;
    if (act.kind === "hold" && mine) book.holds[hash] = { ...openingOf(act, hash), cover: act.cover, to: act.to };
    if (act.kind === "claim" && mine) book.claims[hash] = openingOf(act, hash);
    if (act.kind === "cancel") delete book.holds[act.hold];
    const add = (v, r) => { book.bal = { v: book.bal.v + v, r: s.addScalars(book.bal.r, r) }; };
    if (act.kind === "release" && mine) {
      const claim = log.find((e) => hashOf(e.act) === act.claim);
      const a = openingOf(claim.act, act.claim);
      add(-(a.v - act.used), -a.r);
      delete book.holds[act.hold];
    }
    if (act.kind === "receipt" && mine) for (const n of act.names) {
      const o = book.claims[log.find((e) => hashOf(e.act) === n).act.claim];
      add(o.v, o.r);
    }
    if (act.kind === "gift" && mine) add(-act.amount, 0n);
  }
  return book;
}
const empty = () => ({ bal: { v: 0, r: 0n }, holds: {}, claims: {}, boxes: [] });

// With the seed: the new phone reads the memos, takes the account over with a new key AND a new seed, so that
// whoever has the old phone can read nothing that comes later.
export async function restore(account, register, seed, steward) {
  const at = register.log.findLastIndex((e) => e.act.account === account && e.act.kind === "rekey");
  const old = new Wallet(account, register, { seed });
  const book = at < 0 ? empty() : unpack(fromSelf(seed, register.log[at].act.memo));
  // A claim is made by the other person, whose memo is closed to us, but its note is ours.
  // It may have been sealed to a phone before the last one, so the wallet tries every key it has had.
  old.book = book;
  const find = (act) => (act.account === account ? opening(fromSelf(seed, act.memo)) : old.read(act.note, act.amount ?? act.max));
  rebuild(book, register.log, account, find, at);
  book.boxes.push(old.boxText); // a claim that is still open was sealed to the old phone
  return takeOver(account, register, book, steward);
}
async function takeOver(account, register, book, steward) {
  const next = new Wallet(account, register);
  next.book = book;
  if (!next.agrees()) throw new Error("what was read does not match the register");
  await next.send("rekey", { key: next.signer.did, box: next.box, restored_by: steward.account, memo: toSelf(next.seed, pack(book)) }, undefined, steward);
  return next;
}
// Without the seed: everyone the member dealt with still knows the amount of that one payment. If all of
// them hand it over, the balance can be worked out, and the register can tell that it is right.
export async function restoreFromOthers(account, register, openings, steward) {
  return takeOver(account, register, rebuild(empty(), register.log, account, (_, hash) => openings[hash] ?? (() => { throw new Error("someone's part is missing"); })()), steward);
}
// What one person can give: the amounts of the payments they had with `account`.
export function whatIKnow(wallet, account) {
  const out = {};
  for (const { act } of wallet.register.log) {
    const hash = hashOf(act);
    if (act.kind !== "hold" && act.kind !== "claim") continue;
    const other = act.kind === "hold" ? act.to : wallet.register.log.find((e) => hashOf(e.act) === act.hold).act.account;
    if (act.account === wallet.account && other === account) out[hash] = opening(fromSelf(wallet.seed, act.memo));
    if (act.account === account && other === wallet.account) out[hash] = opening(unseal(wallet.boxSecret, act.note));
  }
  return out;
}
