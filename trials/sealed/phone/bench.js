// The slow steps, one by one. Medians, after a warm-up.
import { softwareKey, verifySignature } from "@fascia/passport-core";
import * as s from "../sealed.js";
const ctx = Uint8Array.of(1);
const time = (label, n, f) => {
  f();
  const t = [];
  for (let i = 0; i < n; i++) { const a = performance.now(); f(); t.push(performance.now() - a); }
  t.sort((a, b) => a - b);
  console.log(`${label}: ${t[n >> 1].toFixed(1)} ms (slowest ${t[n - 1].toFixed(1)})`);
};
const t0 = performance.now();
s.commit(1, 1n);
console.log(`start-up, first sealed amount: ${(performance.now() - t0).toFixed(0)} ms`);
const sk = new Uint8Array(32).fill(7), msg = new Uint8Array(400).fill(3);
const key = softwareKey("P-256", sk);
key.sign(msg).then((sig) => {
  time("check one P-256 signature", 5, () => { if (!verifySignature(key.did, msg, sig)) throw new Error("sig"); });
  time("seal one amount", 5, () => s.commit(120, s.randomScalar()));
  for (const bits of [16, 32]) {
    const items = [{ v: 120, r: s.randomScalar() }, { v: 480, r: s.randomScalar() }];
    const Vs = items.map((i) => s.commit(i.v, i.r));
    let proof;
    time(`make a proof of two amounts, ${bits} bits`, 3, () => { proof = s.proveRange(items, bits, ctx); });
    const job = { Vs, bits, context: ctx, proof };
    time(`check that proof`, 3, () => { if (!s.verifyRanges([job])) throw new Error("proof"); });
    time(`check 20 such proofs together`, 1, () => { if (!s.verifyRanges(Array(20).fill(job))) throw new Error("batch"); });
  }
  console.log("done");
}).catch((e) => console.log("FAILED " + e.stack));
