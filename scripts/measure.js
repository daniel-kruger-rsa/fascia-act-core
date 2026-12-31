// Sizes and times on this machine, with software keys. A phone is slower, and has to be measured itself.
import { replay } from "../src/index.js";
import { world } from "../test/world.js";
const w = await world("measure");
const one = await w.pay("vusi", "gugu", 60);
const size = w.log.slice(-4).reduce((n, e) => n + JSON.stringify(e).length, 0);
for (let i = 0; i < 289; i++) await w.pay(i % 2 ? "vusi" : "gugu", i % 2 ? "gugu" : "vusi", 60);
const cut = w.log.length;
for (let i = 0; i < 10; i++) await w.pay(i % 2 ? "vusi" : "gugu", i % 2 ? "gugu" : "vusi", 60);
const input = (entries) => ({ communityId: w.id, communityKey: w.community.did, entries });
const time = (f) => { const t = performance.now(); const r = f(); return [Math.round(performance.now() - t), r]; };
const [full, state] = time(() => replay(input(w.log.slice(0, cut))));
const [next] = time(() => replay(input(w.log.slice(cut)), state));
console.log(`one payment, four acts: ${size} bytes`);
console.log(`290 payments: ${full} ms (${(full / cut).toFixed(1)} ms an act); the next 10: ${next} ms`);
console.log(`the state a witness keeps: ${JSON.stringify(state).length} bytes`);
void one;
