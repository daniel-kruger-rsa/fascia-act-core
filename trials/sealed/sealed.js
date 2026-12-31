// TRIAL. Not reviewed by a cryptographer; never use it for a real ledger.
//
// A sealed amount is a Pedersen commitment, v*G + r*H on ristretto255: nobody learns v from it, nobody can
// open it to another v, and two of them add up to the sealed sum. A range proof (Bulletproofs, Bünz et al.
// 2018) shows that sealed amounts lie between 0 and 2^bits - 1 and nothing else about them.
import { ristretto255, ristretto255_hasher } from "@noble/curves/ed25519.js";
import { pippenger } from "@noble/curves/abstract/curve.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { utf8ToBytes, concatBytes, randomBytes } from "@noble/hashes/utils.js";

export const Point = ristretto255.Point;
const Fn = Point.Fn;
const mod = (x) => Fn.create(x);
const DOMAIN = "fascia-act-sealed-trial/1";
const point = (label) => ristretto255_hasher.hashToCurve(utf8ToBytes(`${DOMAIN} ${label}`), { DST: DOMAIN });
export const G = Point.BASE;
export const H = point("H");
export const ZERO = Point.ZERO;
const gens = { g: [], h: [] };
function generators(n) {
  while (gens.g.length < n) {
    gens.g.push(point(`g${gens.g.length}`));
    gens.h.push(point(`h${gens.h.length}`));
  }
  return { gs: gens.g.slice(0, n), hs: gens.h.slice(0, n) };
}

const wide = (bytes) => mod(BigInt("0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")));
export const randomScalar = () => wide(randomBytes(64));
export const scalarFrom = (...parts) => wide(sha512(concatBytes(...parts.map((p) => (typeof p === "string" ? utf8ToBytes(p) : p)))));
// Noble's checked multiplication refuses 0, so that is dealt with here.
const times = (p, s) => (mod(s) === 0n ? ZERO : p.multiply(mod(s)));
function msm(points, scalars) {
  const p = [], s = [];
  scalars.forEach((x, i) => {
    const m = mod(x);
    if (m !== 0n) { p.push(points[i]); s.push(m); }
  });
  return p.length ? pippenger(Point, p, s) : ZERO;
}
export const commit = (v, r) => times(G, BigInt(v)).add(times(H, r));

// Fiat-Shamir: every challenge depends on the context and on everything sent before it.
class Transcript {
  constructor(label, context) {
    this.state = sha512(concatBytes(utf8ToBytes(`${DOMAIN} ${label}\0`), sha512(context)));
  }
  add(...items) {
    for (const x of items) this.state = sha512(concatBytes(this.state, x));
  }
  challenge() {
    this.state = sha512(concatBytes(this.state, utf8ToBytes("challenge")));
    const c = wide(this.state);
    if (c === 0n) throw new Error("zero challenge");
    return c;
  }
}
const powers = (x, n) => { const out = [1n]; while (out.length < n) out.push(mod(out[out.length - 1] * x)); return out; };
const inner = (a, b) => mod(a.reduce((s, x, i) => s + x * b[i], 0n));
const isPow2 = (n) => n > 0 && (n & (n - 1)) === 0;
const start = (bits, Vs, context) => {
  const t = new Transcript("range", context);
  t.add(Uint8Array.of(bits, Vs.length), ...Vs.map((V) => V.toBytes()));
  return t;
};

