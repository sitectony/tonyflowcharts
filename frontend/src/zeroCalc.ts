// Zero prints: a stretch of prices inside a finished candle where one side did not trade at all.
//   up candle: rows nobody sold in (buyers ran through)   down candle: rows nobody bought in
// The outermost row at each end is left out: it is one-sided in every candle.

export interface Dense { r0: number; b: ArrayLike<number>; s: ArrayLike<number> } // rows of one tick, from r0 upwards
export interface Bars { t: number[]; o: number[]; h: number[]; l: number[]; c: number[] }
export interface Zone { i: number; t: number; up: boolean; lo: number; hi: number; test: number | null } // test = time of the candle that came back

export const MIN_ROWS = 3;
const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];

/** Zones of one candle with rows of `m` ticks. `gap` = how far from the close a zone must be (price). */
export function zonesOf(fp: Dense, m: number, tick: number, open: number, close: number, gap: number): [number, number][] {
  const up = close > open;
  if (close === open || !fp.b.length) return [];
  const none = up ? fp.s : fp.b;
  const a = Math.floor(fp.r0 / m), z = Math.floor((fp.r0 + fp.b.length - 1) / m), n = z - a + 1;
  if (n < MIN_ROWS + 2) return [];
  const v = new Float64Array(n);
  for (let k = 0; k < none.length; k++) v[Math.floor((fp.r0 + k) / m) - a] += none[k];
  const out: [number, number][] = [];
  let from = -1;
  for (let k = 1; k < n; k++) {
    const zero = k < n - 1 && v[k] === 0;
    if (zero && from < 0) from = k;
    if (!zero && from >= 0) {
      const lo = (a + from) * m * tick, hi = (a + k) * m * tick;
      if (k - from >= MIN_ROWS && (up ? close - hi : lo - close) >= gap) out.push([lo, hi]);
      from = -1;
    }
  }
  return out;
}

/** Typical candle height around each candle (median of the 120 before it). */
export function typical(c: Bars, i: number): number {
  const x: number[] = [];
  for (let k = Math.max(0, i - 120); k < i; k++) x.push(c.h[k] - c.l[k]);
  x.sort((p, q) => p - q);
  return x.length ? x[x.length >> 1] : c.h[i] - c.l[i];
}

/** Row height (in ticks) at which about `share` of the candles have a zone: the smallest one that is not more. */
export function pickStep(c: Bars, fps: Map<number, Dense>, tick: number, share: number): number {
  for (const m of STEPS) {
    let n = 0;
    for (const [i, fp] of fps) n += zonesOf(fp, m, tick, c.o[i], c.c[i], 0.3 * typical(c, i)).length;
    if (n <= fps.size * share) return m;
  }
  return STEPS[STEPS.length - 1];
}

/** All zones, each with the first later candle that reached it. */
export function findZones(c: Bars, fps: Map<number, Dense>, m: number, tick: number): Zone[] {
  const out: Zone[] = [];
  for (const [i, fp] of fps) {
    for (const [lo, hi] of zonesOf(fp, m, tick, c.o[i], c.c[i], 0.3 * typical(c, i))) {
      const up = c.c[i] > c.o[i];
      let test: number | null = null;
      for (let j = i + 1; j < c.t.length; j++) if (up ? c.l[j] <= hi : c.h[j] >= lo) { test = c.t[j]; break; }
      out.push({ i, t: c.t[i], up, lo, hi, test });
    }
  }
  return out;
}
