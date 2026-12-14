/**
 * TonyFlowCharts web: Binance USDT-M futures straight from the browser (public data, no account, no keys).
 *
 * Binance counts request "weight" per minute and per IP address. This page keeps its own count and stays well
 * below the limit, so a visitor's own trading apps on the same connection are never pushed out. Background work
 * (filling older trades) gets only part of the budget, so what the chart is waiting for never queues behind it.
 */
// (tests point these at a stand-in for Binance: VITE_BINANCE_REST / _WS_MARKET / _WS_PUBLIC at build time)
const env = import.meta.env;
export const REST: string = env.VITE_BINANCE_REST || "https://fapi.binance.com";
export const WS_MARKET: string = env.VITE_BINANCE_WS_MARKET || "wss://fstream.binance.com/market/ws";   // trades
export const WS_PUBLIC: string = env.VITE_BINANCE_WS_PUBLIC || "wss://fstream.binance.com/public/ws";   // order book

const LIMIT = 2400;          // Binance's weight per minute for one IP (read again from exchangeInfo)
const SHARE = 0.6;           // this page uses at most this share of it
const FILL_SHARE = 0.4;      // background filling stops here

export class Blocked extends Error {}

export const weight = { used: 0, minute: 0, limit: LIMIT, pauseUntil: 0, pauses: 0 };

const minuteNow = () => Math.floor(Date.now() / 60000);
function usedNow() {
  if (weight.minute !== minuteNow()) { weight.minute = minuteNow(); weight.used = 0; }
  return weight.used;
}
export const weightUsed = () => usedNow();
export const weightBudget = () => Math.floor(weight.limit * SHARE);
export const pausedFor = () => Math.max(0, (weight.pauseUntil - Date.now()) / 1000);

let blocked: string | null = null;
export const blockedText = () => blocked;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET a public endpoint, waiting for room in this minute's weight first. */
export async function get<T = any>(path: string, params: Record<string, string | number>, w: number, background = false): Promise<T> {
  const share = background ? FILL_SHARE : SHARE;
  for (let tries = 0; ; tries++) {
    if (blocked) throw new Blocked(blocked);
    const wait = Math.max(pausedFor() * 1000, usedNow() + w > weight.limit * share ? (60 - (Date.now() / 1000) % 60) * 1000 + 50 : 0);
    if (wait > 0) { await sleep(Math.min(wait, 5000)); continue; }
    weight.used += w;
    const url = `${REST}${path}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`;
    let r: Response;
    try {
      r = await fetch(url);
    } catch (e) {
      if (tries < 3) { await sleep(1000 * (tries + 1)); continue; }
      throw new Error(`No answer from Binance (${(e as Error).message}). Check the internet connection.`);
    }
    const h = r.headers.get("x-mbx-used-weight-1m");
    if (h) { weight.minute = minuteNow(); weight.used = Math.max(weight.used, Number(h)); }
    if (r.status === 429) {
      weight.pauses++;
      weight.pauseUntil = Date.now() + Math.max(1, Number(r.headers.get("retry-after")) || 30) * 1000;
      continue;
    }
    if (r.status === 451 || r.status === 403) {
      blocked = "Binance does not give its futures data to this location (for example the USA). Try another network or a VPN.";
      throw new Blocked(blocked);
    }
    if (r.status === 418) {
      blocked = "Binance has blocked this connection for a while (too many requests). Try again later.";
      throw new Blocked(blocked);
    }
    if (!r.ok) {
      if (r.status >= 500 && tries < 3) { await sleep(1500 * (tries + 1)); continue; }
      let msg = r.statusText;
      try { msg = (await r.json()).msg ?? msg; } catch { /* not JSON */ }
      throw new Error(`Binance: ${msg} (${r.status})`);
    }
    return r.json() as Promise<T>;
  }
}

/** A decimal string from Binance as whole units with `d` decimals (exact, no floating point on the way). */
export function units(s: string, d: number): number {
  const neg = s.startsWith("-");
  const [a, b = ""] = (neg ? s.slice(1) : s).split(".");
  const v = Number(a + (b + "0".repeat(d)).slice(0, d));
  return neg ? -v : v;
}

const decimals = (step: string) => {
  const t = step.replace(/0+$/, "");
  const i = t.indexOf(".");
  return i < 0 ? 0 : t.length - i - 1;
};

export interface SymbolSpec { symbol: string; tick: number; dp: number; dq: number; status: string }

let info: Promise<Map<string, SymbolSpec>> | null = null;
/** Tick sizes and decimals of every USDT-M symbol (loaded once). */
export function exchangeInfo(): Promise<Map<string, SymbolSpec>> {
  info ??= get<any>("/fapi/v1/exchangeInfo", {}, 1).then((x) => {
    for (const l of x.rateLimits ?? []) {
      if (l.rateLimitType === "REQUEST_WEIGHT" && l.interval === "MINUTE") weight.limit = Math.floor(l.limit / (l.intervalNum || 1));
    }
    const m = new Map<string, SymbolSpec>();
    for (const s of x.symbols ?? []) {
      const f: Record<string, any> = {};
      for (const y of s.filters) f[y.filterType] = y;
      m.set(s.symbol, {
        symbol: s.symbol, tick: Number(f.PRICE_FILTER.tickSize), dp: decimals(f.PRICE_FILTER.tickSize),
        dq: decimals(f.LOT_SIZE.stepSize), status: s.status ?? "TRADING",
      });
    }
    return m;
  }).catch((e) => { info = null; throw e; });
  return info;
}

/** Binance's clock minus this device's clock (ms), from the quickest of a few round trips. */
export async function clockOffset(): Promise<number> {
  let best: [number, number] | null = null;
  for (let i = 0; i < 3; i++) {
    const a = Date.now();
    const x = await get<{ serverTime: number }>("/fapi/v1/time", {}, 1);
    const b = Date.now();
    if (!best || b - a < best[0]) best = [b - a, x.serverTime - (a + b) / 2];
  }
  return best![1];
}