// items: [{ v, r }], as many as a power of two. Returns the proof's bytes.
export function proveRange(items, bits, context) {
  const m = items.length, N = bits * m;
  if (![8, 16, 32].includes(bits) || !isPow2(m)) throw new Error("bad size");
  const vs = items.map((i) => BigInt(i.v));
  if (vs.some((v) => v < 0n || v >> BigInt(bits))) throw new Error("not in range");
  return prove(items.map((i, j) => ({ v: vs[j], r: i.r })), bits, context, N);
}
// Kept apart so that a test can ask for a false proof.
export function prove(items, bits, context, N = bits * items.length) {
  const { gs, hs } = generators(N);
  const t = start(bits, items.map((i) => commit(mod(i.v), i.r)), context);
  const aL = items.flatMap(({ v }) => Array.from({ length: bits }, (_, i) => (BigInt.asUintN(bits, v) >> BigInt(i)) & 1n));
  const aR = aL.map((b) => mod(b - 1n));
  const rnd = () => Array.from({ length: N }, randomScalar);
  const [alpha, rho, sL, sR] = [randomScalar(), randomScalar(), rnd(), rnd()];
  const bases = [H, ...gs, ...hs];
  const A = msm(bases, [alpha, ...aL, ...aR]);
  const S = msm(bases, [rho, ...sL, ...sR]);
  t.add(A.toBytes(), S.toBytes());
  const y = t.challenge(), z = t.challenge();
  const yn = powers(y, N), zs = powers(z, items.length + 3);
  const l0 = aL.map((a) => mod(a - z));
  const r0 = aR.map((a, i) => mod(yn[i] * (a + z) + zs[2 + Math.floor(i / bits)] * (1n << BigInt(i % bits))));
  const r1 = sR.map((s, i) => mod(yn[i] * s));
  const t1 = mod(inner(l0, r1) + inner(sL, r0)), t2 = inner(sL, r1);
  const [tau1, tau2] = [randomScalar(), randomScalar()];
  const T1 = commit(t1, tau1), T2 = commit(t2, tau2);
  t.add(T1.toBytes(), T2.toBytes());
  const x = t.challenge();
  let a = l0.map((l, i) => mod(l + sL[i] * x)), b = r0.map((r, i) => mod(r + r1[i] * x));
  const that = inner(a, b);
  const taux = mod(tau2 * x * x + tau1 * x + items.reduce((s, i, j) => s + zs[2 + j] * i.r, 0n));
  const mu = mod(alpha + rho * x);
  const head = [that, taux, mu].map((s) => Fn.toBytes(s));
  t.add(...head);
  const w = t.challenge();
  // The inner-product argument. The generators stay as they are and their scalars are folded instead.
  const yInv = powers(Fn.inv(y), N);
  let cg = Array(N).fill(1n), ch = yInv.slice();
  const LR = [];
  for (let n = N; n > 1; n /= 2) {
    const k = n / 2;
    const lg = [], lh = [], rg = [], rh = [];
    for (let i = 0; i < N; i++) {
      const p = i % n, low = p < k;
      lg.push(low ? 0n : a[p - k] * cg[i]);
      lh.push(low ? b[p + k] * ch[i] : 0n);
      rg.push(low ? a[p + k] * cg[i] : 0n);
      rh.push(low ? 0n : b[p - k] * ch[i]);
    }
    const [aLo, aHi, bLo, bHi] = [a.slice(0, k), a.slice(k), b.slice(0, k), b.slice(k)];
    const L = msm([G, ...gs, ...hs], [w * inner(aLo, bHi), ...lg, ...lh]).toBytes();
    const R = msm([G, ...gs, ...hs], [w * inner(aHi, bLo), ...rg, ...rh]).toBytes();
    LR.push(L, R);
    t.add(L, R);
    const u = t.challenge(), ui = Fn.inv(u);
    a = aLo.map((q, i) => mod(q * u + aHi[i] * ui));
    b = bLo.map((q, i) => mod(q * ui + bHi[i] * u));
    cg = cg.map((c, i) => mod(c * (i % n < k ? ui : u)));
    ch = ch.map((c, i) => mod(c * (i % n < k ? u : ui)));
  }
  return concatBytes(A.toBytes(), S.toBytes(), T1.toBytes(), T2.toBytes(), ...head, Fn.toBytes(a[0]), Fn.toBytes(b[0]), ...LR);
}

