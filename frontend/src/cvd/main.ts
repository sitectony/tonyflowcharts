// CVD by exchange: a separate window next to the main chart.
// Price (Binance futures) on top, then one pane of cumulative delta per exchange, plus "all spot" and "all futures".

import {
  CandlestickSeries, ColorType, CrosshairMode, createChart,
  type CandlestickData, type ISeriesApi, type Time, type UTCTimestamp,
} from "lightweight-charts";
import { OI_SOURCES, SOURCES, minuteKlines, type Kind, type OiPoint, type OiSource, type Source, type State, type Trade } from "./feeds";
import { loadTimeZone, offsetAt, setTimeZone } from "../tz";
import { WEB } from "../mode";
import { WEB_SYMBOLS } from "../web/service";
import { BigPrimitive, BigTrades, tapeHtml, type Strength } from "./big";
import "./cvd.css";

const C = { up: "#66e466", down: "#a07bc1", grid: "#202020", text: "#8b949e", border: "#2a2a2a" };
const MIN = 60_000, DAY = 86_400_000;
const KEEP_MS = 3 * DAY;
const TFS: [string, number][] = [["1m", 1], ["5m", 5], ["15m", 15], ["1h", 60]];

/** One minute of trades: buy and sell volume, and the lowest / highest running delta inside the minute. */
interface Min { b: number; s: number; lo: number; hi: number }
type Minutes = Map<number, Min>;

/** One minute of open interest: open, high, low, close (coins). */
type OiMin = [number, number, number, number];

interface Pane {
  id: string; name: string; kind: Kind | "sum" | "oi" | "oisum";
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
}

const $ = (id: string) => document.getElementById(id)!;
const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } },
};

setTimeZone(loadTimeZone());
const params = new URLSearchParams(location.search);
const symbols = WEB ? WEB_SYMBOLS : ["BTCUSDT", "ETHUSDT", "SOLUSDT", "ZECUSDT", "HYPEUSDT", "LITUSDT"];
let symbol = (params.get("s") || store.get("tfc-cvd-symbol", "BTCUSDT")).toUpperCase();
if (!symbols.includes(symbol)) symbol = "BTCUSDT";
let tf = store.get("tfc-cvd-tf", 5);
let reset: "day" | "none" = store.get("tfc-cvd-reset", "day");
const DEFAULT_ON = ["bnf", "bns", "byf", "cb", "hl", "spot", "perp", "oi-all"];
let on: string[] = store.get("tfc-cvd-on", DEFAULT_ON);
if (!store.get("tfc-cvd-oi-added", false)) { // open interest came later: show its total once to those who already use the window
  if (!on.includes("oi-all")) on.push("oi-all");
  store.set("tfc-cvd-oi-added", true); store.set("tfc-cvd-on", on);
}

// price candles: minute OHLC from Binance futures
const price = new Map<number, [number, number, number, number]>();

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
priceSeries.attachPrimitive(new BigPrimitive(big, chart, priceSeries, (ms) => toChart(Math.floor(ms / (tf * MIN)) * tf * MIN)));
let tapeDirty = true;
big.onChange = () => { tapeDirty = true; };
const clock = (ms: number) => new Date(ms + offsetAt(ms / 1000) * 1000).toISOString().slice(11, 19);
function renderTape() {
  if (!tapeDirty) return;
  tapeDirty = false;
  $("tape-list").innerHTML = tapeHtml(big.list, base(), clock);
  const th = big.thresholds();
  $("big-th").textContent = th ? `Big from: ${th}` : "Thresholds are being learnt from the first orders…";
}
const host = $("chart");
const base = () => symbol.replace(/USDT$/, "");
const toChart = (ms: number) => (ms / 1000 + offsetAt(ms / 1000)) as UTCTimestamp;

function add(p: Pane, trades: Trade[]) {
  if (p.src) big.feed(p.id, p.kind === "spot", trades);
  for (const t of trades) {
    if (!(t.q > 0) || t.t < p.cutoff) continue;
    const m = Math.floor(t.t / MIN) * MIN;
    let x = p.minutes.get(m);
    if (!x) { x = { b: 0, s: 0, lo: 0, hi: 0 }; p.minutes.set(m, x); }
    if (t.buy) x.b += t.q; else x.s += t.q;
    const d = x.b - x.s;
    if (d < x.lo) x.lo = d;
    if (d > x.hi) x.hi = d;
    if (p.id === "bnf") {
      const c = price.get(m);
      if (!c) price.set(m, [t.p, t.p, t.p, t.p]);
      else { c[1] = Math.max(c[1], t.p); c[2] = Math.min(c[2], t.p); c[3] = t.p; }
    }
  }
}

