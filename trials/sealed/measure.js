// Sizes, and times in this computer's JavaScript. For a phone see phone/run.sh.
import { start, pay } from "./test/world.js";
import { witness } from "./ledger.js";
const w = await start("vusi", "gugu");
await pay(w.vusi, w.gugu, 60);
const size = (e) => JSON.stringify(e).length;
console.log("one payment:", w.register.log.slice(2).map((e) => `${e.act.kind} ${size(e)}`).join(", "), "=", w.register.log.slice(2).reduce((n, e) => n + size(e), 0), "bytes");
for (let i = 0; i < 24; i++) await pay(i % 2 ? w.vusi : w.gugu, i % 2 ? w.gugu : w.vusi, 60);
const t = performance.now();
witness(w.register.log);
console.log(`a witness checks 25 payments in ${Math.round(performance.now() - t)} ms`);
