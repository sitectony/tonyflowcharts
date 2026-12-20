// Live order books of several exchanges, straight from the browser (public streams).
// Every book keeps price -> size in the window's units (sizes in the Binance futures contract, prices per that unit:
// for 1000PEPE, PEPE spot sizes are divided by 1000 and prices multiplied by 1000).

import { REST as FUT_REST, WS_PUBLIC as FUT_WS_DEPTH } from "../web/binance";
import { SPOT_REST, unit, type State } from "./feeds";

const env = (import.meta as any).env ?? {};
const SPOT_WS: string = env.VITE_BINANCE_SPOT_WS || "wss://stream.binance.com:9443/ws";

export class Book {
  bids = new Map<number, number>();
  asks = new Map<number, number>();
  // a deeper picture from a REST snapshot every 30 s: the live streams carry only the levels near the price
  deepBids = new Map<number, number>();
  deepAsks = new Map<number, number>();
  ready = false;
  t = 0; // last update, local clock
  clear() { this.bids.clear(); this.asks.clear(); this.ready = false; }
  set(side: Map<number, number>, p: number, q: number) { if (q > 0) side.set(p, q); else side.delete(p); }
  mid(): number | null {
    let bb = -Infinity, ba = Infinity;
    for (const p of this.bids.keys()) if (p > bb) bb = p;
    for (const p of this.asks.keys()) if (p < ba) ba = p;
    return Number.isFinite(bb) && Number.isFinite(ba) ? (bb + ba) / 2 : null;
  }
}

export interface BookSource {
  id: string;            // same ids as the trade feeds: bnf, bns, byf, okf, hl
  name: string;
  spot: boolean;
  market(base: string): string | null;
  open(base: string, book: Book, st: (s: State, note?: string) => void): () => void;
  /** a deep snapshot (thousands of levels), where the exchange gives one */
  deep?(base: string): Promise<{ bids: [number, number][]; asks: [number, number][] } | null>;
}

// OKX contract value (coins per contract), asked once per coin
const okxCt = new Map<string, Promise<number>>();
function okxContract(coin: string): Promise<number> {
  if (!okxCt.has(coin)) {
    okxCt.set(coin, (async () => {
      try {
        const j = await (await fetch(`https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=${coin}-USDT-SWAP`)).json();
        const v = Number(j?.data?.[0]?.ctVal);
        if (v > 0) return v;
      } catch { /* fall back */ }
      return ({ BTC: 0.01, ETH: 0.1, SOL: 1 } as Record<string, number>)[coin] ?? 0;
    })());
  }
  return okxCt.get(coin)!;
}
/** Hyperliquid groups its book by significant figures: pick the grouping nearest 0.02% of the price. */
const hlSig = (price: number) => Math.max(2, Math.min(5, Math.ceil(Math.log10(price)) - Math.floor(Math.log10(price * 0.0002))));

const ONLY_HERE: Record<string, string[]> = { LIT: ["bnf", "hl"] };
const allowed = (id: string, b: string) => !ONLY_HERE[b] || ONLY_HERE[b].includes(id);
const coinOf = (b: string) => unit(b).coin;
const hlName = (b: string) => (unit(b).k === 1000 ? "k" : "") + unit(b).coin;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A websocket that reconnects by itself. */
function socket(url: string, hello: string | null, ping: [string, number] | null,
  onMsg: (m: any) => void, onOpen: () => void, onDown: () => void): () => void {
  let ws: WebSocket | null = null, closed = false, tries = 0, pinger = 0, retry = 0;
  const start = () => {
    if (closed) return;
    try { ws = new WebSocket(url); } catch { again(); return; }
    ws.onopen = () => { tries = 0; onOpen(); if (hello) ws!.send(hello); if (ping) pinger = window.setInterval(() => { try { ws?.send(ping[0]); } catch { /* reconnects */ } }, ping[1]); };
    ws.onmessage = (e) => { if (typeof e.data !== "string" || e.data === "pong") return; try { onMsg(JSON.parse(e.data)); } catch { /* skip */ } };
    ws.onclose = () => { window.clearInterval(pinger); if (!closed) { onDown(); again(); } };
  };
  const again = () => { tries++; retry = window.setTimeout(start, Math.min(30_000, 1000 * 2 ** Math.min(tries, 5))); };
  start();
  return () => { closed = true; window.clearTimeout(retry); window.clearInterval(pinger); ws?.close(); };
}

