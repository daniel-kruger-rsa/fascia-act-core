// Does ACT keep moving in communities of these sizes? A year of random requests, in numbers only: no
// signatures. The policy's limits are the real ones. The members are not: they are random, so the
// figures compare one case with another and forecast nothing.
//   node scripts/simulate.js 125,47,42 [--runs 100] [--take-up 100]
// Each member asks for help every two weeks on average, for one to three hours. 15% mostly need help and
// 15% mostly give it. "Refused" is a request the member could not pay for in ACT; free help is not counted.
const LIMIT = 600;
const COVER = 600;
const SHARED = 3000;
const PASS_ON = 1200;

const CASES = [
  ["Members only", {}],
  ["Members adjust", { adjust: 0.5 }],
  ["Shared account, half pass on", { shared: true, passOn: 0.5 }],
  ["Shared account, half pass on, members adjust", { shared: true, passOn: 0.5, adjust: 0.5 }],
  ["The same, and the shared limit grows with the community", { shared: true, passOn: 0.5, adjust: 0.5, sharedLimit: Infinity }],
  ["Shared account at 50 hours, and goods sold mostly by members who are low", { shared: true, passOn: 0.5, adjust: 0.5, goods: 0.5 }],
];

function rng(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function year(size, seed, { adjust = 0, shared = false, passOn = 0, goods = 0, sharedLimit = SHARED }) {
  const R = rng(seed);
  const pick = (weights) => {
    let x = R() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < weights.length; i++) if ((x -= weights[i]) <= 0) return i;
    return weights.length - 1;
  };
  const other = (weights, not) => {
    let i;
    do i = pick(weights); while (i === not);
    return i;
  };
  const few = Math.round(size * 0.15);
  const give = Array.from({ length: size }, (_, i) => (i < few ? 0.25 : i < 2 * few ? 3 : 1));
  const need = Array.from({ length: size }, (_, i) => (i < few ? 2 : i < 2 * few ? 0.4 : 1));
  const willing = give.map(() => R() < passOn);
  const bal = give.map(() => 0);
  const covered = give.map(() => []);
  const gave = new Set();
  const got = new Set();
  const lean = (v, s) => Math.min(3, Math.max(1 / 3, 1 + (s * v) / LIMIT));
  const floor = -Math.min(sharedLimit, size * 120);
  let pot = 0;
  let asked = 0;
  let refused = 0;
  const move = (from, to, n) => { bal[from] -= n; bal[to] += n; gave.add(to); got.add(from); };
  const times = (mean) => Math.floor(mean) + (R() < mean % 1 ? 1 : 0);
  for (let week = 0; week < 52; week++) {
    if (shared) bal.forEach((b, i) => { if (b > PASS_ON && willing[i]) { pot += b - PASS_ON; bal[i] = PASS_ON; } });
    const g = give.map((x, i) => x * lean(bal[i], -adjust));
    const n = need.map((x, i) => x * lean(bal[i], adjust));
    for (let k = times(size / 2); k > 0; k--) {
      const from = pick(n);
      const to = other(g, from);
      const cost = 60 * (1 + Math.floor(R() * 3));
      asked++;
      const short = Math.max(0, cost - Math.max(0, bal[from] + LIMIT));
      if (!short) move(from, to, cost);
      else {
        covered[from] = covered[from].filter((c) => c.week > week - 13);
        if (shared && pot - short >= floor && covered[from].reduce((a, c) => a + c.n, 0) + short <= COVER) {
          covered[from].push({ week, n: short });
          pot -= short;
          bal[from] += short;
          move(from, to, cost);
        } else refused++;
      }
    }
    if (goods) {
      const sell = bal.map((b) => lean(b, -1));
      const buy = bal.map((b) => lean(b, 1));
      for (let k = times(size * goods); k > 0; k--) {
        const from = pick(buy);
        const to = other(sell, from);
        const cost = 15 * (1 + Math.floor(R() * 6));
        if (bal[from] - cost >= -LIMIT) move(from, to, cost);
      }
    }
  }
  if (bal.reduce((a, b) => a + b, pot) !== 0) throw new Error("does not add up to zero");
  return { asked, refused, both: [...gave].filter((i) => got.has(i)).length / size, pot };
}

export function average(size, options, runs) {
  const t = { asked: 0, refused: 0, both: 0, pot: 0 };
  for (let s = 1; s <= runs; s++) {
    const y = year(size, s * 7919, options);
    for (const k of Object.keys(t)) t[k] += y[k];
  }
  return { refused: t.refused / t.asked, both: t.both / runs, pot: t.pot / runs };
}

if (process.argv[1]?.endsWith("simulate.js")) {
  const arg = (name, or) => (process.argv.includes(name) ? Number(process.argv[process.argv.indexOf(name) + 1]) : or);
  const sizes = (process.argv[2] ?? "60").split(",").map(Number);
  const runs = arg("--runs", 100);
  const takeUp = arg("--take-up", 100) / 100;
  const using = sizes.map((s) => Math.round(s * takeUp)).filter((s) => s >= 3);
  if (!using.length || using.some((s) => !Number.isSafeInteger(s))) throw new Error("usage: simulate.js 125,47,42 [--runs 100] [--take-up 100]");
  const left = sizes.length - using.length;
  console.log(`${using.length} communities, ${using.reduce((a, b) => a + b, 0)} members, ${runs} runs each${left ? `; ${left} left out with fewer than 3` : ""}`);
  const bands = [["under 15", 0, 15], ["15 to 39", 15, 40], ["40 and over", 40, Infinity]];
  for (const [name, options] of CASES) {
    const seen = new Map();
    const rows = using.map((s) => [s, seen.get(s) ?? seen.set(s, average(s, options, runs)).get(s)]);
    console.log(`\n${name}`);
    for (const [band, lo, hi] of bands) {
      const r = rows.filter(([s]) => s >= lo && s < hi);
      const people = r.reduce((a, [s]) => a + s, 0);
      if (!people) continue;
      const mean = (k) => r.reduce((a, [s, x]) => a + s * x[k], 0) / people;
      console.log(`  ${band.padEnd(12)} ${String(r.length).padStart(2)} communities  refused ${(100 * mean("refused")).toFixed(0).padStart(3)}%  gave and received ${(100 * mean("both")).toFixed(0).padStart(3)}%`);
    }
  }
}