const saveKey = (id: string) => `tfc-cvd-${symbol}-${id}`;
function load(p: Pane) {
  const rows: number[][] = store.get(saveKey(p.id), []);
  const old = Date.now() - KEEP_MS;
  if (p.oi) { for (const [m, o, h, l, c] of rows) if (m >= old) p.oiMin.set(m, [o, h, l, c]); return; }
  for (const [m, b, s, lo, hi] of rows) if (m >= old) p.minutes.set(m, { b, s, lo, hi });
}
function save() {
  const old = Date.now() - KEEP_MS;
  const r6 = (x: number) => +x.toFixed(6);
  for (const p of panes) {
    const rows: number[][] = [];
    if (p.oi) {
      for (const [m, x] of p.oiMin) if (m >= old) rows.push([m, ...x.map(r6)]);
    } else {
      if (!p.src || p.src.klines) continue; // Binance comes back from its klines
      for (const [m, x] of p.minutes) if (m >= old) rows.push([m, r6(x.b), r6(x.s), r6(x.lo), r6(x.hi)]);
    }
    store.set(saveKey(p.id), rows);
  }
}

function addOi(p: Pane, pts: OiPoint[]) {
  for (const { t, v } of pts) {
    const m = Math.floor(t / MIN) * MIN;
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
    for (const [m, o, h, l, c, v, tb] of rows) {
      const d = 2 * tb - v;
      p.minutes.set(m, { b: tb, s: v - tb, lo: Math.min(0, d), hi: Math.max(0, d) });
      if (kind === "futures") price.set(m, [o, h, l, c]);
    }
  } catch { /* history is a bonus: live still works */ }
  p.cutoff = cutoff;
}

