import { detect, follow, tally } from "../frontend/src/scanCalc.ts";
import assert from "node:assert";
const M = 60_000, T = 1_700_000_100_000 - (1_700_000_100_000 % (15 * M)), N = 1000;
const flat = (n) => Array.from({ length: n }, (_, i) => ({ t: T + i * M, o: 100, h: 100.05, l: 99.95, c: 100 + (i % 2 ? 0.01 : -0.01), v: 10, b: 5 }));
const oi = (ms) => 1000 + (ms - T) / M * 0.2;               // +0.1% in 5 minutes
const mins = flat(N);
mins[N - 500].l = 99.5; // the low of the 12 hours before: not reached by the run
mins.push({ t: T + N * M, o: 100, h: 100.12, l: 99.9, c: 100.1, v: 20, b: 8 }, { t: T + (N + 1) * M, o: 100.1, h: 100.25, l: 100.05, c: 100.2, v: 20, b: 8 });
const g = detect(mins, 1, 2, "usual", 1, oi);
assert(g && g.long && g.n === 2 && Math.abs(g.stop - 99.9 + 0.01) < 0.001 && g.delta < 0 && !g.swept);
assert.equal(detect(mins, 1, 3, "usual", 1, oi), null);       // only two in a row
assert.equal(detect(mins, 1, 2, "usual", -1, oi), null);      // open interest rises, falling was asked for
assert.equal(detect(mins, 1, 2, "very", 1, oi), null);        // volume twice the usual is not three times
assert.equal(detect(mins, 1, 2, "usual", 1, () => undefined), null);
const down = mins.map((x) => ({ ...x, o: 200 - x.o, h: 200 - x.l, l: 200 - x.h, c: 200 - x.c, b: x.v - x.b }));
assert.equal(detect(down, 1, 2, "usual", 1, oi).long, false); // the mirror image
mins.push({ t: T + (N + 2) * M, o: 100.2, h: 100.35, l: 100.15, c: 100.3, v: 20, b: 8 });
assert.equal(detect(mins, 1, 2, "usual", 1, oi), null);       // the same run goes on: no second message
assert(detect(mins, 1, 3, "usual", 1, oi));
const taken = mins.slice(0, N + 2).map((x, i) => (i === N - 60 ? { ...x, l: 99 } : x));
assert.equal(detect(taken, 1, 2, "usual", 1, oi).swept, true);
// following: 100.2 with a stop of 0.31
const s = { ...g, id: "a", sym: "X", best: 0, end: null, seen: g.t - M }, bar = (i, h, l) => ({ t: g.t + i * M, o: 0, h, l, c: 0, v: 0, b: 0 });
follow(s, bar(-1, 200, 0)); assert.equal(s.best, 0);
follow(s, bar(0, 101.75, 100)); assert(Math.abs(s.best - 5) < 0.01); follow(s, bar(1, 110, 99)); assert(s.end === "stop" && s.best < 5.01);
const y = tally([s, { ...s, best: 0.4 }, { ...s, end: null, best: 1 }]);
assert.deepEqual([y.n, y.open, y.at[0].share, y.at[0].r], [2, 1, 0.5, 1]);
console.log("ok");
