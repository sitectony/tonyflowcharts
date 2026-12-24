/**
 * TonyFlowCharts web: what the local Python server does for live mode, done in the browser instead.
 *
 * One symbol at a time:
 *  - the trade stream (Binance aggTrade WebSocket) is kept complete trade by trade: trades are numbered, and any
 *    number that did not arrive (a dropped connection, a phone that slept) is fetched over REST before going on;
 *  - "run start" = the whole minute the page connected. Trades from it on are kept in memory ("mem");
 *  - time before it is shown from Binance's 1-minute candles first, then filled with single trades backwards
 *    (the last N hours, chosen in the live bar), so footprints and big trades appear there too;
 *  - trades are kept on this computer (store.ts): what is there already is shown at once and never downloaded again.
 *    Of several tabs with one symbol, one writes the stream and one at a time downloads; the others read along;
 *  - the order book (for the DOM ladder) follows Binance's depth stream with the official resync procedure.
 *
 * The chart code talks to this through the same messages and answers as with the server (see live.ts), so the
 * trade engine, the footprints and everything else are exactly the same as in the desktop app.
 */
import { slicesFromTrades, type Feed, type Minutes, type Trade } from "../engine";
import type { LivePlan, LiveStatus, Meta, SymbolInfo } from "../api";
import { Blocked, WS_MARKET, WS_PUBLIC, blockedText, clockOffset, exchangeInfo, get, pausedFor, units, weight, weightBudget, weightUsed, type SymbolSpec } from "./binance";
import { Trades, alone, listBlocks, onNews, prune, readBlock, sameBlock, storing, writeBlock, type Block } from "./store";

/** Symbols of the web version (tick sizes come from Binance). */
export const WEB_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "ZECUSDT", "HYPEUSDT", "LITUSDT", "1000PEPEUSDT", "QQQUSDT"];
const FALLBACK: Record<string, [number, number]> = {
  BTCUSDT: [0.1, 1], ETHUSDT: [0.01, 2], SOLUSDT: [0.01, 2], ZECUSDT: [0.01, 2], HYPEUSDT: [0.001, 3], LITUSDT: [0.0001, 4], "1000PEPEUSDT": [0.0000001, 7], QQQUSDT: [0.01, 2],
};
export const TIMEFRAMES = ["5s", "15s", "30s", "1m", "5m", "15m", "30m", "1h", "4h", "1d"];
export const VERSION = "web-1";

const DAY = 86_400_000, MIN = 60_000;
const BATCH_MS = 100;        // new trades go to the chart this often
const HOLD_MS = 250;         // the last millisecond waits this long for more fills of the same order
const STALE_MS = 5 * MIN;    // back after this long without data (a phone that slept): start over instead of catching up
const SAVE_MS = 15_000;      // the stream is written to this computer this often
const BLOCK = 10_000;        // trades per stored block
const SMALL_GAP = 10 * MIN;
const STRENGTHS = { low: 0.05, medium: 0.01, strong: 0.005 };
const FLOOR_PCT = 0.1;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function webMeta(): Promise<Meta> {
  let specs: Map<string, SymbolSpec> | null = null;
  try { specs = await exchangeInfo(); } catch { /* the built-in tick sizes until Binance answers */ }
  const symbols: Record<string, SymbolInfo> = {};
  for (const s of WEB_SYMBOLS) {
    const x = specs?.get(s);
    if (specs && (!x || x.status !== "TRADING")) continue;
    symbols[s] = x ? { tick: x.tick, precision: x.dp, source: "binance", point_value: 1 }
      : { tick: FALLBACK[s][0], precision: FALLBACK[s][1], source: "binance", point_value: 1 };
  }
  return { symbols, timeframes: TIMEFRAMES, version: VERSION };
}

interface Raw { a: number; p: string; q: string; T: number; m: boolean }

