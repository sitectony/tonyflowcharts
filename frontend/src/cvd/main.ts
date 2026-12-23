// CVD by exchange: a separate window next to the main chart.
// Price (Binance futures) on top, then one pane of cumulative delta per exchange, plus "all spot" and "all futures".

import {
  CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, createChart,
  type CandlestickData, type ISeriesApi, type Time, type UTCTimestamp,
} from "lightweight-charts";
import { OI_SOURCES, SOURCES, minuteKlines, unit, type Kind, type OiPoint, type OiSource, type Source, type State, type Trade } from "./feeds";
import { loadTimeZone, offsetAt, setTimeZone } from "../tz";
import { WEB } from "../mode";
import { WEB_SYMBOLS } from "../web/service";
import { BigPrimitive, BigTrades, FILTERS, tapeHtml } from "./big";
import { dayOf, getDays, prune, putDay } from "./db";
import { SIZE_FILTERS, Walls, WallsPrimitive } from "./walls";
import { langSwitch, t, translatePage } from "../i18n";
import { legendHtml } from "./legend";
import { CvdAlerts } from "./alerts";
import { positionText } from "./big";
import { tour } from "./tour";
import { ui } from "./ui";
import "./cvd.css";

const C = { up: "#66e466", down: "#a07bc1", grid: "#202020", text: "#8b949e", border: "#2a2a2a" };
const MIN = 60_000, DAY = 86_400_000;
const KEEP_CHOICES = [3, 7, 14, 30];
const TFS: [string, number][] = [["1m", 1], ["5m", 5], ["15m", 15], ["1h", 60]];

/** One minute of trades: buy and sell volume, and the lowest / highest running delta inside the minute. */
interface Min { b: number; s: number; lo: number; hi: number }
type Minutes = Map<number, Min>;

/** One minute of open interest: open, high, low, close (coins). */
type OiMin = [number, number, number, number];

interface Pane {
  id: string; name: string; kind: Kind | "sum" | "oi" | "oisum" | "prem";
  px?: Map<number, number>; // last trade price of each minute (Coinbase and Binance: for the Coinbase premium)
  oi?: OiSource;
  oiMin: Map<number, OiMin>;
  src?: Source;
  state: State | "sum";
  note?: string;
  minutes: Minutes;
  cutoff: number;           // trades before this time are already in the klines history
  series?: ISeriesApi<"Candlestick">;
  label?: HTMLDivElement;
  stop?: () => void;
  shown: number;            // bars last given to the chart
  lastBars?: CandlestickData<UTCTimestamp>[];
  dirty: Set<number>;       // days changed since the last save
}

const $ = (id: string) => document.getElementById(id)!;
const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } },
};

setTimeZone(loadTimeZone());
const params = new URLSearchParams(location.search);
const symbols = WEB ? WEB_SYMBOLS.filter((s) => s !== "QQQUSDT") : /* (NASDAQ: no other exchanges to compare) */ ["BTCUSDT", "ETHUSDT", "SOLUSDT", "ZECUSDT", "HYPEUSDT", "LITUSDT", "1000PEPEUSDT"];
let symbol = (params.get("s") || store.get("tfc-cvd-symbol", "BTCUSDT")).toUpperCase();
if (!symbols.includes(symbol)) symbol = "BTCUSDT";
let tf = store.get("tfc-cvd-tf", 5);
let keepDays: number = store.get("tfc-cvd-keep", 30);    // history kept in this browser (days)
let reset: "day" | "none" = store.get("tfc-cvd-reset", "day");
const DEFAULT_ON = ["bnf", "bns", "byf", "cb", "hl", "spot", "perp", "oi-all"];
let on: string[] = store.get("tfc-cvd-on", DEFAULT_ON);
if (!store.get("tfc-cvd-prem-added", false)) { // the Coinbase premium came later: show it once
  if (!on.includes("prem")) on.push("prem");
  store.set("tfc-cvd-prem-added", true); store.set("tfc-cvd-on", on);
}
if (!store.get("tfc-cvd-oi-added", false)) { // open interest came later: show its total once to those who already use the window
  if (!on.includes("oi-all")) on.push("oi-all");
  store.set("tfc-cvd-oi-added", true); store.set("tfc-cvd-on", on);
}

// price candles: minute OHLC from Binance futures
let price = new Map<number, [number, number, number, number]>();

const chart = createChart($("chart"), {
  autoSize: true,
  layout: {
    background: { type: ColorType.Solid, color: "#141414" }, textColor: C.text,
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif", fontSize: 11, attributionLogo: true,
    panes: { separatorColor: "#2a2a2a", separatorHoverColor: "#2f81f733", enableResize: true },
  },
  grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
  crosshair: { mode: CrosshairMode.Normal, vertLine: { color: "#3a4554", labelBackgroundColor: "#262626" }, horzLine: { color: "#3a4554", labelBackgroundColor: "#262626" } },
  rightPriceScale: { borderColor: C.border, minimumWidth: 72 },
  timeScale: { borderColor: C.border, timeVisible: true, secondsVisible: false, rightOffset: 4 },
  // times are already moved to the chosen zone's clock (as in the main window)
  localization: { timeFormatter: (t: Time) => new Date(Number(t) * 1000).toISOString().slice(0, 16).replace("T", " ") },
});
const candleStyle = { upColor: C.up, downColor: C.down, borderUpColor: C.up, borderDownColor: C.down, wickUpColor: C.up, wickDownColor: C.down };
const priceSeries = chart.addSeries(CandlestickSeries, { ...candleStyle, priceLineVisible: true }, 0);
const fmtK = (v: number) => {
  const a = Math.abs(v);
  const s = a >= 1e6 ? (a / 1e6).toFixed(2) + "M" : a >= 1e4 ? (a / 1e3).toFixed(1) + "K" : a >= 100 ? a.toFixed(0) : a >= 1 ? a.toFixed(1) : a.toFixed(3);
  return (v < 0 ? "−" : "") + s;
};

