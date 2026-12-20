// Live trade feeds from several exchanges, straight from the browser (public streams, no keys).
// Every feed turns its trades into { t, q, buy, p }: time (ms), size in the base coin, taker side, price.

import { REST as FUT_REST, WS_MARKET as FUT_WS } from "../web/binance";

const env = (import.meta as any).env ?? {};
export const SPOT_REST: string = env.VITE_BINANCE_SPOT_REST || "https://api.binance.com";
const SPOT_WS: string = env.VITE_BINANCE_SPOT_WS || "wss://stream.binance.com:9443/ws";

export interface Trade {
  t: number; q: number; buy: boolean; p: number;
  who?: string;  // taker's address (Hyperliquid)
  oid?: string;  // taker's order id where the exchange gives it (Coinbase): its fills are one order, exactly
}
export type State = "connecting" | "live" | "absent" | "down";
export type Kind = "perp" | "spot";

export interface Source {
  id: string;
  name: string;
  kind: Kind;
  /** history from Binance klines (1-minute taker buy volume) */
  klines?: "futures" | "spot";
  /** exchange symbol for a base coin, or null when this exchange has no such market */
  market(base: string): string | null;
  /** this market's size in the window's unit (the Binance futures contract): 1000PEPE on Binance = 1, PEPE spot = 1/1000 */
  mult?(base: string): number;
  open(market: string, base: string, onTrades: (t: Trade[]) => void, onState: (s: State, note?: string) => void): () => void;
}

/** LIT on Binance futures is Lighter; elsewhere the same ticker can be another coin, so it is shown only where it is surely Lighter. */
const ONLY_HERE: Record<string, string[]> = { LIT: ["bnf", "hl", "oi-bnf", "oi-hl"] };
const allowed = (id: string, base: string) => !ONLY_HERE[base] || ONLY_HERE[base].includes(id);

/** "1000PEPE" -> PEPE in lots of 1000: Binance (and Bybit) futures trade some cheap coins that way, Hyperliquid as kPEPE. */
export function unit(base: string): { coin: string; k: number } {
  const m = /^1000(.+)$/.exec(base);
  return m ? { coin: m[1], k: 1000 } : { coin: base, k: 1 };
}
const coinOf = (b: string) => unit(b).coin;
const perCoin = (b: string) => 1 / unit(b).k;            // a market quoted in single coins
const hlName = (b: string) => (unit(b).k === 1000 ? "k" : "") + unit(b).coin;

interface WsSpec<T extends { t: number } = Trade> {
  url: string;
  hello?: string;            // subscription message
  ping?: [string, number];   // [message, every ms]
  parse(msg: any): T[] | "absent" | null;
  check?: () => Promise<boolean>; // false: the market does not exist
}

/** A websocket that reconnects by itself, with a growing pause. */
function stream<T extends { t: number } = Trade>(spec: WsSpec<T>, onTrades: (t: T[]) => void, onState: (s: State, note?: string) => void): () => void {
  let ws: WebSocket | null = null, closed = false, tries = 0, pinger = 0, retry = 0, gotData = false;
  // some exchanges replay recent trades on subscribe: after a reconnect, those already counted are skipped
  let since = 0, last = 0;
  const start = async () => {
    if (closed) return;
    if (spec.check && tries === 0) {
      try {
        if (!(await spec.check())) { onState("absent"); return; }
      } catch { /* cannot check: try the stream anyway */ }
    }
    onState("connecting");
    try { ws = new WebSocket(spec.url); } catch { schedule(); return; }
    ws.onopen = () => {
      since = last;
      if (spec.hello) ws!.send(spec.hello);
      if (spec.ping) pinger = window.setInterval(() => { try { ws?.send(spec.ping![0]); } catch { /* reconnect handles it */ } }, spec.ping[1]);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string" || ev.data === "pong") return;
      let msg: any;
      try { msg = JSON.parse(ev.data); } catch { return; }
      const r = spec.parse(msg);
      if (r === "absent") { closed = true; ws?.close(); onState("absent"); return; }
      const fresh = r && r.length ? r.filter((t) => t.t > since) : null;
      if (fresh) for (const t of fresh) if (t.t > last) last = t.t;
      if (fresh && fresh.length) {
        if (!gotData) { gotData = true; tries = 0; onState("live"); }
        onTrades(fresh);
      }
    };
    ws.onclose = () => { window.clearInterval(pinger); if (!closed) { onState("down"); schedule(); } };
    ws.onerror = () => { /* onclose follows */ };
  };
  const schedule = () => {
    tries++;
    gotData = false;
    retry = window.setTimeout(start, Math.min(30_000, 1000 * 2 ** Math.min(tries, 5)));
  };
  start();
  return () => { closed = true; window.clearTimeout(retry); window.clearInterval(pinger); ws?.close(); };
}