/** A socket-like object the chart's live code talks to (instead of the local server's WebSocket). */
export class WebSocketLike {
  readyState = 0;
  onmessage: ((m: { data: unknown }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  bookOn = false;
  constructor(private svc: Service, readonly after: number | null) {
    svc.ready.then(() => svc.attach(this), () => { this.readyState = 3; this.onclose?.(); });
  }
  deliver(msg: object) { if (this.readyState === 1) this.onmessage?.({ data: msg }); }
  send(text: string) {
    const m = JSON.parse(text);
    if (m.type === "book_on") { this.bookOn = true; this.svc.bookFor(this); }
    else if (m.type === "book_off") { this.bookOn = false; this.svc.bookFor(this); }
    else if (m.type === "book_resync") this.svc.book?.resend(this);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.svc.detach(this);
  }
}

// ------------------------------------------------------------------ one symbol
class Service {
  spec!: SymbolSpec;
  offset = 0;
  ready: Promise<void>;
  dead = false;
  error: string | null = null;
  notice = "";
  connected = false;
  disconnects = 0;

  runT0 = 0;                              // ms, a whole minute: trades from here on are in `mem`
  mem = new Trades();
  beforeId: number | null = null;         // id of the last trade before runT0 (if known)
  sentTo = 0;                             // mem[0..sentTo) went to the chart
  private heldSince = 0;
  private lastRecv = 0;                   // device time of the last stream message
  private delays: number[] = [];

  // filling older time with single trades (backwards from runT0)
  rangeFrom = 0;                          // ms: the live view starts here (a UTC midnight)
  fillHours: number | null = 1;
  private blocks: Block[] = [];           // older trades: stored on this computer, or in memory only
  private runsCache: Block[] | null = null;
  private atStart = false;                // Binance has nothing older
  private filling = false;
  private fillSpeed = 0;                  // market ms filled per device ms
  private lastAnnounce = 0;

  private ws: WebSocket | null = null;
  private queue: Raw[] = [];
  private draining = false;
  private started = false;               // the first trades of the run start minute are in
  private series = "";                   // name of this symbol's trades in the store
  private leader = false;                // this tab writes the stream
  private release: (() => void) | null = null;
  private savedTo = 0;                    // mem[0..savedTo) is stored
  private tail: Block | null = null;      // the last block written, while it still grows
  private saving: Promise<void> = Promise.resolve();
  private offNews: (() => void) | null = null;
  private socks = new Set<WebSocketLike>();
  private timers: number[] = [];
  book: DepthBook | null = null;

  constructor(readonly symbol: string) {
    this.ready = this.start();
    this.ready.catch((e) => { this.error = (e as Error).message; });
  }

  now() { return Date.now() + this.offset; }

  private async start() {
    const spec = (await exchangeInfo()).get(this.symbol);
    if (!spec) throw new Error(`${this.symbol} is not on Binance USDT-M futures`);
    this.spec = spec;
    this.offset = await clockOffset();
    this.openStream();
    // (the decimals are part of the name: prices are stored as whole units)
    this.series = `${this.symbol}|${spec.dp}|${spec.dq}`;
    this.offNews = onNews((n) => {
      if (n.type === "cleared") { location.reload(); return; }
      if (n.block.key![0] !== this.series) return;
      this.blocks = this.blocks.filter((b) => !(n.gone && sameBlock(b, n.gone)));
      this.add(n.block);
    });
    this.blocks = await listBlocks(this.series);
    this.runT0 = Math.floor(this.now() / MIN) * MIN;
    // the first trades of this minute (the stream may have started after them)
    const first = await get<any[]>("/fapi/v1/aggTrades", { symbol: this.symbol, startTime: this.runT0, endTime: this.runT0 + 59_999, limit: 1000 }, 20);
    if (first.length) {
      this.beforeId = first[0].a - 1;
      for (const r of first) this.take(r);
    }
    this.started = true;
    this.timers.push(window.setInterval(() => this.publish(), BATCH_MS));
    this.timers.push(window.setInterval(() => this.save(), SAVE_MS));
    window.addEventListener("pagehide", this.save);
    this.lead();
    this.timers.push(window.setInterval(() => this.broadcast({ type: "status", ...this.status() }), 1000));
    document.addEventListener("visibilitychange", this.onVisible);
    this.drain();
  }

  stop() {
    this.save().finally(() => { this.release?.(); this.release = null; });
    this.dead = true;
    this.offNews?.();
    window.removeEventListener("pagehide", this.save);
    for (const t of this.timers) clearInterval(t);
    document.removeEventListener("visibilitychange", this.onVisible);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.book?.stop();
    for (const s of this.socks) s.close();
  }

  // ---------------------------------------------------------------- the trade stream
  private openStream() {
    if (this.dead) return;
    const ws = this.ws = new WebSocket(`${WS_MARKET}/${this.symbol.toLowerCase()}@aggTrade`);
    ws.onopen = () => { this.connected = true; this.notice = ""; };
    ws.onmessage = (e) => {
      const x = JSON.parse(e.data);
      if (x.e !== "aggTrade") return;
      this.lastRecv = Date.now();
      this.delays.push(this.now() - x.T);
      if (this.delays.length > 60) this.delays.shift();
      this.queue.push(x);
      this.drain();
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.dead) return;
      this.connected = false;
      this.disconnects++;
      this.notice = "Connection to Binance lost; reconnecting";
      setTimeout(() => this.openStream(), Math.min(10_000, 1000 * this.disconnects));
    };
  }

  /** The phone or tab came back after a long sleep: start over (much faster than catching up trade by trade). */
  private onVisible = () => {
    if (this.dead) return;
    if (document.visibilityState !== "visible") { this.save(); return; }
    if (this.lastRecv && Date.now() - this.lastRecv > STALE_MS) this.reset();
    else if (this.ws && this.ws.readyState > 1) { this.ws.onclose = null; this.openStream(); }
  };

  private reset() {
    this.broadcast({ type: "reset" });
    this.stop();
  }

  private lastId() { return this.mem.len ? this.mem.id[this.mem.len - 1] : this.beforeId; }

  private take(r: { a: number; p: string; q: string; T: number; m: boolean }) {
    this.mem.push(r.a, r.T, units(r.p, this.spec.dp), units(r.q, this.spec.dq), r.m ? 1 : 0);
  }

  /** Stream trades into mem in id order; anything missing is fetched first. */
  private async drain() {
    if (this.draining || !this.started || this.dead) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        const x = this.queue[0], last = this.lastId();
        if (last !== null && x.a <= last) { this.queue.shift(); continue; }
        if (last === null && x.T < this.runT0) { this.queue.shift(); continue; } // (from before the run start)
        if (last === null || x.a === last + 1) { this.queue.shift(); this.take(x); continue; }
        // a gap: fetch the missing trades (at most 1000 per request)
        this.notice = "Catching up with trades missed while the connection was down";
        const rows = await get<any[]>("/fapi/v1/aggTrades", { symbol: this.symbol, fromId: last + 1, limit: Math.min(1000, x.a - last - 1) }, 20);
        if (this.dead) return;
        if (!rows.length) throw new Error("Binance did not send the missing trades");
        for (const r of rows) if (r.a === this.lastId()! + 1) this.take(r);
        if (this.lastId() === x.a - 1) this.notice = "";
      }
    } catch (e) {
      if (!this.dead) { this.error = (e as Error).message; this.broadcast({ type: "error", message: this.error }); }
    } finally {
      this.draining = false;
    }
  }

  // ---------------------------------------------------------------- to the chart
  attach(s: WebSocketLike) {
    if (this.dead) { s.readyState = 3; s.onclose?.(); return; }
    this.socks.add(s);
    s.readyState = 1;
    s.onopen?.();
    // everything after the trade the page's plan ended with
    let i = 0;
    if (s.after !== null && this.mem.len) {
      i = s.after - this.mem.id[0] + 1;
      if (i < 0 || i > this.sentTo) { s.deliver({ type: "reset" }); return; }
    }
    if (i < this.sentTo) s.deliver(this.tradesMsg(i, this.sentTo));
    s.deliver({ type: "status", ...this.status() });
  }

  detach(s: WebSocketLike) {
    this.socks.delete(s);
    this.bookFor(s);
  }

  private broadcast(m: object) { for (const s of this.socks) s.deliver(m); }

  private tradesMsg(i: number, k: number) {
    const M = this.mem;
    let m = "";
    for (let j = i; j < k; j++) m += M.m[j] ? "1" : "0";
    return {
      type: "trades", dp: this.spec.dp, dq: this.spec.dq, a0: M.id[i],
      T: Array.from(M.T.subarray(i, k)), p: Array.from(M.p.subarray(i, k)), q: Array.from(M.q.subarray(i, k)), m,
      now: M.T[k - 1] + 1,
    };
  }

  private publish() {
    const M = this.mem, n = M.len;
    if (this.sentTo >= n) return;
    let k = n;
    const last = M.T[n - 1];
    while (k > this.sentTo && M.T[k - 1] === last) k--;
    if (k === this.sentTo) {
      if (!this.heldSince) this.heldSince = Date.now();
      if (Date.now() - this.heldSince < HOLD_MS) return;
      k = n;
    }
    const i = this.sentTo;
    this.sentTo = k;
    this.heldSince = 0;
    this.broadcast(this.tradesMsg(i, k));
  }

  /** (whole second, trade id): a page loads everything before the second; trades after the id follow on its socket. */
  snapshot(): [number, number | null] {
    if (!this.sentTo) return [this.runT0, this.beforeId];
    const M = this.mem;
    let upto = Math.floor(M.T[this.sentTo - 1] / 1000) * 1000, k = this.sentTo;
    while (k > 0 && M.T[k - 1] >= upto) k--;
    upto = Math.max(upto, this.runT0);
    return [upto, k > 0 ? M.id[k - 1] : this.beforeId];
  }

  plan(back: number): LivePlan {
    const now = this.now(), today = Math.floor(now / DAY) * DAY, start = today - Math.max(0, back) * DAY;
    this.rangeFrom = start;
    const days = [];
    for (let d = start; d <= today; d += DAY) days.push({ day: isoDay(d), t: d, archived: false });
    const [upto, lastId] = this.snapshot();
    const covered = this.coveredAll();
    this.runFill();
    return {
      symbol: this.symbol, now, today, start: isoDay(start), base: start, days, dp: this.spec.dp, dq: this.spec.dq,
      upto, last_id: lastId, covered, status: this.status(), strengths: STRENGTHS, floor_pct: FLOOR_PCT,
    };
  }

  // ---------------------------------------------------------------- older trades: which are here
  private add(b: Block) { this.blocks.push(b); this.runsCache = null; }

  /** What is stored now, plus what is only in this tab's memory. */
  private async refresh() {
    const list = await listBlocks(this.series);
    this.blocks = this.blocks.filter((b) => b.data).concat(list);
    this.runsCache = null;
  }

  /** Stretches of trades without a missing number, oldest first. */
  private runs(): Block[] {
    if (this.runsCache) return this.runsCache;
    const out: Block[] = [];
    for (const b of this.blocks.slice().sort((x, y) => x.id0 - y.id0)) {
      const last = out[out.length - 1];
      if (last && b.id0 <= last.id1 + 1) { if (b.id1 > last.id1) { last.id1 = b.id1; last.T1 = b.T1; } }
      else out.push({ id0: b.id0, id1: b.id1, T0: b.T0, T1: b.T1 });
    }
    return this.runsCache = out;
  }

  /** Number of the first trade from the run start on (null: none seen yet). */
  private firstId() { return this.mem.len ? this.mem.id[0] : this.beforeId !== null ? this.beforeId + 1 : null; }
  /** The stretch that reaches the run start without a gap. */
  private top(): Block | null {
    const id = this.firstId();
    return id === null ? null : this.runs().find((r) => r.id0 < id && r.id1 >= id - 1) ?? null;
  }
  /** ms: every trade from here to the run start is here. */
  private get fillA() {
    if (this.atStart) return Math.min(this.fillTarget(), this.runT0);
    const r = this.top();
    return r ? Math.min(this.runT0, nextMinute(r.T0)) : this.runT0;
  }

  /** Whole minutes with every trade here (ms), oldest first. */
  private coveredAll(): [number, number][] {
    const [upto] = this.snapshot(), lo = this.rangeFrom || 0, a = this.fillA, top = this.top();
    const out: [number, number][] = [];
    for (const r of this.runs()) {
      if (r === top) continue;
      const x = Math.max(lo, nextMinute(r.T0)), y = Math.min(a, Math.floor(r.T1 / MIN) * MIN);
      if (y > x) out.push([x, y]);
    }
    const x = Math.max(lo, a);
    if (upto > x) out.push([x, upto]);
    return out;
  }

  /** Trades with times in [t0, t1) ms, as the engine's feed. */
  async feed(dp: number, dq: number, t0: number, t1: number): Promise<Feed> {
    const fp = 10 ** (dp - this.spec.dp), fq = 10 ** (dq - this.spec.dq);
    for (let tries = 0; ; tries++) {
      const out: Trade[] = [];
      let last: number | null = null, whole = this.coveredAll().some(([a, b]) => t0 >= a && t1 <= b) || t0 >= this.runT0;
      const take = (b: Trades) => {
        for (let i = b.lower(t0); i < b.len && b.T[i] < t1; i++) {
          if (last !== null) { if (b.id[i] <= last) continue; if (b.id[i] !== last + 1) whole = false; }
          last = b.id[i];
          out.push({ ms: b.T[i], p: b.p[i] * fp, q: b.q[i] * fq, sell: b.m[i] === 1 });
        }
      };
      if (t0 < this.runT0) {
        for (const b of this.blocks.filter((x) => x.T1 >= t0 && x.T0 < t1).sort((x, y) => x.id0 - y.id0 || y.id1 - x.id1)) {
          if (last !== null && b.id1 <= last) continue; // (nothing new in it)
          const data = await readBlock(b);
          if (data) take(data); else whole = false;
        }
      }
      if (t1 > this.runT0) take(this.mem);
      if (whole) return slicesFromTrades(out, 0, 10 ** dp);
      // another tab replaced or deleted a block in between: look again
      if (tries >= 2) throw new Error("stored trades are incomplete");
      await this.refresh();
    }
  }

  // ---------------------------------------------------------------- writing the stream to this computer
  /** One tab per symbol writes; when it closes, the next one takes over. */
  private lead() {
    if (!storing()) return;
    if (!navigator.locks) { this.leader = true; return; }
    navigator.locks.request(`tfc-write-${this.series}`, () => new Promise<void>((done) => {
      if (this.dead) { done(); return; }
      this.leader = true;
      this.release = done;
      setTimeout(() => prune(this.rangeFrom || Infinity), 60_000);
      this.save();
    })).catch(() => { /* not allowed here: nothing is written */ });
  }

  private save = (): Promise<void> => this.saving = this.saving.then(async () => {
    if (!this.leader || !storing()) return;
    const M = this.mem;
    if (!this.tail) { // the tab before this one may have written some of these already
      for (let r; this.savedTo < M.len && (r = this.runs().find((x) => x.id0 <= M.id[this.savedTo] && x.id1 >= M.id[this.savedTo]));) {
        this.savedTo = Math.min(M.len, this.savedTo + r.id1 - M.id[this.savedTo] + 1);
      }
    }
    while (this.savedTo < M.len) {
      const grow = this.tail && this.tail.id1 - this.tail.id0 + 1 < BLOCK ? this.tail : null;
      const i0 = grow ? grow.id0 - M.id[0] : this.savedTo, i1 = Math.min(M.len, i0 + BLOCK);
      const b = await writeBlock(this.series, M, i0, i1, grow?.key);
      if (!b) return;
      this.tail = b;
      this.savedTo = i1;
    }
  }).catch(() => { /* the next save tries again */ });

  async minutes(dp: number, dq: number, t0: number, t1: number): Promise<Minutes & { dp: number; dq: number }> {
    const out: Minutes & { dp: number; dq: number } = { dp, dq, t: [], o: [], h: [], l: [], c: [], v: [], bv: [], qv: [], n: [] };
    for (let t = t0; t < t1;) {
      const rows = await get<any[]>("/fapi/v1/klines", { symbol: this.symbol, interval: "1m", startTime: t, endTime: t1 - 1, limit: 1500 }, 10);
      if (!rows.length) break;
      for (const r of rows) {
        if (r[0] < t0 || r[0] >= t1) continue;
        out.t.push(r[0] / 1000); out.o.push(units(r[1], dp)); out.h.push(units(r[2], dp)); out.l.push(units(r[3], dp));
        out.c.push(units(r[4], dp)); out.v.push(units(r[5], dq)); out.bv.push(units(r[9], dq)); out.qv.push(Number(r[7])); out.n.push(r[8]);
      }
      t = rows[rows.length - 1][0] + MIN;
    }
    return out;
  }

  // ---------------------------------------------------------------- filling older time
  setFill(hours: number | null) {
    this.fillHours = hours;
    this.runFill();
  }

  private fillTarget() {
    const lo = this.rangeFrom || this.runT0;
    if (this.fillHours === null) return lo;
    if (this.fillHours > 0) return Math.max(lo, this.runT0 - this.fillHours * 3_600_000);
    // only what is stored: still close a small gap to it (a tab that was closed for a moment, a duplicated tab)
    const id = this.firstId(), near = this.runs().filter((r) => id === null || r.id0 < id).pop();
    return near && near.T1 > this.runT0 - SMALL_GAP ? Math.max(lo, Math.min(this.runT0, Math.floor(near.T1 / MIN) * MIN)) : this.runT0;
  }

  /** ms still missing between the fill target and the run start. */
  private missing(from: number, to: number) {
    let left = Math.max(0, to - from);
    for (const [a, b] of this.coveredAll()) left -= Math.max(0, Math.min(b, to) - Math.max(a, from));
    return Math.max(0, left);
  }

  private async runFill() {
    if (this.filling || this.dead) return;
    this.filling = true;
    try {
      await this.ready;
      while (!this.dead && this.fillA > this.fillTarget()) {
        if (this.firstId() === null) { await sleep(2000); continue; } // (no trade seen yet: there is nothing to start from)
        if (!storing()) { await this.fetchOlder(1); continue; }
        // one tab downloads at a time; the others then find it stored
        await alone(`fill-${this.series}`, 60_000, async () => { await this.refresh(); await this.fetchOlder(10); });
      }
    } catch (e) {
      if (!this.dead && !(e instanceof Blocked)) this.notice = `Filling older trades paused (${(e as Error).message}); trying again`;
      if (!this.dead) setTimeout(() => { this.filling = false; this.runFill(); }, 5000);
      return;
    } finally {
      if (this.filling) this.filling = false;
    }
    this.announce();
  }

  /** Up to `n` requests of older trades, going back from what is here; then they are stored as one block. */
  private async fetchOlder(n: number) {
    const got: Block[] = [];
    try {
      for (let k = 0; k < n && !this.dead && this.fillA > this.fillTarget(); k++) {
        const top = this.top(), low = top ? top.id0 : this.firstId()!;
        const below = this.runs().filter((r) => r.id1 < low - 1).pop();
        if (got.length && low !== got[got.length - 1].id0) break; // (reached stored trades: a new block from here)
        const from = Math.max(0, low - 1000, below ? below.id1 + 1 : 0);
        const w0 = Date.now(), m0 = this.missing(this.fillTarget(), this.runT0);
        const rows = await get<any[]>("/fapi/v1/aggTrades", { symbol: this.symbol, fromId: from, limit: low - from }, 20, true);
        if (this.dead) return;
        const b = new Trades(1000);
        for (const r of rows) if (r.a < low) b.push(r.a, r.T, units(r.p, this.spec.dp), units(r.q, this.spec.dq), r.m ? 1 : 0);
        if (!b.len) { this.atStart = true; break; } // (the very first trade of the symbol)
        if (b.id[b.len - 1] !== low - 1 || b.id[b.len - 1] - b.id[0] !== b.len - 1) throw new Error("Binance left out trades");
        const block: Block = { id0: b.id[0], id1: low - 1, T0: b.T[0], T1: b.T[b.len - 1], data: b };
        got.push(block);
        this.add(block);
        const dt = Date.now() - w0, won = m0 - this.missing(this.fillTarget(), this.runT0);
        if (dt > 0 && won > 0 && won < 6 * 3_600_000) this.fillSpeed = this.fillSpeed ? this.fillSpeed * 0.8 + 0.2 * (won / dt) : won / dt;
        if (Date.now() - this.lastAnnounce > 2500 || this.fillA <= this.fillTarget()) this.announce();
      }
    } finally {
      if (got.length && storing()) {
        const all = new Trades(got.length * 1000);
        for (const x of got.slice().reverse()) for (let i = 0; i < x.data!.len; i++) { const d = x.data!; all.push(d.id[i], d.T[i], d.p[i], d.q[i], d.m[i]); }
        const b = await writeBlock(this.series, all, 0, all.len);
        if (b) { this.blocks = this.blocks.filter((x) => !got.includes(x)); this.add(b); }
      }
    }
  }

  private announced = Infinity;
  private announce() {
    this.lastAnnounce = Date.now();
    if (this.fillA >= this.announced || this.fillA >= this.runT0) return;
    this.announced = this.fillA;
    this.broadcast({ type: "covered", day: isoDay(this.fillA), t0: this.fillA, t1: this.runT0 });
  }

  status(): LiveStatus {
    const [upto] = this.snapshot();
    const from = this.fillTarget(), to = this.runT0, total = Math.max(0, to - from), left = this.missing(from, to);
    const speed = this.fillSpeed * 1; // market ms per device ms = "x real time"
    const lastHour = this.missing(Math.max(from, to - 3_600_000), to);
    const sorted = this.delays.slice().sort((x, y) => x - y);
    return {
      connected: this.connected, error: this.error ?? blockedText(), notice: this.notice, offset: this.offset,
      delay: sorted.length ? sorted[sorted.length >> 1] : null, upto, disconnects: this.disconnects,
      fill: {
        hours: this.fillHours, from, to, total, left, task: left > 0 && this.fillA > from ? [from, this.fillA] : null, rate: 0,
        done: total - left, pos: left > 0 ? this.fillA : null, piece: null, speed,
        eta: speed > 0 && left ? left / speed / 1000 : null,
        last_hour: { missing: lastHour, eta: speed > 0 && lastHour ? lastHour / speed / 1000 : null },
      },
      weight: { used: weightUsed(), budget: weightBudget(), limit: weight.limit, paused: pausedFor(), pauses: weight.pauses },
      covered: this.coveredAll(),
    } as LiveStatus;
  }

  // ---------------------------------------------------------------- order book
  bookFor(_s: WebSocketLike) {
    const want = [...this.socks].some((x) => x.bookOn);
    if (want && !this.book) { this.book = new DepthBook(this); this.book.start(); }
    if (want && this.book) for (const s of this.socks) if (s.bookOn) this.book.resend(s);
    if (!want && this.book) { this.book.stop(); this.book = null; }
  }
  bookSend(m: object) { for (const s of this.socks) if (s.bookOn) s.deliver(m); }
}