/** Open interest moves by a few coins out of tens of thousands: the scale shows whole numbers, grouped. */
const fmtOi = (v: number) => (Math.abs(v) >= 1000 ? Math.round(v) : +v.toFixed(2)).toLocaleString("en-US").replace(/,/g, " ");

let panes: Pane[] = [];

// big orders of every exchange: bubbles on the price pane and a tape on the right
const big = new BigTrades();
priceSeries.attachPrimitive(new BigPrimitive(big, chart, priceSeries,
  (ms) => toChart(Math.floor(ms / (tf * MIN)) * tf * MIN), (t) => (t - offsetAt(t)) * 1000));
// big resting limit orders of several exchanges, and what became of each
const walls = new Walls();
(window as any).tfcWalls = walls; // for checking from the browser console
priceSeries.attachPrimitive(new WallsPrimitive(walls, chart, priceSeries,
  (ms) => toChart(Math.floor(ms / (tf * MIN)) * tf * MIN), (t) => (t - offsetAt(t)) * 1000));
walls.oiChange = (src) => {
  const p = panes.find((x) => x.id === (src === "all" ? "oi-all" : `oi-${src}`)) ?? panes.find((x) => x.id === "oi-all");
  if (!p || !p.oiMin.size) return null;
  const k = keysOf(p.oiMin);
  const last = k[k.length - 1];
  let i = k.length - 1;
  while (i > 0 && k[i] > last - 3 * MIN) i--;
  const a = p.oiMin.get(k[i])![3], b = p.oiMin.get(last)![3];
  return a > 0 && k[i] < last ? (b / a - 1) * 100 : null;
};
// alerts: streaks, absorption, pulled walls, Hyperliquid whales
const alerts = new CvdAlerts();
big.onStreak = (s) => alerts.streak(s);
big.onWhale = (b) => { const pt = positionText(b, unit(base()).coin); if (pt) alerts.whale(b, pt.what); };
walls.onAbsorb = (a) => alerts.absorb(a);
walls.onAbsorbDone = (a) => alerts.absorb(a, true);
walls.onPulled = (w, mid) => alerts.pulled(w, mid);
let tapeDirty = true;
big.onChange = () => { tapeDirty = true; };
const clock = (ms: number) => new Date(ms + offsetAt(ms / 1000) * 1000).toISOString().slice(11, 19);
let tab: "tape" | "walls" = store.get("tfc-cvd-tab", "tape");
function renderTape() {
  if (tab === "walls") { $("walls-list").innerHTML = walls.panelHtml(unit(base()).coin, clock); return; }
  if (!tapeDirty) return;
  tapeDirty = false;
  $("tape-list").innerHTML = tapeHtml(big, unit(base()).coin, clock);
  const th = big.thresholds();
  $("big-th").textContent = big.filter.startsWith("rel") ? (th ? t("Big from: {th}", { th }) : t("Each exchange's level is learnt from its first few hundred orders…")) : "";
}
const host = $("chart");
const base = () => symbol.replace(/USDT$/, "");
const toChart = (ms: number) => (ms / 1000 + offsetAt(ms / 1000)) as UTCTimestamp;

function add(p: Pane, trades: Trade[]) {
  if (p.src) { big.feed(p.id, p.kind === "spot", trades); walls.trade(p.id, trades); }
  if (p.px && trades.length) { const x = trades[trades.length - 1]; p.px.set(Math.floor(x.t / MIN) * MIN, x.p); }
  for (const t of trades) {
    if (!(t.q > 0) || t.t < p.cutoff) continue;
    const m = Math.floor(t.t / MIN) * MIN;
    p.dirty.add(dayOf(m));
    let x = p.minutes.get(m);
    if (!x) { x = { b: 0, s: 0, lo: 0, hi: 0 }; p.minutes.set(m, x); }
    if (t.buy) x.b += t.q; else x.s += t.q;
    const d = x.b - x.s;
    if (d < x.lo) x.lo = d;
    if (d > x.hi) x.hi = d;
    if (p.id === "bnf") {
      priceDirty.add(dayOf(m));
      const c = price.get(m);
      if (!c) price.set(m, [t.p, t.p, t.p, t.p]);
      else { c[1] = Math.max(c[1], t.p); c[2] = Math.min(c[2], t.p); c[3] = t.p; }
    }
  }
}

// ------------------------------------------------------------------ history in the browser (IndexedDB, one record a day)
type Row = number[];
const priceDirty = new Set<number>();