const num = (x: any) => Number(x);

const binanceParse = (m: any): Trade[] | null =>
  m && m.e === "aggTrade" ? [{ t: num(m.T), q: num(m.q), buy: !m.m, p: num(m.p) }] : null;

const bybit = (category: "linear" | "spot") => (market: string, _b: string, on: (t: Trade[]) => void, st: (s: State) => void) => stream({
  url: `wss://stream.bybit.com/v5/public/${category}`,
  hello: JSON.stringify({ op: "subscribe", args: [`publicTrade.${market}`] }),
  ping: [JSON.stringify({ op: "ping" }), 20_000],
  parse: (m) => {
    if (m.op === "subscribe" && m.success === false) return "absent";
    if (!m.topic || !Array.isArray(m.data)) return null;
    return m.data.map((x: any) => ({ t: num(x.T), q: num(x.v), buy: x.S === "Buy", p: num(x.p) }));
  },
}, on, st);

// OKX swaps trade in contracts: size x contract value = coins
const OKX_CT: Record<string, number> = { BTC: 0.01, ETH: 0.1, SOL: 1 };
async function okxContract(inst: string, base: string): Promise<number | null> {
  try {
    const r = await fetch(`https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=${inst}`);
    const j = await r.json();
    const v = Number(j?.data?.[0]?.ctVal);
    if (j?.code === "0" && !j.data?.length) return 0; // no such swap
    if (v > 0) return v;
  } catch { /* CORS or network: fall back */ }
  return OKX_CT[base] ?? null;
}
const okx = (swap: boolean) => (market: string, base: string, on: (t: Trade[]) => void, st: (s: State, n?: string) => void) => {
  let mult = 1, stop: (() => void) | null = null, dead = false;
  (async () => {
    if (swap) {
      const v = await okxContract(market, unit(base).coin);
      if (!v) { st("absent", v === null ? "contract size unknown" : undefined); return; }
      mult = v;
    }
    if (dead) return;
    stop = stream({
      url: "wss://ws.okx.com:8443/ws/v5/public",
      hello: JSON.stringify({ op: "subscribe", args: [{ channel: "trades", instId: market }] }),
      ping: ["ping", 25_000],
      parse: (m) => {
        if (m.event === "error") return "absent";
        if (!m.arg || m.arg.channel !== "trades" || !Array.isArray(m.data)) return null;
        return m.data.map((x: any) => ({ t: num(x.ts), q: num(x.sz) * mult, buy: x.side === "buy", p: num(x.px) }));
      },
    }, on, st);
  })();
  return () => { dead = true; stop?.(); };
};

