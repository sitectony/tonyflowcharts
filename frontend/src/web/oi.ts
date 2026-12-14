/**
 * TonyFlowCharts web: open interest straight from Binance (the same as server/oi.py does for the desktop app).
 * History: /futures/data/openInterestHist (only the last ~30 days, 5-minute and longer periods).
 * Live: /fapi/v1/openInterest every few seconds while the chart asks (samples kept in this page only).
 */
import type { OpenInterest } from "../api";
import { REST } from "./binance";

const HIST_DAYS = 29;
const KEEP_MS = 86_400_000;   // live samples kept (also in this browser's storage, so a reopened page keeps them)
const NEAR_MS = 90_000;       // a 5-minute history point is used only where no live sample is this close
const LIVE_POLL_MS = 5000;
const ACTIVE_MS = 120_000;
const PERIODS: [number, string][] = [[300, "5m"], [900, "15m"], [1800, "30m"], [3600, "1h"], [7200, "2h"], [14400, "4h"],
  [21600, "6h"], [43200, "12h"], [86400, "1d"]];

const hist = new Map<string, { fetched: number; rows: [number, number][] }>();
const live = new Map<string, [number, number][]>();
const saved = new Map<string, number>();

function samples(symbol: string): [number, number][] {
  let rows = live.get(symbol);
  if (!rows) {
    let got: [number, number][] = [];
    try { got = JSON.parse(localStorage.getItem(`tfc-oi-${symbol}`) ?? "[]"); } catch { /* none, or no storage */ }
    rows = Array.isArray(got) ? got.filter((r) => r[0] > Date.now() - KEEP_MS) : [];
    live.set(symbol, rows);
  }
  return rows;
}

function store(symbol: string) {
  if (Date.now() - (saved.get(symbol) ?? 0) < 30_000) return;
  saved.set(symbol, Date.now());
  try { localStorage.setItem(`tfc-oi-${symbol}`, JSON.stringify(live.get(symbol) ?? [])); } catch { /* full, or no storage */ }
}

/** Every live sample, and the 5-minute history points only where there are no live samples near them. */
function merge(hist: [number, number][], rows: [number, number][], a: number, b: number) {
  const out = new Map<number, number>();
  for (const [ms, v] of rows) if (ms >= a && ms <= b) out.set(ms, v);
  const keys = [...out.keys()].sort((x, y) => x - y);
  for (const [ms, v] of hist) {
    if (ms < a || ms > b) continue;
    let lo = 0, hi = keys.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m] < ms) lo = m + 1; else hi = m; }
    const near = (lo < keys.length && keys[lo] - ms < NEAR_MS) || (lo > 0 && ms - keys[lo - 1] < NEAR_MS);
    if (!near) out.set(ms, v);
  }
  return out;
}
const active = new Map<string, number>();
let poller: number | undefined;
let blocked: string | null = null;

const periodFor = (tf: number) => PERIODS.reduce((best, p) => (p[0] <= tf ? p : best), PERIODS[0]);

async function chunk(symbol: string, ps: number, period: string, c: number): Promise<[number, number][]> {
  const key = `${symbol}|${period}|${c}`, span = 500 * ps * 1000, now = Date.now();
  const t0 = c * span, t1 = (c + 1) * span - 1;
  const hit = hist.get(key);
  if (hit && (t1 < hit.fetched - ps * 1000 || now - hit.fetched < 60_000)) return hit.rows;
  const start = Math.max(t0, now - HIST_DAYS * 86_400_000), end = Math.min(t1, now);
  if (start >= end) return [];
  const r = await fetch(`${REST}/futures/data/openInterestHist?${new URLSearchParams({
    symbol, period, startTime: String(start), endTime: String(end), limit: "500" })}`);
  if (r.status === 451 || r.status === 403 || r.status === 418) { blocked = `Binance answered ${r.status}`; return []; }
  if (r.status === 400) return [];
  if (!r.ok) throw new Error(`Binance ${r.status}`);
  const rows = ((await r.json()) as any[]).map((x) => [Number(x.timestamp), Number(x.sumOpenInterest)] as [number, number]);
  hist.set(key, { fetched: now, rows });
  return rows;
}

function watch(symbol: string) {
  active.set(symbol, Date.now());
  if (poller !== undefined) return;
  poller = window.setInterval(async () => {
    for (const [sym, t] of active) {
      if (Date.now() - t > ACTIVE_MS) { active.delete(sym); continue; }
      try {
        const r = await fetch(`${REST}/fapi/v1/openInterest?symbol=${sym}`);
        if (!r.ok) continue;
        const x = await r.json();
        const rows = samples(sym), ms = Number(x.time);
        if (rows.length && ms <= rows[rows.length - 1][0]) continue; // (no newer value yet)
        rows.push([ms, Number(x.openInterest)]);
        while (rows.length && rows[0][0] < Date.now() - KEEP_MS) rows.shift();
        store(sym);
      } catch { /* the next poll tries again */ }
    }
    if (!active.size) { clearInterval(poller); poller = undefined; }
  }, LIVE_POLL_MS);
}

export async function webOi(symbol: string, tFrom: number, tTo: number, tf: number): Promise<OpenInterest> {
  const now = Date.now() / 1000;
  if (tTo > now - 600) watch(symbol);
  const [ps, period] = periodFor(tf), span = 500 * ps * 1000;
  const lo = Math.max(tFrom * 1000 - ps * 1000, Date.now() - HIST_DAYS * 86_400_000), hi = Math.min(tTo * 1000 + ps * 1000, Date.now());
  let pts: [number, number][] = [], note: string | null = null;
  try {
    for (let c = Math.floor(lo / span); hi > lo && c <= Math.floor(hi / span); c++) pts = pts.concat(await chunk(symbol, ps, period, c));
  } catch (e) {
    note = `Open interest history not available (${(e as Error).message})`;
  }
  if (tFrom < now - HIST_DAYS * 86400) note ??= "Binance keeps open interest history only for the last 30 days";
  if (blocked && !pts.length) note = `Binance refuses open interest data from this location (${blocked})`;
  const a = (tFrom - 3600) * 1000, b = (tTo + 3600) * 1000;
  const merged = merge(pts, samples(symbol), a, b);
  const keys = [...merged.keys()].sort((x, y) => x - y);
  return { t: keys.map((k) => k / 1000), oi: keys.map((k) => merged.get(k)!), period, note };
}
