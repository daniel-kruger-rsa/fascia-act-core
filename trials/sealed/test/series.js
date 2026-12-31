// Random payments beside a plain ledger with the same rules: they must never differ. Two series, run side by side.
import assert from "node:assert/strict";
import { witness } from "../ledger.js";
import { pay, start } from "./world.js";
export const series = async (seed) => {
  let x = seed;
  const rnd = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
  const names = ["a", "b", "c", "d"], w = await start(...names);
  const plain = { a: 0, b: 0, c: 0, d: 0 };
  let shared = 0, covered = 0;
  for (let i = 0; i < 20; i++) {
    const from = names[rnd(2)], to = names[2 + rnd(2)], back = rnd(4) === 0, [p, q] = back ? [to, from] : [from, to];
    const max = 1 + rnd(450), v = 1 + rnd(max), short = Math.max(0, max - (plain[p] + 600));
    if ((w.register.covered[p] ?? 0) + short > 600) continue;
    await pay(w[p], w[q], v, max);
    const used = Math.max(0, v - (max - short));
    plain[p] -= v - used; plain[q] += v; shared -= used; covered += used > 0;
    assert.deepEqual([w[p].balance, w[q].balance, w.register.shared], [plain[p], plain[q], shared]);
    assert.ok(w[p].agrees() && w[q].agrees());
  }
  assert.ok(covered > 0, "the series never needed the shared account");
  assert.ok(witness(w.register.log).addsUp());
};