/** Days of one pane from the browser's database; what the window already has (newer) stays. */
async function load(p: Pane, sym: string) {
  const from = dayOf(Date.now()) - keepDays + 1;
  const days = await getDays<Row>(sym, p.id, from);
  // older versions kept 3 days in localStorage: take them over once
  const legacyKey = `tfc-cvd-${sym}-${p.id}`;
  const legacy: Row[] = store.get(legacyKey, []);
  if (legacy.length) { days.push(legacy); try { localStorage.removeItem(legacyKey); } catch { /* fine */ } legacy.forEach((r) => p.dirty.add(dayOf(r[0]))); }
  if (sym !== symbol) return;
  const old = from * DAY;
  for (const rows of days) for (const r of rows) {
    const m = r[0];
    if (m < old) continue;
    if (p.oi || p.kind === "prem") { if (!p.oiMin.has(m)) p.oiMin.set(m, [r[1], r[2], r[3], r[4]]); }
    else if (!p.minutes.has(m)) p.minutes.set(m, { b: r[1], s: r[2], lo: r[3], hi: r[4] });
  }
}
async function loadPrice(sym: string) {
  const days = await getDays<Row>(sym, "price", dayOf(Date.now()) - keepDays + 1);
  if (sym !== symbol) return;
  for (const rows of days) for (const r of rows) if (!price.has(r[0])) price.set(r[0], [r[1], r[2], r[3], r[4]]);
}

let saving = false;
async function save() {
  if (saving) return;
  saving = true;
  const sym = symbol, list = panes, prices = price, pdays = [...priceDirty];
  priceDirty.clear();
  const r6 = (x: number) => +x.toPrecision(8);
  const daysOf = <T>(map: Map<number, T>, d: number, row: (m: number, x: T) => Row) => {
    const lo = d * DAY, hi = lo + DAY, out: Row[] = [];
    for (const [m, x] of map) if (m >= lo && m < hi) out.push(row(m, x));
    return out;
  };
  try {
    for (const p of list) {
      if (!p.src && !p.oi && p.kind !== "prem") continue;
      const days = [...p.dirty];
      p.dirty.clear();
      for (const d of days) {
        const rows = p.oi || p.kind === "prem" ? daysOf(p.oiMin, d, (m, x) => [m, ...x.map(r6)])
          : daysOf(p.minutes, d, (m, x) => [m, r6(x.b), r6(x.s), r6(x.lo), r6(x.hi)]);
        await putDay(sym, p.id, d, rows);
      }
    }
    for (const d of pdays) await putDay(sym, "price", d, daysOf(prices, d, (m, x) => [m, ...x]));
    await big.save();
    await walls.save();
  } finally { saving = false; }
}

function addOi(p: Pane, pts: OiPoint[]) {
  for (const { t, v } of pts) {
    const m = Math.floor(t / MIN) * MIN;
    p.dirty.add(dayOf(m));
    const x = p.oiMin.get(m);
    if (!x) p.oiMin.set(m, [v, v, v, v]);
    else { x[1] = Math.max(x[1], v); x[2] = Math.min(x[2], v); x[3] = v; }
  }
}

/** Binance history from 1-minute klines (taker buy volume gives the delta). Live trades count only from the moment
 *  the klines were taken, so nothing is counted twice. */
async function history(p: Pane, sym: string) {
  const kind = p.src!.klines!;
  let cutoff = 0;
  try {
    const rows = await minuteKlines(kind, p.src!.market(base())!);
    if (sym !== symbol) return;
    cutoff = Date.now();
    const k = p.src!.mult?.(base()) ?? 1;
    for (const [m, o, h, l, c, v0, tb0] of rows) {
      const v = v0 * k, tb = tb0 * k, d = 2 * tb - v;
      p.minutes.set(m, { b: tb, s: v - tb, lo: Math.min(0, d), hi: Math.max(0, d) });
      p.dirty.add(dayOf(m));
      if (kind === "futures") { price.set(m, [o, h, l, c]); priceDirty.add(dayOf(m)); }
    }
  } catch { /* history is a bonus: live still works */ }
  p.cutoff = cutoff;
}