export const SOURCES: Source[] = [
  {
    id: "bnf", name: "Binance futures", kind: "perp", klines: "futures",
    market: (b) => `${b}USDT`,
    open: (m, _b, on, st) => stream({ url: `${FUT_WS}/${m.toLowerCase()}@aggTrade`, parse: binanceParse }, on, st),
  },
  {
    id: "bns", name: "Binance spot", kind: "spot", klines: "spot",
    market: (b) => allowed("bns", b) ? `${coinOf(b)}USDT` : null, mult: perCoin,
    open: (m, _b, on, st) => stream({
      url: `${SPOT_WS}/${m.toLowerCase()}@aggTrade`, parse: binanceParse,
      check: async () => (await fetch(`${SPOT_REST}/api/v3/exchangeInfo?symbol=${m}`)).ok,
    }, on, st),
  },
  { id: "byf", name: "Bybit futures", kind: "perp", market: (b) => allowed("byf", b) ? `${b}USDT` : null, open: bybit("linear") },
  { id: "bys", name: "Bybit spot", kind: "spot", market: (b) => allowed("bys", b) ? `${coinOf(b)}USDT` : null, mult: perCoin, open: bybit("spot") },
  { id: "okf", name: "OKX futures", kind: "perp", market: (b) => allowed("okf", b) ? `${coinOf(b)}-USDT-SWAP` : null, mult: perCoin, open: okx(true) },
  { id: "oks", name: "OKX spot", kind: "spot", market: (b) => allowed("oks", b) ? `${coinOf(b)}-USDT` : null, mult: perCoin, open: okx(false) },
  {
    id: "cb", name: "Coinbase spot", kind: "spot", market: (b) => allowed("cb", b) ? `${coinOf(b)}-USD` : null, mult: perCoin,
    open: (m, _b, on, st) => stream({
      url: "wss://ws-feed.exchange.coinbase.com",
      hello: JSON.stringify({ type: "subscribe", product_ids: [m], channels: ["matches"] }),
      parse: (x) => {
        if (x.type === "error") return "absent";
        if (x.type !== "match") return null;
        // Coinbase gives the maker's side: a resting sell filled means the taker bought
        return [{ t: Date.parse(x.time), q: num(x.size), buy: x.side === "sell", p: num(x.price), oid: x.taker_order_id }];
      },
    }, on, st),
  },
  {
    id: "hl", name: "Hyperliquid", kind: "perp", market: (b) => allowed("hl", b) ? hlName(b) : null,
    open: (m, _b, on, st) => stream({
      url: "wss://api.hyperliquid.xyz/ws",
      hello: JSON.stringify({ method: "subscribe", subscription: { type: "trades", coin: m } }),
      ping: [JSON.stringify({ method: "ping" }), 30_000],
      parse: (x) => {
        if (x.channel === "error") return "absent";
        if (x.channel !== "trades" || !Array.isArray(x.data)) return null;
        // side is the taker's: B = bought, A = sold
        // users = [buyer, seller]: the taker is the buyer when side is B
        return x.data.map((d: any) => ({ t: num(d.time), q: num(d.sz), buy: d.side === "B", p: num(d.px), who: d.users?.[d.side === "B" ? 0 : 1] }));
      },
    }, on, st),
  },
];

/** 1-minute klines from Binance (futures or spot): [open ms, open, high, low, close, volume, taker buy volume]. */
export async function minuteKlines(which: "futures" | "spot", symbol: string, pages = 2): Promise<number[][]> {
  const base = which === "futures" ? `${FUT_REST}/fapi/v1/klines` : `${SPOT_REST}/api/v3/klines`;
  const limit = which === "futures" ? 1500 : 1000;
  let out: number[][] = [];
  let end: number | null = null;
  for (let i = 0; i < pages; i++) {
    const u = `${base}?symbol=${symbol}&interval=1m&limit=${limit}${end ? `&endTime=${end}` : ""}`;
    const r = await fetch(u);
    if (!r.ok) break;
    const rows: any[] = await r.json();
    if (!rows.length) break;
    out = rows.map((k) => [num(k[0]), num(k[1]), num(k[2]), num(k[3]), num(k[4]), num(k[5]), num(k[9])]).concat(out);
    end = num(rows[0][0]) - 1;
  }
  return out;
}


// ------------------------------------------------------------------ open interest (in coins)
export interface OiPoint { t: number; v: number }
export interface OiSource {
  id: string; name: string;
  market(base: string): string | null;
  mult?(base: string): number;
  open(market: string, base: string, on: (p: OiPoint[]) => void, st: (s: State, note?: string) => void): () => void;
  /** past values, Binance only: 5-minute points of the last ~40 hours */
  history?(market: string): Promise<OiPoint[]>;
}

/** Binance has no open-interest stream: ask every 5 seconds. */
function poll(url: string, read: (j: any) => number | null, on: (p: OiPoint[]) => void, st: (s: State) => void): () => void {
  let dead = false, timer = 0, ok = false;
  const tick = async () => {
    if (dead) return;
    try {
      const r = await fetch(url);
      if (r.status === 400) { st("absent"); return; }
      const v = read(await r.json());
      if (v !== null && v > 0) { if (!ok) { ok = true; st("live"); } on([{ t: Date.now(), v }]); }
    } catch { if (ok) { ok = false; st("down"); } }
    timer = window.setTimeout(tick, 5000);
  };
  st("connecting");
  tick();
  return () => { dead = true; window.clearTimeout(timer); };
}