/** Binance's order book procedure: diff stream, REST snapshot, first event covering it, then pu must equal u. */
class DepthBook {
  bids = new Map<number, number>();
  asks = new Map<number, number>();
  u = 0; E = 0; seq = 0; ready = false;
  private ws: WebSocket | null = null;
  private events: any[] = [];
  private syncing = false;
  private stopped = false;
  constructor(private svc: Service) {}

  start() {
    if (this.stopped) return;
    const ws = this.ws = new WebSocket(`${WS_PUBLIC}/${this.svc.symbol.toLowerCase()}@depth@100ms`);
    ws.onmessage = (e) => {
      const x = JSON.parse(e.data);
      if (x.e !== "depthUpdate") return;
      if (!this.ready) { this.events.push(x); this.sync(); return; }
      if (x.pu !== this.u) { this.ready = false; this.events = [x]; this.sync(); return; }
      this.apply(x);
    };
    ws.onclose = () => { if (this.ws === ws && !this.stopped) { this.ready = false; setTimeout(() => this.start(), 2000); } };
  }

  stop() { this.stopped = true; const ws = this.ws; this.ws = null; ws?.close(); }

  private async sync() {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const { dp, dq } = this.svc.spec;
      const snap = await get<any>("/fapi/v1/depth", { symbol: this.svc.symbol, limit: 1000 }, 20);
      if (this.stopped) return;
      this.bids = new Map(snap.bids.map(([p, q]: string[]) => [units(p, dp), units(q, dq)]));
      this.asks = new Map(snap.asks.map(([p, q]: string[]) => [units(p, dp), units(q, dq)]));
      const L = snap.lastUpdateId;
      this.u = L; this.E = snap.E ?? 0;
      // wait for the first event that covers the snapshot
      for (let i = 0; i < 100 && !this.events.some((x) => x.u >= L); i++) await sleep(100);
      const evs = this.events.filter((x) => x.u >= L);
      this.events = [];
      if (!evs.length || evs[0].U > L) throw new Error("the stream is ahead of the snapshot");
      this.applyRaw(evs[0]);
      for (const x of evs.slice(1)) { if (x.pu !== this.u) throw new Error("an update was missed"); this.applyRaw(x); }
      this.ready = true;
      this.seq++;
      this.svc.bookSend(this.snapshot());
    } catch {
      // (the next event starts a new try)
      this.ready = false;
      this.events = [];
      await sleep(1000);
    } finally {
      this.syncing = false;
    }
  }

  private applyRaw(x: any) {
    const { dp, dq } = this.svc.spec;
    const out: { b: [number, number][]; a: [number, number][] } = { b: [], a: [] };
    for (const [side, key] of [[this.bids, "b"], [this.asks, "a"]] as const) {
      for (const [p, q] of x[key] as string[][]) {
        const pu = units(p, dp), qu = units(q, dq);
        if (qu) side.set(pu, qu); else side.delete(pu);
        out[key].push([pu, qu]);
      }
    }
    this.u = x.u; this.E = x.E;
    return out;
  }

  private apply(x: any) {
    const ch = this.applyRaw(x);
    this.seq++;
    this.svc.bookSend({ type: "book", kind: "diff", seq: this.seq, prev: this.seq - 1, u: this.u, E: this.E, dp: this.svc.spec.dp, dq: this.svc.spec.dq, ...ch });
    if (this.seq % 600 === 0) this.prune();
  }

  private prune() {
    let bb = -Infinity, ba = Infinity;
    for (const p of this.bids.keys()) if (p > bb) bb = p;
    for (const p of this.asks.keys()) if (p < ba) ba = p;
    const mid = (bb + ba) / 2;
    if (!Number.isFinite(mid)) return;
    for (const p of this.bids.keys()) if (p < mid * 0.95) this.bids.delete(p);
    for (const p of this.asks.keys()) if (p > mid * 1.05) this.asks.delete(p);
  }

  snapshot() {
    return {
      type: "book", kind: "snap", seq: this.seq, u: this.u, E: this.E, dp: this.svc.spec.dp, dq: this.svc.spec.dq,
      b: [...this.bids].sort((x, y) => y[0] - x[0]), a: [...this.asks].sort((x, y) => x[0] - y[0]),
    };
  }

  resend(s: WebSocketLike) { if (this.ready) s.deliver(this.snapshot()); }
}