function build() {
  for (const p of panes) { p.stop?.(); p.label?.remove(); if (p.series) chart.removeSeries(p.series); }
  price = new Map();
  priceDirty.clear();
  panes = [];
  const b = base();
  const sym = symbol;
  const hl = SOURCES.find((x) => x.id === "hl")!.market(b);
  alerts.coin = unit(b).coin;
  big.setSymbol(symbol, hl ?? b, keepDays).then(() => { tapeDirty = true; draw(true); });
  walls.setSymbol(symbol, b, keepDays);
  loadPrice(sym).then(() => draw(true));
  tapeDirty = true;
  for (const src of SOURCES) {
    const market = src.market(b);
    panes.push({ id: src.id, name: src.name, kind: src.kind, src, state: market ? "connecting" : "absent", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0, dirty: new Set(),
      note: market ? undefined : "not listed" });
  }
  panes.push({ id: "spot", name: "All spot", kind: "sum", state: "sum", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0, dirty: new Set() });
  panes.push({ id: "perp", name: "All futures", kind: "sum", state: "sum", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0, dirty: new Set() });
  for (const oi of OI_SOURCES) {
    const market = oi.market(b);
    panes.push({ id: oi.id, name: oi.name, kind: "oi", oi, state: market ? "connecting" : "absent", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0, dirty: new Set(),
      note: market ? undefined : "not listed" });
  }
  panes.push({ id: "oi-all", name: "OI all futures", kind: "oisum", state: "sum", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0, dirty: new Set() });
  panes.push({ id: "prem", name: "Coinbase premium", kind: "prem", state: "sum", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0, dirty: new Set() });
  for (const p of panes) if (["cb", "bns", "bnf"].includes(p.id)) p.px = new Map();
  load(panes[panes.length - 1], sym);
  for (const p of panes) {
    if (p.oi) {
      const loading = load(p, sym);
      const market = p.oi.market(b);
      if (!market) continue;
      const oi = p.oi;
      const k = oi.mult?.(b) ?? 1;
      p.stop = oi.open(market, b, (pts) => addOi(p, k === 1 ? pts : pts.map((x) => ({ t: x.t, v: x.v * k }))),
        (st, note) => { p.state = st; p.note = note; legend(); });
      if (oi.history) {
        Promise.all([oi.history(market), loading]).then(([pts]) => {
          if (sym !== symbol) return;
          for (const { t, v } of pts) {
            const m = Math.floor(t / MIN) * MIN;
            if (!p.oiMin.has(m)) { p.oiMin.set(m, [v * k, v * k, v * k, v * k]); p.dirty.add(dayOf(m)); }
          }
          draw(true);
        }).catch(() => { /* live still works */ });
      } else loading.then(() => draw(true));
      continue;
    }
    if (!p.src) continue;
    const loading = load(p, sym);
    const market = p.src.market(b);
    if (!market) continue;
    const k = p.src.mult?.(b) ?? 1;
    // live first, so no trade between the klines and the stream is lost (older ones are dropped by the cutoff)
    if (p.src.klines) p.cutoff = Number.MAX_SAFE_INTEGER;
    p.stop = p.src.open(market, b, (t) => add(p, k === 1 ? t : t.map((x) => ({ ...x, q: x.q * k, p: x.p / k }))),
      (s, note) => { p.state = s; p.note = note; legend(); });
    if (p.src.klines) loading.then(() => history(p, sym)).then(() => draw(true));
    else loading.then(() => draw(true));
  }
  layout();
  draw(true);
}

/** Which panes are on screen, in order, each with its own series. */
function layout() {
  for (const p of panes) { if (p.series) { chart.removeSeries(p.series); p.series = undefined; } p.label?.remove(); p.label = undefined; }
  let k = 1;
  for (const p of panes) {
    if (!on.includes(p.id)) continue;
    p.series = (p.kind === "prem"
      ? chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: true, priceFormat: { type: "custom", formatter: fmtPrem, minMove: 0.0001 } }, k++)
      : chart.addSeries(CandlestickSeries, {
        ...candleStyle, priceLineVisible: false, lastValueVisible: true,
        priceFormat: { type: "custom", formatter: p.kind === "oi" || p.kind === "oisum" ? fmtOi : fmtK, minMove: 0.0001 },
      }, k++)) as ISeriesApi<"Candlestick">;
    p.shown = 0;
    const el = document.createElement("div");
    el.className = "pane-legend";
    host.appendChild(el);
    p.label = el;
  }
  const ps = chart.panes();
  ps[0]?.setStretchFactor(2.2);
  for (let i = 1; i < ps.length; i++) ps[i].setStretchFactor(1);
  requestAnimationFrame(placeLabels);
  renderMenu();
}

function placeLabels() {
  const ps = chart.panes();
  const top0 = host.getBoundingClientRect().top;
  let k = 1;
  for (const p of panes) {
    if (!p.series || !p.label) continue;
    const el = ps[k++]?.getHTMLElement();
    if (el) p.label.style.top = `${el.getBoundingClientRect().top - top0 + 4}px`;
  }
}

/** Sorted minutes of a map, kept between calls (rebuilt only when minutes were added). */
const keyCache = new WeakMap<Map<number, unknown>, { n: number; keys: number[] }>();
function keysOf(map: Map<number, unknown>): number[] {
  const c = keyCache.get(map);
  if (c && c.n === map.size) return c.keys;
  const keys = [...map.keys()].sort((a, b) => a - b);
  keyCache.set(map, { n: map.size, keys });
  return keys;
}
function lastBefore(map: Map<number, OiMin>, t: number): number {
  const k = keysOf(map);
  let lo = 0, hi = k.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (k[m] < t) lo = m + 1; else hi = m; }
  return lo > 0 ? map.get(k[lo - 1])![3] : 0;
}

/** Total open interest: each exchange's last value carried forward, summed from the minute all live ones have one.
 *  With `from`, only the minutes from that time on are worked out again. */
function oiSum(from = 0) {
  const sum = panes.find((p) => p.id === "oi-all")!;
  const parts = panes.filter((p) => p.kind === "oi" && p.state === "live" && p.oiMin.size);
  if (!from) { sum.oiMin.clear(); keyCache.delete(sum.oiMin); }
  else for (const m of [...sum.oiMin.keys()]) if (m >= from) sum.oiMin.delete(m);
  if (!parts.length) return;
  const keys = from ? [...new Set(parts.flatMap((p) => keysOf(p.oiMin).filter((m) => m >= from)))].sort((a, b) => a - b)
    : [...new Set(parts.flatMap((p) => keysOf(p.oiMin)))].sort((a, b) => a - b);
  const last = parts.map((p) => (from ? lastBefore(p.oiMin, from) : 0));
  for (const m of keys) {
    parts.forEach((p, i) => { const x = p.oiMin.get(m); if (x) last[i] = x[3]; });
    if (last.every((v) => v > 0)) { const v = last.reduce((a, b) => a + b, 0); sum.oiMin.set(m, [v, v, v, v]); }
  }
}

