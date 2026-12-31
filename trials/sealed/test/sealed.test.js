import test from "node:test";
import assert from "node:assert/strict";
import * as s from "../sealed.js";
const ctx = Uint8Array.of(1, 2, 3);
const some = (vs) => { const items = vs.map((v) => ({ v, r: s.randomScalar() })); return { items, Vs: items.map((i) => s.commit(i.v, i.r)) }; };

test("sealed amounts add up, hide equal amounts, and open one way only", () => {
  const [r1, r2] = [s.randomScalar(), s.randomScalar()];
  assert.ok(s.commit(5, r1).add(s.commit(7, r2)).equals(s.commit(12, s.addScalars(r1, r2))));
  assert.ok(!s.commit(5, r1).equals(s.commit(5, r2)));
  assert.ok(!s.commit(5, r1).equals(s.commit(6, r1)));
  assert.ok(!s.H.equals(s.G));
});
test("the edges of the range pass, for one, two and four amounts", () => {
  for (const [vs, bits] of [[[0], 8], [[255], 8], [[0, 65535], 16], [[1, 2, 3, 255], 8], [[0, 2 ** 32 - 1], 32]]) {
    const { items, Vs } = some(vs);
    assert.ok(s.verifyRanges([{ Vs, bits, context: ctx, proof: s.proveRange(items, bits, ctx) }]), `${vs}`);
  }
});
test("an amount outside the range cannot be proved, even by code that tries", () => {
  for (const v of [-1, 256, -600]) {
    const { items, Vs } = some([v, 1]);
    assert.throws(() => s.proveRange(items, 8, ctx));
    const proof = s.prove([{ v: BigInt(v), r: items[0].r }, { v: 1n, r: items[1].r }], 8, ctx);
    assert.ok(!s.verifyRanges([{ Vs, bits: 8, context: ctx, proof }]), `${v}`);
  }
});
test("a proof is for its own amounts, order, size and context, and every part of it counts", () => {
  const { items, Vs } = some([9, 200]), proof = s.proveRange(items, 8, ctx);
  const ok = (j) => s.verifyRanges([{ Vs, bits: 8, context: ctx, proof, ...j }]);
  assert.ok(ok({}));
  assert.ok(!ok({ context: Uint8Array.of(9) }));
  assert.ok(!ok({ Vs: [Vs[1], Vs[0]] }));
  assert.ok(!ok({ Vs: [Vs[0], Vs[1].add(s.G)] }));
  assert.ok(!ok({ bits: 16 }));
  assert.ok(!ok({ proof: proof.slice(0, -32) }));
  for (let at = 0; at < proof.length; at += 32) {
    const bad = proof.slice();
    bad[at] ^= 1;
    assert.ok(!ok({ proof: bad }), `part ${at / 32}`);
  }
});
test("one false proof among good ones is found when they are checked together", () => {
  const jobs = [[1, 2], [3, 4], [5, 6]].map((vs) => { const { items, Vs } = some(vs); return { Vs, bits: 8, context: ctx, proof: s.proveRange(items, 8, ctx) }; });
  assert.ok(s.verifyRanges(jobs));
  const { items } = some([300, 1]);
  const lie = { Vs: items.map((i) => s.commit(i.v, i.r)), bits: 8, context: ctx, proof: s.prove(items.map((i) => ({ v: BigInt(i.v), r: i.r })), 8, ctx) };
  assert.ok(!s.verifyRanges([jobs[0], lie, jobs[2]]));
  assert.ok(!s.verifyRanges([lie, lie]));
});
test("nothing is shown to be nothing, and something is not", () => {
  const r = s.randomScalar(), p = s.proveZero(r, ctx);
  assert.ok(s.verifyZero(s.commit(0, r), ctx, p));
  assert.ok(!s.verifyZero(s.commit(1, r), ctx, p));
  assert.ok(!s.verifyZero(s.commit(1, r), ctx, s.proveZero(r, ctx)));
  assert.ok(!s.verifyZero(s.commit(0, r), Uint8Array.of(7), p));
});