const nextMinute = (ms: number) => Math.floor(ms / MIN) * MIN + MIN;
/** Days before today the web version shows at most (more would not fit into a tab's memory on busy symbols). */
export const WEB_DAYS_BACK = 4;

// ------------------------------------------------------------------ the one service
let current: Service | null = null;

async function service(symbol: string): Promise<Service> {
  if (!current || current.symbol !== symbol || current.dead || current.error) {
    current?.stop();
    current = new Service(symbol);
  }
  const s = current;
  await s.ready;
  return s;
}

export const webLivePlan = async (symbol: string, back: number) => (await service(symbol)).plan(Math.min(back, WEB_DAYS_BACK));
export const webLiveFeed = async (symbol: string, dp: number, dq: number, from: number, to: number) =>
  (await service(symbol)).feed(dp, dq, from * 1000, to * 1000);
export const webLiveMinutes = async (symbol: string, dp: number, dq: number, from: number, to: number) =>
  (await service(symbol)).minutes(dp, dq, from * 1000, to * 1000);
export async function webSetLiveFill(symbol: string, hours: number | null): Promise<LiveStatus> {
  const s = await service(symbol);
  s.setFill(hours);
  return s.status();
}
export async function webLiveUpto(symbol: string) {
  const s = await service(symbol);
  return { upto: s.snapshot()[0], connected: s.connected };
}
/** The live socket of the chart (see live.ts). */
export function webSocket(symbol: string, after: number | null): WebSocketLike {
  const s = current && current.symbol === symbol && !current.dead ? current : new Service(symbol);
  if (s !== current) { current?.stop(); current = s; }
  return new WebSocketLike(s, after);
}