function build() {
  for (const p of panes) { p.stop?.(); p.label?.remove(); if (p.series) chart.removeSeries(p.series); }
  price.clear();
  panes = [];
  const b = base();
  big.setSymbol(symbol, b);
  tapeDirty = true;
  for (const src of SOURCES) {
    const market = src.market(b);
    panes.push({ id: src.id, name: src.name, kind: src.kind, src, state: market ? "connecting" : "absent", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0,
      note: market ? undefined : "not listed" });
  }
  panes.push({ id: "spot", name: "All spot", kind: "sum", state: "sum", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0 });
  panes.push({ id: "perp", name: "All futures", kind: "sum", state: "sum", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0 });
  for (const oi of OI_SOURCES) {
    const market = oi.market(b);
    panes.push({ id: oi.id, name: oi.name, kind: "oi", oi, state: market ? "connecting" : "absent", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0,
      note: market ? undefined : "not listed" });
  }
  panes.push({ id: "oi-all", name: "OI all futures", kind: "oisum", state: "sum", minutes: new Map(), oiMin: new Map(), cutoff: 0, shown: 0 });
  for (const p of panes) {
    if (p.oi) {
      load(p);
      const market = p.oi.market(b);
      if (!market) continue;
      const oi = p.oi;
      p.stop = oi.open(market, b, (pts) => addOi(p, pts), (st, note) => { p.state = st; p.note = note; legend(); });
      if (oi.history) {
        const sym = symbol;
        oi.history(market).then((pts) => {
          if (sym !== symbol) return;
          for (const { t, v } of pts) { const m = Math.floor(t / MIN) * MIN; if (!p.oiMin.has(m)) p.oiMin.set(m, [v, v, v, v]); }
          draw(true);
        }).catch(() => { /* live still works */ });
      }
      continue;
    }
    if (!p.src) continue;
    load(p);
    const market = p.src.market(b);
    if (!market) continue;
    // live first, so no trade between the klines and the stream is lost (older ones are dropped by the cutoff)
    if (p.src.klines) p.cutoff = Number.MAX_SAFE_INTEGER;
    p.stop = p.src.open(market, b, (t) => add(p, t), (s, note) => { p.state = s; p.note = note; legend(); });
    if (p.src.klines) history(p, symbol).then(() => draw(true));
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
    p.series = chart.addSeries(CandlestickSeries, {
      ...candleStyle, priceLineVisible: false, lastValueVisible: true,
      priceFormat: { type: "custom", formatter: p.kind === "oi" || p.kind === "oisum" ? fmtOi : fmtK, minMove: 0.0001 },
    }, k++);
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

/** Total open interest: each exchange's last value carried forward, summed from the minute all live ones have one. */
function oiSum() {
  const sum = panes.find((p) => p.id === "oi-all")!;
  sum.oiMin = new Map();
  const parts = panes.filter((p) => p.kind === "oi" && p.state === "live" && p.oiMin.size);
  if (!parts.length) return;
  const keys = [...new Set(parts.flatMap((p) => [...p.oiMin.keys()]))].sort((a, b) => a - b);
  const last = new Array(parts.length).fill(0);
  for (const m of keys) {
    parts.forEach((p, i) => { const x = p.oiMin.get(m); if (x) last[i] = x[3]; });
    if (last.every((v) => v > 0)) { const v = last.reduce((a, b) => a + b, 0); sum.oiMin.set(m, [v, v, v, v]); }
  }
}

function sums() {
  oiSum();
  for (const kind of ["spot", "perp"] as const) {
    const sum = panes.find((p) => p.id === kind)!;
    sum.minutes = new Map();
    for (const p of panes) {
      if (p.kind !== kind || p.state === "absent") continue;
      for (const [m, x] of p.minutes) {
        const y = sum.minutes.get(m);
        if (!y) sum.minutes.set(m, { ...x });
        else { y.lo = Math.min(y.lo, (y.b - y.s) + x.lo); y.hi = Math.max(y.hi, (y.b - y.s) + x.hi); y.b += x.b; y.s += x.s; }
      }
    }
  }
}

/** Minutes -> CVD candles of the timeframe (reset at 00:00 UTC if chosen). */
function bars(mins: Minutes): CandlestickData<UTCTimestamp>[] {
  const keys = [...mins.keys()].sort((a, b) => a - b);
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
  const keys = [...mins.keys()].sort((a, b) => a - b);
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
  const keys = [...price.keys()].sort((a, b) => a - b);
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

let priceShown = 0;
function draw(full = false) {
  sums();
  const pb = priceBars();
  if (full || pb.length !== priceShown) { priceSeries.setData(pb); priceShown = pb.length; }
  else if (pb.length) priceSeries.update(pb[pb.length - 1]);
  for (const p of panes) {
    if (!p.series) continue;
    const b = p.kind === "oi" || p.kind === "oisum" ? oiBars(p.oiMin) : bars(p.minutes);
    if (full || b.length !== p.shown) { p.series.setData(b); p.shown = b.length; }
    else if (b.length) p.series.update(b[b.length - 1]);
    p.lastBars = b;
  }
  legend();
  renderTape();
}

const STATE_TEXT: Record<string, string> = { connecting: "connecting…", live: "live", absent: "not listed", down: "reconnecting…", sum: "" };
function legend() {
  for (const p of panes) {
    if (!p.label) continue;
    const b = p.lastBars;
    const last = b?.[b.length - 1];
    const st = p.state === "sum" ? sumNote(p) : (p.note && p.state === "absent" ? p.note : STATE_TEXT[p.state]);
    const dot = p.state === "live" ? "on" : p.state === "absent" ? "off" : p.state === "sum" ? "" : "wait";
    const isOi = p.kind === "oi" || p.kind === "oisum";
    let val = "";
    if (last && isOi) {
      const ch = last.open ? (last.close / last.open - 1) * 100 : 0;
      val = `<b>${fmtK(last.close)}</b> · bar <span class="${ch >= 0 ? "up" : "down"}">${ch >= 0 ? "+" : "−"}${Math.abs(ch).toFixed(2)}%</span>`;
    } else if (last) {
      val = `<b class="${last.close >= 0 ? "up" : "down"}">${fmtK(last.close)}</b> · bar <span class="${last.close - last.open >= 0 ? "up" : "down"}">${fmtK(last.close - last.open)}</span>`;
    }
    p.label.innerHTML = `<span class="dot ${dot}"></span><span class="pn">${p.name}</span> <span class="muted">${st}</span> ${val}`;
  }
}
function sumNote(p: Pane) {
  const kind = p.id === "spot" ? "spot" : p.id === "perp" ? "perp" : "oi";
  const n = panes.filter((x) => x.kind === kind && x.state === "live").length;
  return `${n} exchange${n === 1 ? "" : "s"} live`;
}

// ------------------------------------------------------------------ controls
function renderMenu() {
  const row = (p: Pane) =>
    `<label class="ex-row"><input type="checkbox" data-id="${p.id}" ${on.includes(p.id) ? "checked" : ""} ${p.state === "absent" ? "disabled" : ""}>` +
    `<span>${p.name}</span>${p.state === "absent" ? `<span class="muted"> · ${p.note ?? "not listed"}</span>` : ""}</label>`;
  const isOi = (p: Pane) => p.kind === "oi" || p.kind === "oisum";
  $("ex-list").innerHTML = `<div class="ex-head">Cumulative delta</div>` + panes.filter((p) => !isOi(p)).map(row).join("") +
    `<div class="ex-head">Open interest</div>` + panes.filter(isOi).map(row).join("");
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

new ResizeObserver(() => requestAnimationFrame(placeLabels)).observe(host);
document.title = `CVD ${base()} · TonyFlowCharts`;
build();
setInterval(() => draw(false), 1000);
setInterval(() => { save(); big.save(); }, 30_000);
addEventListener("pagehide", () => big.save());

const bigSel = $("big-str") as HTMLSelectElement;
bigSel.value = big.strength;
bigSel.onchange = () => { big.setStrength(bigSel.value as Strength); tapeDirty = true; draw(true); };
const bigLab = $("big-labels") as HTMLInputElement;
bigLab.checked = big.labels;
bigLab.onchange = () => { big.labels = bigLab.checked; store.set("tfc-cvd-big-labels", big.labels); draw(true); };
let tapeOn = store.get("tfc-cvd-tape", innerWidth > 800);
const tapeShow = () => { $("tape").classList.toggle("hidden", !tapeOn); $("tape-btn").classList.toggle("active", tapeOn); requestAnimationFrame(placeLabels); };
$("tape-btn").onclick = () => { tapeOn = !tapeOn; store.set("tfc-cvd-tape", tapeOn); tapeShow(); };
tapeShow();
addEventListener("pagehide", save);