/** "All spot" and "All futures": minutes summed over the exchanges. With `from`, only the minutes from then on. */
function sums(from = 0) {
  oiSum(from);
  for (const kind of ["spot", "perp"] as const) {
    const sum = panes.find((p) => p.id === kind)!;
    if (!from) { sum.minutes.clear(); keyCache.delete(sum.minutes); }
    else for (let m = from; m <= Date.now(); m += MIN) sum.minutes.delete(m);
    for (const p of panes) {
      if (p.kind !== kind || p.state === "absent") continue;
      const add1 = (m: number, x: Min) => {
        const y = sum.minutes.get(m);
        if (!y) sum.minutes.set(m, { ...x });
        else { y.lo = Math.min(y.lo, (y.b - y.s) + x.lo); y.hi = Math.max(y.hi, (y.b - y.s) + x.hi); y.b += x.b; y.s += x.s; }
      };
      if (!from) for (const [m, x] of p.minutes) add1(m, x);
      else for (let m = from; m <= Date.now(); m += MIN) { const x = p.minutes.get(m); if (x) add1(m, x); }
    }
  }
}

/** Minutes -> CVD candles of the timeframe (reset at 00:00 UTC if chosen). */
function bars(mins: Minutes): CandlestickData<UTCTimestamp>[] {
  const keys = keysOf(mins);
  const out: CandlestickData<UTCTimestamp>[] = [];
  const step = tf * MIN;
  let cum = 0, day = -1, cur = -1, o = 0, r = 0, lo = 0, hi = 0;
  const flush = () => { if (cur >= 0) out.push({ time: toChart(cur), open: o, high: o + hi, low: o + lo, close: o + r }); };
  for (const m of keys) {
    const x = mins.get(m)!;
    const bucket = Math.floor(m / step) * step;
    if (bucket !== cur) {
      flush();
      cum = cur >= 0 ? o + r : cum;
      const d = Math.floor(bucket / DAY);
      if (reset === "day" && d !== day) cum = 0;
      day = d; cur = bucket; o = cum; r = 0; lo = 0; hi = 0;
    }
    lo = Math.min(lo, r + x.lo); hi = Math.max(hi, r + x.hi);
    r += x.b - x.s;
  }
  flush();
  return out;
}

/** Minutes of open interest -> candles of the timeframe. */
function oiBars(mins: Map<number, OiMin>): CandlestickData<UTCTimestamp>[] {
  const keys = keysOf(mins);
  const out: CandlestickData<UTCTimestamp>[] = [];
  const step = tf * MIN;
  for (const m of keys) {
    const [o, h, l, c] = mins.get(m)!;
    const t = toChart(Math.floor(m / step) * step);
    const last = out[out.length - 1];
    if (last && last.time === t) { last.high = Math.max(last.high, h); last.low = Math.min(last.low, l); last.close = c; }
    else out.push({ time: t, open: o, high: h, low: l, close: c });
  }
  return out;
}

function priceBars(): CandlestickData<UTCTimestamp>[] {
  const keys = keysOf(price);
  const out: CandlestickData<UTCTimestamp>[] = [];
  const step = tf * MIN;
  for (const m of keys) {
    const [o, h, l, c] = price.get(m)!;
    const t = toChart(Math.floor(m / step) * step);
    const last = out[out.length - 1];
    if (last && last.time === t) { last.high = Math.max(last.high, h); last.low = Math.min(last.low, l); last.close = c; }
    else out.push({ time: t, open: o, high: h, low: l, close: c });
  }
  return out;
}

let priceShown = 0, lastFull = 0, lastBucket = 0;
function draw(full = false) {
  // the sums are worked out in full now and then; every second only the current bar is redone
  const now = Date.now(), step = tf * MIN, bucket = Math.floor(now / step) * step;
  if (full || bucket !== lastBucket || now - lastFull > 15_000) { sums(); lastFull = now; lastBucket = bucket; }
  else sums(bucket);
  const pb = priceBars();
  if (full || pb.length !== priceShown) { priceSeries.setData(pb); priceShown = pb.length; }
  else if (pb.length) priceSeries.update(pb[pb.length - 1]);
  premium(full);
  for (const p of panes) {
    if (!p.series) continue;
    if (p.kind === "prem") {
      const b = oiBars(p.oiMin);
      const hs = p.series as unknown as ISeriesApi<"Histogram">;
      const bar = (x: CandlestickData<UTCTimestamp>) => ({ time: x.time, value: x.close, color: x.close >= 0 ? "rgba(102,228,102,0.75)" : "rgba(185,150,217,0.75)" });
      if (full || b.length !== p.shown) { hs.setData(b.map(bar)); p.shown = b.length; }
      else if (b.length) hs.update(bar(b[b.length - 1]));
      p.lastBars = b;
      continue;
    }
    const b = p.kind === "oi" || p.kind === "oisum" ? oiBars(p.oiMin) : bars(p.minutes);
    if (full || b.length !== p.shown) { p.series.setData(b); p.shown = b.length; }
    else if (b.length) p.series.update(b[b.length - 1]);
    p.lastBars = b;
  }
  legend();
  renderTape();
}

