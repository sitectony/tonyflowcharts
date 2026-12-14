/**
 * TonyFlowCharts web: open interest straight from Binance (the same as server/oi.py does for the desktop app).
 * History: /futures/data/openInterestHist (only the last ~30 days, 5-minute and longer periods).
 * Live: /fapi/v1/openInterest every few seconds while the chart asks (samples kept in this page only).
 */
import type { OpenInterest } from "../api";
import { REST } from "./binance";

const HIST_DAYS = 29;
const LIVE_POLL_MS = 5000;
const ACTIVE_MS = 120_000;
const PERIODS: [number, string][] = [[300, "5m"], [900, "15m"], [1800, "30m"], [3600, "1h"], [7200, "2h"], [14400, "4h"],
  [21600, "6h"], [43200, "12h"], [86400, "1d"]];

const hist = new Map<string, { fetched: number; rows: [number, number][] }>();
const live = new Map<string, [number, number][]>();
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
        const rows = live.get(sym) ?? [];
        rows.push([Number(x.time), Number(x.openInterest)]);
        while (rows.length && rows[0][0] < Date.now() - 2 * 86_400_000) rows.shift();
        live.set(sym, rows);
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
  const merged = new Map<number, number>();
  for (const [ms, v] of pts) if (ms >= a && ms <= b) merged.set(ms, v);
  const lastHist = merged.size ? Math.max(...merged.keys()) : 0;
  for (const [ms, v] of live.get(symbol) ?? []) if (ms >= a && ms <= b && ms > lastHist) merged.set(ms, v);
  const keys = [...merged.keys()].sort((x, y) => x - y);
  return { t: keys.map((k) => k / 1000), oi: keys.map((k) => merged.get(k)!), period, note };
}
