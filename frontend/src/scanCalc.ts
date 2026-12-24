// Absorption series: candles in a row that close higher although market sellers prevailed in each of them (or close
// lower although buyers prevailed). With open interest rising it is new positions that are being absorbed, with open
// interest falling it is closing and liquidations. The rules here are the ones tested in research/three.py.

export interface Min { t: number; o: number; h: number; l: number; c: number; v: number; b: number } // 1-minute candle, t in ms; b = bought at market
export type Strength = "usual" | "strong" | "very";
/** Each candle: volume in medians of the last day, |delta| as a share of its volume; the run: open interest change, %. */
export const STRENGTH: Record<Strength, { vol: number; delta: number; oi: number }> = {
  usual: { vol: 1, delta: 0.05, oi: 0.05 }, strong: { vol: 1.5, delta: 0.05, oi: 0.1 }, very: { vol: 3, delta: 0.1, oi: 0.2 },
};
export interface Found { long: boolean; n: number; tf: number; t: number; price: number; stop: number; oi: number; delta: number; vol: number; swept: boolean }
export interface Signal extends Found { id: string; sym: string; best: number; end: "stop" | "time" | null; seen: number; took?: boolean }

const M = 60_000;
export const HOLD = 1440 * M;          // a signal is followed for a day
const OI_SPAN_1M = 5 * M;              // on 1 minute: open interest over the 5 minutes that end with the run

export function candles(mins: Min[], tf: number): Min[] {
  if (tf === 1) return mins;
  const out: Min[] = [], w = tf * M;
  for (const x of mins) {
    const t = Math.floor(x.t / w) * w, k = out[out.length - 1];
    if (k && k.t === t) { k.h = Math.max(k.h, x.h); k.l = Math.min(k.l, x.l); k.c = x.c; k.v += x.v; k.b += x.b; } else out.push({ ...x, t });
  }
  return out;
}
const median = (x: number[]) => { const s = x.slice().sort((a, b) => a - b); return s.length ? s[s.length >> 1] : Infinity; };

/** Does a run of n candles end with candle i? Returns the open interest change (%) or null. */
function run(k: Min[], i: number, n: number, tf: number, sd: 1 | -1, s: Strength, od: 1 | -1, med: number, oiAt: (ms: number) => number | undefined): number | null {
  const q = STRENGTH[s];
  if (i - n + 1 < 0) return null;
  for (let j = i - n + 1; j <= i; j++) {
    const x = k[j], d = 2 * x.b - x.v;
    if ((x.c - x.o) * sd <= 0 || d * sd >= 0 || x.v < q.vol * med || Math.abs(d) < q.delta * x.v) return null;
    if (j > i - n + 1 && ((x.c - k[j - 1].c) * sd <= 0 || x.t - k[j - 1].t !== tf * M)) return null;
  }
  const end = k[i].t + tf * M, a = oiAt(end), b = oiAt(end - (tf === 1 ? OI_SPAN_1M : n * tf * M));
  if (!a || !b) return null;
  const pct = ((a - b) / b) * 100;
  return pct * od > q.oi ? pct : null;
}

/** Has a run just been completed by the last candle? `mins` = finished 1-minute candles, the last one ends at a candle's end. */
export function detect(mins: Min[], tf: number, n: number, s: Strength, od: 1 | -1, oiAt: (ms: number) => number | undefined): Found | null {
  const last = mins[mins.length - 1];
  if (!last || (last.t + M) % (tf * M) !== 0) return null;
  const k = candles(mins, tf), i = k.length - 1, day = Math.floor(1440 / tf);
  if (k.length < 50) return null;
  const med = median(k.slice(Math.max(0, i - day), i).map((x) => x.v)), medBefore = median(k.slice(Math.max(0, i - 1 - day), i - 1).map((x) => x.v));
  for (const sd of [1, -1] as const) {
    const oi = run(k, i, n, tf, sd, s, od, med, oiAt);
    if (oi === null || run(k, i - 1, n, tf, sd, s, od, medBefore, oiAt) !== null) continue; // (once per run)
    const part = k.slice(i - n + 1, i + 1), price = k[i].c, stop = (sd > 0 ? part[0].l : part[0].h) - sd * price * 1e-4;
    const risk = ((price - stop) * sd) / price;
    if (risk < 5e-4 || risk > 0.03) continue; // (no room for a stop, or far too much)
    // liquidity taken: in the last 3 hours the price went beyond the 12 hours before them, and it is back
    const near = mins.slice(-180), far = mins.slice(-900, -180);
    let swept = false;
    if (far.length >= 600) {
      const f = sd > 0 ? Math.min(...far.map((x) => x.l)) : Math.max(...far.map((x) => x.h));
      swept = sd > 0 ? Math.min(...near.map((x) => x.l)) < f && price > f : Math.max(...near.map((x) => x.h)) > f && price < f;
    }
    return { long: sd > 0, n, tf, t: k[i].t + tf * M, price, stop, oi, delta: part.reduce((a, x) => a + (2 * x.b - x.v) * x.c, 0), vol: part.reduce((a, x) => a + x.v, 0) / n / med, swept };
  }
  return null;
}

/** Follow a signal with the next finished 1-minute candle: the best move so far in stops (R), until the stop. */
export function follow(g: Signal, x: Min): boolean {
  if (g.end || x.t < g.t || x.t <= g.seen) return false;
  g.seen = x.t;
  const sd = g.long ? 1 : -1, risk = Math.abs(g.price - g.stop);
  if (sd > 0 ? x.l <= g.stop : x.h >= g.stop) { g.end = "stop"; return true; } // (both in one minute: the stop counts)
  g.best = Math.max(g.best, (sd * ((sd > 0 ? x.h : x.l) - g.price)) / risk);
  if (x.t + M >= g.t + HOLD) g.end = "time";
  return true;
}

/** Of the finished signals: how many reached 3, 5 and 10 stops before the stop, and what such a target made on average (R). */
export function tally(list: Signal[]) {
  const done = list.filter((g) => g.end || g.best >= 10);
  return { n: done.length, open: list.length - done.length, at: [3, 5, 10].map((k) => {
    const hit = done.filter((g) => g.best >= k).length, stopped = done.filter((g) => g.best < k && g.end === "stop").length;
    return { k, share: done.length ? hit / done.length : 0, r: done.length ? (hit * k - stopped) / done.length : 0 };
  }) };
}