const STATE_TEXT: Record<string, string> = { connecting: t("connecting…"), live: t("live"), absent: t("not listed"), down: t("reconnecting…"), sum: "" };
function legend() {
  for (const p of panes) {
    if (!p.label) continue;
    const b = p.lastBars;
    const last = b?.[b.length - 1];
    const st = p.state === "sum" ? sumNote(p) : (p.note && p.state === "absent" ? t(p.note) : STATE_TEXT[p.state]);
    const dot = p.state === "live" ? "on" : p.state === "absent" ? "off" : p.state === "sum" ? "" : "wait";
    const isOi = p.kind === "oi" || p.kind === "oisum";
    let val = "";
    if (p.kind === "prem") {
      const ref = premRef();
      const pct = last && ref ? (last.close / ref) * 100 : null;
      val = last ? `<b class="${last.close >= 0 ? "up" : "down"}">${fmtPrem(last.close)}</b>${pct === null ? "" : ` (${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(3)}%)`}` : "";
      p.label.innerHTML = `<span class="pn">${t(p.name)}</span> <span class="muted">${t("Coinbase minus Binance spot")}</span> ${val}`;
      continue;
    }
    if (last && isOi) {
      const ch = last.open ? (last.close / last.open - 1) * 100 : 0;
      val = `<b>${fmtK(last.close)}</b> · ${t("bar")} <span class="${ch >= 0 ? "up" : "down"}">${ch >= 0 ? "+" : "−"}${Math.abs(ch).toFixed(2)}%</span>`;
    } else if (last) {
      val = `<b class="${last.close >= 0 ? "up" : "down"}">${fmtK(last.close)}</b> · ${t("bar")} <span class="${last.close - last.open >= 0 ? "up" : "down"}">${fmtK(last.close - last.open)}</span>`;
    }
    p.label.innerHTML = `<span class="dot ${dot}"></span><span class="pn">${t(p.name)}</span> <span class="muted">${st}</span> ${val}`;
  }
}
// ------------------------------------------------------------------ Coinbase premium
/** Coinbase (USD) price minus Binance spot (USDT; Binance futures if there is no spot), each minute both traded. */
const fmtPrem = (v: number) => (v >= 0 ? "+" : "−") + "$" + Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 1 ? 2 : 6 });
function premRef(): number | null {
  const r = panes.find((p) => p.id === "bns" && p.px?.size) ?? panes.find((p) => p.id === "bnf" && p.px?.size);
  if (!r?.px) return null;
  const k = keysOf(r.px as unknown as Map<number, unknown>);
  return k.length ? r.px.get(k[k.length - 1])! : null;
}
function premium(full: boolean) {
  const prem = panes.find((p) => p.id === "prem");
  const cb = panes.find((p) => p.id === "cb")?.px;
  const ref = panes.find((p) => p.id === "bns" && p.px?.size)?.px ?? panes.find((p) => p.id === "bnf")?.px;
  if (!prem || !cb || !ref || !cb.size) return;
  const since = full ? 0 : Math.floor(Date.now() / MIN) * MIN - 3 * MIN;
  for (const [m, c] of cb) {
    if (m < since) continue;
    const r = ref.get(m);
    if (r === undefined) continue;
    const v = c - r;
    const x = prem.oiMin.get(m);
    if (!x || x[3] !== v) { prem.oiMin.set(m, [v, v, v, v]); prem.dirty.add(dayOf(m)); }
  }
}

function sumNote(p: Pane) {
  const kind = p.id === "spot" ? "spot" : p.id === "perp" ? "perp" : "oi";
  const n = panes.filter((x) => x.kind === kind && x.state === "live").length;
  return t("{n} exchanges live", { n });
}

// ------------------------------------------------------------------ controls
function renderMenu() {
  const row = (p: Pane) =>
    `<label class="ex-row"><input type="checkbox" data-id="${p.id}" ${on.includes(p.id) ? "checked" : ""} ${p.state === "absent" ? "disabled" : ""}>` +
    `<span>${t(p.name)}</span>${p.state === "absent" ? `<span class="muted"> · ${t(p.note ?? "not listed")}</span>` : ""}</label>`;
  const isOi = (p: Pane) => p.kind === "oi" || p.kind === "oisum";
  $("ex-list").innerHTML = `<div class="ex-head">${t("Cumulative delta")}</div>` + panes.filter((p) => !isOi(p)).map(row).join("") +
    `<div class="ex-head">${t("Open interest")}</div>` + panes.filter(isOi).map(row).join("");
}
$("ex-list").addEventListener("change", (e) => {
  const t = e.target as HTMLInputElement;
  const id = t.dataset.id!;
  on = t.checked ? [...on, id] : on.filter((x) => x !== id);
  store.set("tfc-cvd-on", on);
  layout(); draw(true);
});
$("ex-btn").onclick = (e) => { e.stopPropagation(); $("ex-pop").classList.toggle("hidden"); };
document.addEventListener("click", (e) => { if (!(e.target as HTMLElement).closest("#ex-pop")) $("ex-pop").classList.add("hidden"); });

const symSel = $("symbol") as HTMLSelectElement;
symSel.innerHTML = symbols.map((s) => `<option value="${s}">${s.replace("USDT", "")}</option>`).join("");
symSel.value = symbol;
function setSymbol(s: string) {
  if (s === symbol || !symbols.includes(s)) return;
  save();
  symbol = s; symSel.value = s;
  store.set("tfc-cvd-symbol", s);
  document.title = `CVD ${base()} · TonyFlowCharts`;
  build();
}
symSel.onchange = () => setSymbol(symSel.value);

