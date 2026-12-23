import { zonesOf, findZones, pickStep } from "../frontend/src/zeroCalc.ts";
import assert from "node:assert";
// up candle 100..112, nobody sold at 104..107
const s = Array.from({ length: 13 }, (_, k) => (k >= 4 && k <= 7 ? 0 : 1)), b = Array(13).fill(1);
const up = { r0: 100, b, s };
assert.deepEqual(zonesOf(up, 1, 1, 100, 112, 1), [[104, 108]]);
assert.deepEqual(zonesOf(up, 1, 1, 112, 100, 1), []);            // down candle: its buys are whole
assert.deepEqual(zonesOf({ r0: 100, b: s, s: b }, 1, 1, 112, 100, 1), [[104, 108]]);
assert.deepEqual(zonesOf(up, 1, 1, 100, 108, 1), []);            // too close to the close
assert.deepEqual(zonesOf(up, 5, 1, 100, 112, 0), []);            // rows of 5 ticks: no hole
const e = [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0];               // one-sided ends: only what is left without the last row, too short
assert.deepEqual(zonesOf({ r0: 100, b, s: e }, 1, 1, 100, 112, 0), []);
const c = { t: [0, 60, 120, 180], o: [100, 112, 113, 112], h: [112, 114, 114, 112], l: [100, 111, 112, 107], c: [112, 113, 112, 108] };
const f = new Map([[0, up]]);
assert.equal(findZones(c, f, 1, 1)[0].test, 180);
c.l[3] = 109; assert.equal(findZones(c, f, 1, 1)[0].test, null);
assert.equal(pickStep(c, f, 1, 1), 1); assert(pickStep(c, f, 1, 0.5) > 1); // one zone in one candle is too many: larger rows
console.log("ok");