// Checks any number of proofs in one sum, each weighted by a random number, so that false ones cannot
// cancel out. jobs: [{ Vs, bits, context, proof }].
export function verifyRanges(jobs) {
  try {
    const maxN = Math.max(1, ...jobs.map((j) => j.bits * j.Vs.length));
    const { gs, hs } = generators(maxN);
    const sg = Array(maxN).fill(0n), sh = Array(maxN).fill(0n);
    let cG = 0n, cH = 0n;
    const points = [], scalars = [];
    const put = (p, s) => { points.push(p); scalars.push(mod(s)); };
    for (const { Vs, bits, context, proof } of jobs) {
      const m = Vs.length, N = bits * m, rounds = Math.log2(N);
      if (![8, 16, 32].includes(bits) || !isPow2(m) || proof.length !== 32 * (9 + 2 * rounds)) return false;
      const at = (i) => proof.subarray(32 * i, 32 * i + 32);
      const P = (i) => Point.fromBytes(at(i)), F = (i) => Fn.fromBytes(at(i));
      const [A, S, T1, T2] = [P(0), P(1), P(2), P(3)];
      const [that, taux, mu, a, b] = [F(4), F(5), F(6), F(7), F(8)];
      const t = start(bits, Vs, context);
      t.add(at(0), at(1));
      const y = t.challenge(), z = t.challenge();
      t.add(at(2), at(3));
      const x = t.challenge();
      t.add(at(4), at(5), at(6));
      const w = t.challenge();
      const us = [], Ls = [], Rs = [];
      for (let i = 0; i < rounds; i++) {
        Ls.push(P(9 + 2 * i)); Rs.push(P(10 + 2 * i));
        t.add(at(9 + 2 * i), at(10 + 2 * i));
        us.push(t.challenge());
      }
      const uis = us.map((u) => Fn.inv(u));
      const e = randomScalar(), c = randomScalar();
      const yn = powers(y, N), yi = powers(Fn.inv(y), N), zs = powers(z, m + 3);
      // e * ( P - a<s,G> - b<1/s,H'> - ab*wG + sum u²L + sum u⁻²R ) = 0
      put(A, e); put(S, e * x);
      cH -= e * mu;
      cG += e * w * mod(that - a * b);
      for (let i = 0; i < N; i++) {
        let s = 1n, si = 1n;
        for (let r = 0; r < rounds; r++) {
          const low = i % (N >> r) < N >> (r + 1);
          s = mod(s * (low ? uis[r] : us[r]));
          si = mod(si * (low ? us[r] : uis[r]));
        }
        sg[i] = mod(sg[i] + e * mod(-z - a * s));
        sh[i] = mod(sh[i] + e * mod(z + yi[i] * mod(zs[2 + Math.floor(i / bits)] * (1n << BigInt(i % bits)) - b * si)));
      }
      us.forEach((u, i) => { put(Ls[i], e * mod(u * u)); put(Rs[i], e * mod(uis[i] * uis[i])); });
      // c * ( tG + taux H - delta G - sum z^(2+j) V - xT1 - x²T2 ) = 0
      const delta = mod((z - zs[2]) * yn.reduce((q, k) => q + k, 0n) - Vs.reduce((q, _, j) => q + zs[3 + j], 0n) * ((1n << BigInt(bits)) - 1n));
      cG += c * mod(that - delta);
      cH += c * taux;
      Vs.forEach((V, j) => put(V, -c * zs[2 + j]));
      put(T1, -c * x); put(T2, -c * mod(x * x));
    }
    return msm([G, H, ...gs, ...hs, ...points], [cG, cH, ...sg, ...sh, ...scalars]).equals(ZERO);
  } catch {
    return false;
  }
}

// Shows that a sealed amount is exactly nothing, without giving away what seals it (Schnorr over H).
export function proveZero(r, context) {
  const k = randomScalar(), R = times(H, k).toBytes();
  const t = new Transcript("zero", context);
  t.add(times(H, r).toBytes(), R);
  return concatBytes(R, Fn.toBytes(mod(k + t.challenge() * r)));
}
export function verifyZero(C, context, proof) {
  try {
    if (proof.length !== 64) return false;
    const R = proof.subarray(0, 32);
    const t = new Transcript("zero", context);
    t.add(C.toBytes(), R);
    return times(H, Fn.fromBytes(proof.subarray(32))).equals(Point.fromBytes(R).add(times(C, t.challenge())));
  } catch {
    return false;
  }
}
export const addScalars = (...xs) => mod(xs.reduce((a, b) => a + b, 0n));
export const scalarBytes = (s) => Fn.toBytes(mod(s));
export const scalarOf = (b) => Fn.fromBytes(b);
export const field = Fn;