$("tfs").innerHTML = TFS.map(([n, m]) => `<button class="btn ${m === tf ? "active" : ""}" data-m="${m}">${n}</button>`).join("");
$("tfs").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b) return;
  tf = Number(b.dataset.m); store.set("tfc-cvd-tf", tf);
  $("tfs").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
  draw(true);
});
const resetSel = $("reset") as HTMLSelectElement;
resetSel.value = reset;
resetSel.onchange = () => { reset = resetSel.value as "day" | "none"; store.set("tfc-cvd-reset", reset); draw(true); };

// the main window tells us when its symbol changes
try {
  const bc = new BroadcastChannel("tonyflowcharts");
  bc.onmessage = (e) => { if (e.data?.symbol && $("follow") && ($("follow") as HTMLInputElement).checked) setSymbol(String(e.data.symbol)); };
} catch { /* old browser: no sync */ }

// the main chart can draw the walls too: it gets them from here every 2 s (no second set of order books)
try {
  const out = new BroadcastChannel("tonyflowcharts");
  setInterval(() => {
    const since = Date.now() - 6 * 3_600_000;
    out.postMessage({ walls: {
      symbol, on: walls.on, showEnded: walls.showEnded,
      live: [...walls.live.values()].filter((w) => walls.shown(w)),
      ended: walls.ended.filter((w) => (w.t1 ?? 0) >= since && w.end !== "removed" && walls.shown(w) && walls.keepEnded(w)),
      absorbs: walls.absorbs.filter((a) => a.t >= since && walls.on.includes(a.src)),
    } });
  }, 2000);
} catch { /* old browser */ }
new ResizeObserver(() => requestAnimationFrame(placeLabels)).observe(host);
document.title = `CVD ${base()} · TonyFlowCharts`;
translatePage();
$("lang-slot").replaceWith(langSwitch());
$("legend-body").innerHTML = legendHtml() + `<p><button class="btn" id="tour-again">${t("Show the tour again")}</button></p>`;
$("tour-again").onclick = () => { $("legend").classList.add("hidden"); tour(true); };
// stream mode: everything bigger, for viewers on a phone
let stream = store.get("tfc-cvd-stream", false);
const applyStream = () => {
  document.body.classList.toggle("stream", stream);
  $("stream-btn").classList.toggle("active", stream);
  ui.scale = stream ? 1.45 : 1;
  chart.applyOptions({ layout: { fontSize: stream ? 15 : 11 } });
  requestAnimationFrame(placeLabels);
  draw(true);
};
$("stream-btn").onclick = () => { stream = !stream; store.set("tfc-cvd-stream", stream); applyStream(); };
$("legend-btn").onclick = () => $("legend").classList.remove("hidden");
$("legend-close").onclick = () => $("legend").classList.add("hidden");
$("legend").addEventListener("click", (e) => { if (e.target === $("legend")) $("legend").classList.add("hidden"); });
addEventListener("keydown", (e) => { if (e.key === "Escape") $("legend").classList.add("hidden"); });
build();
applyStream();
setTimeout(() => tour(), 1500);
setInterval(() => draw(false), 1000);
setInterval(save, 30_000);
addEventListener("pagehide", () => { save(); });
addEventListener("visibilitychange", () => { if (document.hidden) save(); });

const bigSel = $("big-filter") as HTMLSelectElement;
bigSel.innerHTML = FILTERS.map(([v, label]) => `<option value="${v}">${t(label)}</option>`).join("");
bigSel.value = big.filter;
bigSel.onchange = () => { big.setFilter(bigSel.value); draw(true); };
const bigSpot = $("big-spot") as HTMLInputElement, bigPerp = $("big-perp") as HTMLInputElement;
bigSpot.checked = big.spot; bigPerp.checked = big.perp;
bigSpot.onchange = bigPerp.onchange = () => { big.setKinds(bigSpot.checked, bigPerp.checked); draw(true); };
const bigStreaks = $("big-streaks") as HTMLInputElement;
bigStreaks.checked = big.showStreaks;
bigStreaks.onchange = () => { big.setStreaks(bigStreaks.checked); draw(true); };
// walls: exchanges, size, ended ones
const WALL_EX: [string, string][] = [["bnf", "Binance F"], ["bns", "Binance S"], ["byf", "Bybit F"], ["okf", "OKX F"], ["hl", "Hyperliquid F (near the price)"]];
$("walls-ex").innerHTML = WALL_EX.map(([id, n]) => `<label class="ex-row"><input type="checkbox" data-w="${id}" ${walls.on.includes(id) ? "checked" : ""}> <span>${n}</span></label>`).join("");
$("walls-ex").addEventListener("change", () => {
  walls.setOn([...$("walls-ex").querySelectorAll<HTMLInputElement>("input[data-w]")].filter((x) => x.checked).map((x) => x.dataset.w!));
  draw(true);
});
const wallMin = $("walls-min") as HTMLSelectElement;
wallMin.innerHTML = SIZE_FILTERS.map(([v, label]) => `<option value="${v}">${t(label)}</option>`).join("");
wallMin.value = String(walls.minUsd);
wallMin.onchange = () => { walls.setMin(Number(wallMin.value)); draw(true); };
const wallEnded = $("walls-ended") as HTMLSelectElement;
wallEnded.innerHTML = ([["held", "only the ones that held"], ["held+eaten", "held and eaten"], ["all", "all (✕ pulled, ● eaten, → moved)"], ["none", "none"]] as const)
  .map(([v, l]) => `<option value="${v}">${t(l)}</option>`).join("");
