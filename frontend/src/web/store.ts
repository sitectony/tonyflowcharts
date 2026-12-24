/**
 * TonyFlowCharts web: trades and open interest kept on this computer (the browser's own database, IndexedDB), so a
 * reopened or duplicated tab takes them from there instead of downloading them from Binance again.
 *
 * Trades are stored in blocks. A block holds trades with consecutive numbers (Binance numbers every trade), so blocks
 * that follow each other by number have nothing missing between them. Everything a tab writes is announced to the
 * other tabs of the site, which can use it at once.
 */

/** Growable columns of trades in id order. */
export class Trades {
  id: Float64Array; T: Float64Array; p: Float64Array; q: Float64Array; m: Uint8Array;
  len = 0;
  constructor(room = 4096) {
    this.id = new Float64Array(room); this.T = new Float64Array(room); this.p = new Float64Array(room); this.q = new Float64Array(room); this.m = new Uint8Array(room);
  }
  push(id: number, T: number, p: number, q: number, m: number) {
    if (this.len === this.id.length) {
      const n = Math.max(16, this.len * 2);
      const grow = <A extends Float64Array | Uint8Array>(a: A, make: (n: number) => A) => { const b = make(n); b.set(a); return b; };
      this.id = grow(this.id, (k) => new Float64Array(k)); this.T = grow(this.T, (k) => new Float64Array(k));
      this.p = grow(this.p, (k) => new Float64Array(k)); this.q = grow(this.q, (k) => new Float64Array(k));
      this.m = grow(this.m, (k) => new Uint8Array(k));
    }
    const i = this.len++;
    this.id[i] = id; this.T[i] = T; this.p[i] = p; this.q[i] = q; this.m[i] = m;
  }
  /** First index with time >= t (times are in order, as ids are). */
  lower(t: number) {
    let lo = 0, hi = this.len;
    while (lo < hi) { const k = (lo + hi) >> 1; if (this.T[k] < t) lo = k + 1; else hi = k; }
    return lo;
  }
}

/** A block: trades id0..id1 (all of them), from time T0 to T1 (ms). `key` = stored, `data` = only in this tab's memory. */
export interface Block { id0: number; id1: number; T0: number; T1: number; key?: Key; data?: Trades }
type Key = [string, number, number, number, number]; // series, first id, last id, first time, last time
interface Row { T: Uint32Array; p: Int32Array | Float64Array; q: Int32Array | Float64Array; m: Uint8Array }

const NAME = "tonyflowcharts-trades", DAY = 86_400_000;
const BYTES = 13;                         // per trade: time 4, price 4, size 4, side 1
export const KEEP_OPTIONS = [0, 1, 3, 5]; // finished days kept (and today)
const OI_DAYS = 30;

let opening: Promise<IDBDatabase | null> | null = null;
let failed = false;                       // this browser has no room or does not allow it: work as without it

function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise((res) => {
    try {
      const r = indexedDB.open(NAME, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore("blocks"); r.result.createObjectStore("oi"); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => { failed = true; res(null); };
    } catch { failed = true; res(null); }
  });
  return opening;
}
const ask = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export function keepDays(): number {
  try { const v = localStorage.getItem("tfc-keep-days"); return v === null ? 3 : Number(v) || 0; } catch { return 3; }
}
export function setKeepDays(n: number) { try { localStorage.setItem("tfc-keep-days", String(n)); } catch { /* no storage */ } }
export const storing = () => !failed && keepDays() > 0;

// ------------------------------------------------------------------ between tabs
type News = { type: "block"; block: Block; gone?: Key } | { type: "cleared" };
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("tonyflowcharts-trades");
const listeners = new Set<(n: News) => void>();
if (channel) channel.onmessage = (e) => { for (const f of listeners) f(e.data); };
export function onNews(f: (n: News) => void): () => void { listeners.add(f); return () => { listeners.delete(f); }; }

/** Runs `job` while no other tab runs one of the same name; after `patience` ms it stops waiting and runs anyway. */
export async function alone<T>(name: string, patience: number, job: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return job();
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), patience);
  let begun = false;
  try {
    return await navigator.locks.request(`tfc-${name}`, { signal: stop.signal }, () => { begun = true; clearTimeout(timer); return job(); }) as T;
  } catch (e) {
    if (begun) throw e;
    return job();
  } finally { clearTimeout(timer); }
}

// ------------------------------------------------------------------ trades
const toBlock = (key: Key): Block => ({ id0: key[1], id1: key[2], T0: key[3], T1: key[4], key });
const same = (a: Key, b: Key) => a.every((x, i) => x === b[i]);
export const sameBlock = (b: Block, key: Key) => !!b.key && same(b.key, key);

/** Every stored block of a series (what it covers, not the trades themselves). */
export async function listBlocks(series: string): Promise<Block[]> {
  const db = storing() ? await open() : null;
  if (!db) return [];
  try {
    const keys = await ask(db.transaction("blocks").objectStore("blocks").getAllKeys(IDBKeyRange.bound([series], [series, []])));
    return (keys as Key[]).map(toBlock);
  } catch { return []; }
}

