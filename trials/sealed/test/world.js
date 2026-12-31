import assert from "node:assert/strict";
import { Register, Wallet } from "../ledger.js";
export async function start(...names) {
  const register = new Register(), w = { register };
  for (const n of names) await (w[n] = new Wallet(n, register)).open();
  return w;
}
export async function pay(from, to, v, hold = v) {
  const h = await from.hold(to.account, hold);
  const c = await to.claim(h.entry, v, hold);
  const r = await from.release(c.entry, v);
  await to.receive([r.entry]);
  return { h, c, r };
}
export const refused = (code, f) => assert.rejects(f, (e) => e.code === code || assert.fail(`expected ${code}: ${e.stack}`));