wallEnded.value = walls.endedMode;
wallEnded.onchange = () => { walls.setEndedMode(wallEnded.value as typeof walls.endedMode); draw(true); };
const clearWalls = () => { walls.clearChart(); draw(true); };
$("walls-clear").onclick = clearWalls;
$("clear-btn").onclick = clearWalls;
// alert settings
{
  const ap = alerts.prefs;
  const usdSel = (vals: number[], v: number) => vals.map((x) => `<option value="${x}" ${x === v ? "selected" : ""}>$${x >= 1e6 ? x / 1e6 + "M" : x / 1e3 + "K"}</option>`).join("");
  $("cvd-alerts").innerHTML =
    `<label class="ex-row"><input type="checkbox" id="al-streak" ${ap.streak ? "checked" : ""}> <span>${t("streaks from")}</span> <select id="al-streak-usd">${usdSel([1e6, 2e6, 5e6, 10e6, 25e6], ap.streakUsd)}</select></label>` +
    `<label class="ex-row" style="padding-left:24px"><input type="checkbox" id="al-streak-spot" ${ap.streakSpot ? "checked" : ""}> <span>${t("spot only")}</span></label>` +
    `<label class="ex-row"><input type="checkbox" id="al-absorb" ${ap.absorb ? "checked" : ""}> <span>${t("absorption")}</span> <select id="al-absorb-oi"><option value="any">${t("any OI")}</option><option value="up" ${ap.absorbOiUp ? "selected" : ""}>${t("only OI+ (trapped)")}</option></select></label>` +
    `<label class="ex-row" style="padding-left:24px"><select id="al-absorb-when"><option value="ok">${t("after the price reacts (✓)")}</option><option value="now" ${ap.absorbConfirmed ? "" : "selected"}>${t("at once")}</option></select></label>` +
    `<label class="ex-row"><input type="checkbox" id="al-pulled" ${ap.pulled ? "checked" : ""}> <span>${t("wall pulled near the price, from")}</span> <select id="al-pulled-usd">${usdSel([1e6, 3e6, 5e6, 10e6], ap.pulledUsd)}</select></label>` +
    `<label class="ex-row"><input type="checkbox" id="al-whale" ${ap.whale ? "checked" : ""}> <span>${t("Hyperliquid whale from")}</span> <select id="al-whale-usd">${usdSel([2e6, 5e6, 10e6, 25e6], ap.whaleUsd)}</select></label>`;
  $("cvd-alerts").addEventListener("change", () => {
    const c = (id: string) => ($(id) as HTMLInputElement).checked, n = (id: string) => Number(($(id) as HTMLSelectElement).value);
    Object.assign(alerts.prefs, {
      streak: c("al-streak"), streakUsd: n("al-streak-usd"), streakSpot: c("al-streak-spot"),
      absorb: c("al-absorb"), absorbOiUp: ($("al-absorb-oi") as HTMLSelectElement).value === "up",
      absorbConfirmed: ($("al-absorb-when") as HTMLSelectElement).value === "ok",
      pulled: c("al-pulled"), pulledUsd: n("al-pulled-usd"), whale: c("al-whale"), whaleUsd: n("al-whale-usd"),
    });
    alerts.save();
  });
  alerts.toastEl = $("toasts");
}
const showTab = () => {
  $("tape-list").classList.toggle("hidden", tab !== "tape");
  $("walls-list").classList.toggle("hidden", tab !== "walls");
  $("tab-tape").classList.toggle("active", tab === "tape");
  $("tab-walls").classList.toggle("active", tab === "walls");
  tapeDirty = true; renderTape();
};
$("tab-tape").onclick = () => { tab = "tape"; store.set("tfc-cvd-tab", tab); showTab(); };
$("tab-walls").onclick = () => { tab = "walls"; store.set("tfc-cvd-tab", tab); showTab(); };
showTab();
const keepSel = $("keep") as HTMLSelectElement;
keepSel.innerHTML = KEEP_CHOICES.map((d) => `<option value="${d}">${t(`${d} days`)}</option>`).join("");
keepSel.value = String(keepDays);
keepSel.onchange = () => {
  keepDays = Number(keepSel.value); store.set("tfc-cvd-keep", keepDays);
  prune(dayOf(Date.now()) - keepDays + 1);
  save().then(build);
};
prune(dayOf(Date.now()) - keepDays + 1);
const bigLab = $("big-labels") as HTMLInputElement;
bigLab.checked = big.labels;
bigLab.onchange = () => { big.labels = bigLab.checked; store.set("tfc-cvd-big-labels", big.labels); draw(true); };
let tapeOn = store.get("tfc-cvd-tape", innerWidth > 800);
const tapeShow = () => { $("tape").classList.toggle("hidden", !tapeOn); $("tape-btn").classList.toggle("active", tapeOn); requestAnimationFrame(placeLabels); };
$("tape-btn").onclick = () => { tapeOn = !tapeOn; store.set("tfc-cvd-tape", tapeOn); tapeShow(); };
tapeShow();