const recent = new Map<string, Trades>(); // the last blocks read: neighbouring hours share them
/** The trades of a block; null if it is not stored any more. */
export async function readBlock(b: Block): Promise<Trades | null> {
  if (b.data) return b.data;
  if (!b.key) return null;
  const name = b.key.join("|"), hit = recent.get(name);
  if (hit) return hit;
  const db = await open();
  if (!db) return null;
  let r: Row | undefined;
  try { r = await ask(db.transaction("blocks").objectStore("blocks").get(b.key)); } catch { return null; }
  if (!r || r.T.length !== b.id1 - b.id0 + 1) return null;
  const t = new Trades(0), n = t.len = r.T.length;
  t.id = new Float64Array(n); t.T = new Float64Array(n);
  for (let i = 0; i < n; i++) { t.id[i] = b.id0 + i; t.T[i] = b.T0 + r.T[i]; }
  t.p = Float64Array.from(r.p); t.q = Float64Array.from(r.q); t.m = r.m;
  recent.set(name, t);
  if (recent.size > 24) recent.delete(recent.keys().next().value!);
  return t;
}

const pack = (a: Float64Array): Int32Array | Float64Array => {
  for (let i = 0; i < a.length; i++) if (a[i] > 2_147_483_647) return a.slice();
  return Int32Array.from(a);
};

/** Store trades i0..i1-1 as one block; `gone` = the shorter block it replaces. null = could not (they stay in memory). */
export async function writeBlock(series: string, t: Trades, i0: number, i1: number, gone?: Key): Promise<Block | null> {
  if (!storing() || i1 <= i0) return null;
  const db = await open();
  if (!db || t.id[i1 - 1] - t.id[i0] !== i1 - 1 - i0) return null; // (never store a block with a hole)
  const T0 = t.T[i0], T = new Uint32Array(i1 - i0);
  for (let i = i0; i < i1; i++) T[i - i0] = t.T[i] - T0;
  const row: Row = { T, p: pack(t.p.subarray(i0, i1)), q: pack(t.q.subarray(i0, i1)), m: t.m.slice(i0, i1) };
  const key: Key = [series, t.id[i0], t.id[i1 - 1], T0, t.T[i1 - 1]];
  try {
    await new Promise<void>((res, rej) => {
      const tx = db.transaction("blocks", "readwrite"), s = tx.objectStore("blocks");
      s.put(row, key);
      if (gone && !same(gone, key)) s.delete(gone);
      tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error);
    });
  } catch (e) {
    if ((e as DOMException | null)?.name === "QuotaExceededError") failed = true;
    return null;
  }
  const block = toBlock(key);
  channel?.postMessage({ type: "block", block, gone } satisfies News);
  return block;
}

/** Forget trades older than the days kept (never those from `shown` ms on: a chart has them open), and old open interest. */
export async function prune(shown: number): Promise<void> {
  const db = storing() ? await open() : null;
  if (!db) return;
  const before = Math.min(shown, (Math.floor(Date.now() / DAY) - keepDays()) * DAY);
  try {
    const tx = db.transaction(["blocks", "oi"], "readwrite"), s = tx.objectStore("blocks"), oi = tx.objectStore("oi");
    for (const k of await ask(s.getAllKeys()) as Key[]) if (k[4] < before) s.delete(k);
    const old = (Date.now() - OI_DAYS * DAY) / 60_000;
    for (const k of await ask(oi.getAllKeys()) as [string, number][]) if (k[1] < old) oi.delete(k);
  } catch { /* next time */ }
}

/** What is stored: symbol -> [first time, last time, bytes]. */
export async function stored(): Promise<Map<string, [number, number, number]>> {
  const out = new Map<string, [number, number, number]>();
  const db = await open();
  if (!db) return out;
  try {
    for (const k of await ask(db.transaction("blocks").objectStore("blocks").getAllKeys()) as Key[]) {
      const sym = k[0].split("|")[0], x = out.get(sym) ?? [Infinity, 0, 0];
      out.set(sym, [Math.min(x[0], k[3]), Math.max(x[1], k[4]), x[2] + (k[2] - k[1] + 1) * BYTES]);
    }
  } catch { /* nothing to tell */ }
  return out;
}
export const storageFailed = () => failed;

/** Delete all stored trades (open interest stays: Binance does not give it again so finely). Every tab starts over. */
export async function clearTrades(): Promise<void> {
  const db = await open();
  if (db) {
    await new Promise<void>((res) => {
      const tx = db.transaction("blocks", "readwrite");
      tx.objectStore("blocks").clear();
      tx.oncomplete = tx.onerror = tx.onabort = () => res();
    });
  }
  channel?.postMessage({ type: "cleared" } satisfies News);
}

// ------------------------------------------------------------------ open interest: [ms, contracts], by the minute
export type OiRow = [number, number];
export async function readOi(symbol: string): Promise<OiRow[]> {
  const db = await open();
  if (!db) return [];
  try {
    const got = await ask(db.transaction("oi").objectStore("oi").getAll(IDBKeyRange.bound([symbol], [symbol, []]))) as OiRow[][];
    return got.flat();
  } catch { return []; }
}
/** Add samples to what is stored (several tabs may write the same minute: they are put together). */
export async function writeOi(symbol: string, rows: OiRow[]): Promise<boolean> {
  const db = await open();
  if (!db) return false;
  const by = new Map<number, OiRow[]>();
  for (const r of rows) { const k = Math.floor(r[0] / 60_000); by.get(k)?.push(r) ?? by.set(k, [r]); }
  return new Promise((res) => {
    try {
      const tx = db.transaction("oi", "readwrite"), s = tx.objectStore("oi");
      for (const [k, add] of by) {
        const g = s.get([symbol, k]);
        g.onsuccess = () => {
          const m = new Map<number, number>([...(g.result as OiRow[] ?? []), ...add]);
          s.put([...m].sort((a, b) => a[0] - b[0]), [symbol, k]);
        };
      }
      tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false);
    } catch { res(false); }
  });
}