export const OI_SOURCES: OiSource[] = [
  {
    id: "oi-bnf", name: "OI Binance", market: (b) => `${b}USDT`,
    open: (m, _b, on, st) => poll(`${FUT_REST}/fapi/v1/openInterest?symbol=${m}`, (j) => Number(j?.openInterest) || null, on, st),
    history: async (m) => {
      const r = await fetch(`${FUT_REST}/futures/data/openInterestHist?symbol=${m}&period=5m&limit=500`);
      if (!r.ok) return [];
      const rows: any[] = await r.json();
      return rows.map((x) => ({ t: Number(x.timestamp), v: Number(x.sumOpenInterest) })).filter((x) => x.v > 0);
    },
  },
  {
    id: "oi-byf", name: "OI Bybit", market: (b) => allowed("oi-byf", b) ? `${b}USDT` : null,
    open: (m, _b, on, st) => stream<OiPoint>({
      url: "wss://stream.bybit.com/v5/public/linear",
      hello: JSON.stringify({ op: "subscribe", args: [`tickers.${m}`] }),
      ping: [JSON.stringify({ op: "ping" }), 20_000],
      parse: (x) => {
        if (x.op === "subscribe" && x.success === false) return "absent";
        const v = Number(x?.data?.openInterest); // deltas carry it only when it changed
        return x.topic && v > 0 ? [{ t: Number(x.ts) || Date.now(), v }] : null;
      },
    }, on, st),
  },
  {
    id: "oi-okf", name: "OI OKX", market: (b) => allowed("oi-okf", b) ? `${coinOf(b)}-USDT-SWAP` : null, mult: perCoin,
    open: (m, _b, on, st) => stream<OiPoint>({
      url: "wss://ws.okx.com:8443/ws/v5/public",
      hello: JSON.stringify({ op: "subscribe", args: [{ channel: "open-interest", instId: m }] }),
      ping: ["ping", 25_000],
      parse: (x) => {
        if (x.event === "error") return "absent";
        if (x.arg?.channel !== "open-interest" || !Array.isArray(x.data)) return null;
        return x.data.map((d: any) => ({ t: Number(d.ts), v: Number(d.oiCcy) })).filter((d: OiPoint) => d.v > 0);
      },
    }, on, st),
  },
  {
    id: "oi-hl", name: "OI Hyperliquid", market: (b) => allowed("oi-hl", b) ? hlName(b) : null,
    open: (m, _b, on, st) => stream<OiPoint>({
      url: "wss://api.hyperliquid.xyz/ws",
      hello: JSON.stringify({ method: "subscribe", subscription: { type: "activeAssetCtx", coin: m } }),
      ping: [JSON.stringify({ method: "ping" }), 30_000],
      parse: (x) => {
        if (x.channel === "error") return "absent";
        const v = Number(x?.data?.ctx?.openInterest);
        return x.channel === "activeAssetCtx" && v > 0 ? [{ t: Date.now(), v }] : null;
      },
    }, on, st),
  },
];


/** A Hyperliquid account's position in one coin (public: every account is on-chain). */
export interface HlPosition { size: number; entry: number; lev: number; levType: string; liq: number | null; value: number }
export async function hlPosition(user: string, coin: string): Promise<HlPosition | null> {
  const r = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "clearinghouseState", user }),
  });
  if (!r.ok) return null;
  const j = await r.json();
  const p = (j?.assetPositions ?? []).map((a: any) => a.position).find((x: any) => x?.coin === coin);
  if (!p) return { size: 0, entry: 0, lev: 0, levType: "", liq: null, value: 0 };
  return {
    size: Number(p.szi), entry: Number(p.entryPx), lev: Number(p.leverage?.value) || 0, levType: p.leverage?.type ?? "",
    liq: p.liquidationPx ? Number(p.liquidationPx) : null, value: Number(p.positionValue),
  };
}
