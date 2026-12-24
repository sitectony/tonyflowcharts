/**
 * TonyFlowCharts web: open interest straight from Binance (the same as server/oi.py does for the desktop app).
 * History: /futures/data/openInterestHist (only the last ~30 days, 5-minute and longer periods).
 * Live: /fapi/v1/openInterest every few seconds while the chart asks. These finer samples are kept on this computer for
 * 30 days (store.ts): Binance itself gives past open interest only in 5-minute steps.
 */
import type { OpenInterest } from "../api";
import { REST } from "./binance";
import { readOi, writeOi } from "./store";

const HIST_DAYS = 29;
const KEEP_MS = 30 * 86_400_000; // live samples kept
const NEAR_MS = 90_000;       // a 5-minute history point is used only where no live sample is this close
const LIVE_POLL_MS = 5000;
const ACTIVE_MS = 120_000;
const PERIODS: [number, string][] = [[300, "5m"], [900, "15m"], [1800, "30m"], [3600, "1h"], [7200, "2h"], [14400, "4h"],
  [21600, "6h"], [43200, "12h"], [86400, "1d"]];

const hist = new Map<string, { fetched: number; rows: [number, number][] }>();
const live = new Map<string, [number, number][]>();
const unsaved = new Map<string, [number, number][]>();
const loading = new Map<string, Promise<void>>();

/** Samples of this symbol, first those kept from before (also by other tabs). */
async function samples(symbol: string): Promise<[number, number][]> {
  if (!loading.has(symbol)) {
    loading.set(symbol, (async () => {
      let old: [number, number][] = [];
      const name = `tfc-oi-${symbol}`; // (where they were until December 2026)
      try { old = JSON.parse(localStorage.getItem(name) ?? "[]"); } catch { /* none, or no storage */ }
      if (!Array.isArray(old)) old = [];
      if (old.length && await writeOi(symbol, old)) try { localStorage.removeItem(name); } catch { /* fine */ }
      const all = new Map([...old, ...await readOi(symbol)]);
      live.set(symbol, [...all].filter((r) => r[0] > Date.now() - KEEP_MS).sort((a, b) => a[0] - b[0]));
    })());
  }
  await loading.get(symbol);
  return live.get(symbol)!;
}

let lastSave = 0;
function save(force = false) {
  if (!force && Date.now() - lastSave < 20_000) return;
  lastSave = Date.now();
  for (const [symbol, rows] of unsaved) if (rows.length) { unsaved.set(symbol, []); writeOi(symbol, rows); }
}
if (typeof window !== "undefined") window.addEventListener("pagehide", () => save(true));
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") save(true); });

const firstFrom = (rows: [number, number][], t: number) => {
  let lo = 0, hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m][0] < t) lo = m + 1; else hi = m; }
  return lo;
};

/** Every live sample, and the 5-minute history points only where there are no live samples near them. */
function merge(hist: [number, number][], rows: [number, number][], a: number, b: number) {
  const out = new Map<number, number>();
  for (let i = firstFrom(rows, a); i < rows.length && rows[i][0] <= b; i++) out.set(rows[i][0], rows[i][1]);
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
        const rows = await samples(sym), ms = Number(x.time);
        if (rows.length && ms <= rows[rows.length - 1][0]) continue; // (no newer value yet)
        const row: [number, number] = [ms, Number(x.openInterest)];
        rows.push(row);
        unsaved.get(sym)?.push(row) ?? unsaved.set(sym, [row]);
        while (rows.length && rows[0][0] < Date.now() - KEEP_MS) rows.shift();
        save();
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
  const merged = merge(pts, await samples(symbol), a, b);
  const keys = [...merged.keys()].sort((x, y) => x - y);
  return { t: keys.map((k) => k / 1000), oi: keys.map((k) => merged.get(k)!), period, note };
}