/** Binance: a REST snapshot, then the diff stream (futures check `pu`, spot checks `U = previous u + 1`). */
function binance(spot: boolean) {
  return (base: string, book: Book, st: (s: State, n?: string) => void) => {
    const sym = spot ? `${coinOf(base)}USDT` : `${base}USDT`;
    const k = spot ? unit(base).k : 1;           // spot sizes are single coins: in the window's lots
    let u = 0, buf: any[] = [], syncing = false, dead = false;
    const apply = (x: any) => {
      for (const [p, q] of x.b) book.set(book.bids, Number(p) * k, Number(q) / k);
      for (const [p, q] of x.a) book.set(book.asks, Number(p) * k, Number(q) / k);
      u = x.u; book.t = Date.now();
    };
    const sync = async () => {
      if (syncing || dead) return;
      syncing = true;
      try {
        const url = spot ? `${SPOT_REST}/api/v3/depth?symbol=${sym}&limit=1000` : `${FUT_REST}/fapi/v1/depth?symbol=${sym}&limit=1000`;
        const r = await fetch(url);
        if (r.status === 400) { st("absent"); dead = true; return; }
        const snap = await r.json();
        book.clear();
        for (const [p, q] of snap.bids) book.set(book.bids, Number(p) * k, Number(q) / k);
        for (const [p, q] of snap.asks) book.set(book.asks, Number(p) * k, Number(q) / k);
        const L = snap.lastUpdateId;
        for (let i = 0; i < 50 && !buf.some((x) => x.u >= L); i++) await sleep(100);
        const evs = buf.filter((x) => x.u > L);
        buf = [];
        if (!evs.length || evs[0].U > L + 1) throw new Error("stream ahead of snapshot");
        u = L;
        for (const x of evs) apply(x);
        book.ready = true;
        st("live");
      } catch {
        book.ready = false; buf = [];
        await sleep(1500);
      } finally { syncing = false; }
    };
    const stop = socket(`${spot ? SPOT_WS : FUT_WS_DEPTH}/${sym.toLowerCase()}@depth@100ms`, null, null, (x) => {
      if (x.e !== "depthUpdate") return;
      if (!book.ready) { buf.push(x); if (buf.length > 600) buf.shift(); sync(); return; }
      const gap = spot ? x.U !== u + 1 : x.pu !== u;
      if (gap) { book.ready = false; buf = [x]; sync(); return; }
      apply(x);
    }, () => st("connecting"), () => { book.ready = false; st("down"); });
    return () => { dead = true; stop(); };
  };
}

export const BOOKS: BookSource[] = [
  { id: "bnf", name: "Binance futures", spot: false, market: (b) => `${b}USDT`, open: binance(false) },
  {
    id: "bns", name: "Binance spot", spot: true, market: (b) => allowed("bns", b) ? `${coinOf(b)}USDT` : null, open: binance(true),
    deep: async (b) => {
      const r = await fetch(`${SPOT_REST}/api/v3/depth?symbol=${coinOf(b)}USDT&limit=5000`);
      if (!r.ok) return null;
      const j = await r.json(), k = unit(b).k;
      const conv = (l: string[][]) => l.map(([p, q]) => [Number(p) * k, Number(q) / k] as [number, number]);
      return { bids: conv(j.bids), asks: conv(j.asks) };
    },
  },
  {
    // Bybit: 200 levels, a snapshot then deltas on the same stream
    id: "byf", name: "Bybit futures", spot: false, market: (b) => allowed("byf", b) ? `${b}USDT` : null,
    open: (base, book, st) => socket("wss://stream.bybit.com/v5/public/linear",
      JSON.stringify({ op: "subscribe", args: [`orderbook.200.${base}USDT`] }), [JSON.stringify({ op: "ping" }), 20_000], (x) => {
        if (x.op === "subscribe" && x.success === false) { st("absent", String(x.ret_msg ?? "")); return; }
        if (!x.topic?.startsWith("orderbook") || !x.data) return;
        if (x.type === "snapshot" || x.data.u === 1) book.clear();
        for (const [p, q] of x.data.b ?? []) book.set(book.bids, Number(p), Number(q));
        for (const [p, q] of x.data.a ?? []) book.set(book.asks, Number(p), Number(q));
        book.t = Date.now();
        if (!book.ready) { book.ready = true; st("live"); }
      }, () => st("connecting"), () => { book.ready = false; st("down"); }),
  },
  {
    // OKX: 400 levels in contracts (x contract value = coins), a snapshot then updates
    id: "okf", name: "OKX futures", spot: false, market: (b) => allowed("okf", b) ? `${coinOf(b)}-USDT-SWAP` : null,
    open: (base, book, st) => {
      let stop: (() => void) | null = null, dead = false;
      (async () => {
        const inst = `${coinOf(base)}-USDT-SWAP`;
        const ct = await okxContract(coinOf(base));
        if (!ct) { st("absent", "contract size unknown"); return; }
        const k = ct / unit(base).k; // contracts -> window lots
        const pk = unit(base).k;
        if (dead) return;
        stop = socket("wss://ws.okx.com:8443/ws/v5/public", JSON.stringify({ op: "subscribe", args: [{ channel: "books", instId: inst }] }),
          ["ping", 25_000], (x) => {
            if (x.event === "error") { st("absent"); return; }
            if (x.arg?.channel !== "books" || !x.data?.[0]) return;
            const d = x.data[0];
            if (x.action === "snapshot") book.clear();
            for (const [p, q] of d.bids ?? []) book.set(book.bids, Number(p) * pk, Number(q) * k);
            for (const [p, q] of d.asks ?? []) book.set(book.asks, Number(p) * pk, Number(q) * k);
            book.t = Date.now();
            if (!book.ready) { book.ready = true; st("live"); }
          }, () => st("connecting"), () => { book.ready = false; st("down"); });
      })();
      return () => { dead = true; stop?.(); };
    },
    deep: async (b) => {
      const ct = await okxContract(coinOf(b));
      if (!ct) return null;
      const r = await fetch(`https://www.okx.com/api/v5/market/books-full?instId=${coinOf(b)}-USDT-SWAP&sz=5000`);
      if (!r.ok) return null;
      const d = (await r.json())?.data?.[0];
      if (!d) return null;
      const k = ct / unit(b).k, pk = unit(b).k;
      const conv = (l: string[][]) => l.map(([p, q]) => [Number(p) * pk, Number(q) * k] as [number, number]);
      return { bids: conv(d.bids), asks: conv(d.asks) };
    },
  },
  {
    // Hyperliquid: 20 levels a side, the whole book every update; grouped by significant figures so that the
    // 20 levels reach about 0.4% from the price (for BTC: $10 levels)
    id: "hl", name: "Hyperliquid", spot: false, market: (b) => allowed("hl", b) ? hlName(b) : null,
    open: (base, book, st) => {
      let stop: (() => void) | null = null, dead = false;
      (async () => {
        let sig = 5;
        try {
          const r = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "allMids" }) });
          const px = Number((await r.json())?.[hlName(base)]);
          if (px > 0) sig = hlSig(px);
        } catch { /* finest grouping */ }
        if (dead) return;
        stop = hlBook(base, sig, book, st);
      })();
      return () => { dead = true; stop?.(); };
    },
  },
];

function hlBook(base: string, sig: number, book: Book, st: (s: State, n?: string) => void) {
  return socket("wss://api.hyperliquid.xyz/ws",
      JSON.stringify({ method: "subscribe", subscription: { type: "l2Book", coin: hlName(base), nSigFigs: sig } }), [JSON.stringify({ method: "ping" }), 30_000], (x) => {
        if (x.channel === "error") { st("absent"); return; }
        if (x.channel !== "l2Book" || !x.data?.levels) return;
        book.bids.clear(); book.asks.clear();
        const [bids, asks] = x.data.levels;
        for (const l of bids) book.set(book.bids, Number(l.px), Number(l.sz));
        for (const l of asks) book.set(book.asks, Number(l.px), Number(l.sz));
        book.t = Date.now();
        if (!book.ready) { book.ready = true; st("live"); }
      }, () => st("connecting"), () => { book.ready = false; st("down"); });
}
