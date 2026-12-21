// "Limit orders with a memory": big resting orders of several exchanges, and what became of each one.
//
// The books are cut into rows (about 0.02% of the price) and looked at twice a second. A row is a wall when it holds
// far more than the rows around it (4x their median) and at least the chosen size in dollars, for 3 seconds.
// Each wall then ends one of four ways:
//   held   - market orders hit it and it stayed (or was refilled); more traded than it ever showed = iceberg
//   eaten  - the volume traded into it took it away; the price went through
//   pulled - it disappeared without trades while the price was near (within 0.15%): a fake wall
//   moved  - it disappeared and a wall of about the same size appeared close by on the same side
// (A wall cancelled far from the price is only "removed": nothing to learn from it.)
// Absorption: a wall took a big hit (25% of its size, at least $250K) and the price did not go through; the open
// interest of that exchange tells whether new positions were opened against it (OI up) or positions closed (OI down).
// Reputation: how the walls of each exchange ended when the price came to them (held / eaten / pulled).

import type {
  IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time,
} from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { BOOKS, Book, type BookSource } from "./books";
import type { State, Trade } from "./feeds";
import { dayOf, getDays, putDay } from "./db";
import { t } from "../i18n";
import { font, ui } from "./ui";

const SCAN_MS = 500;
const RANGE = 0.015;      // look at the book within 1.5% of the price
const REL = 4;            // a wall holds 4x the median row around it
const APPEAR_MS = 3000;   // and stays that big 3 s
const END_FRACTION = 0.4; // ends when under 40% of its peak
const NEAR = 0.0015;      // "pulled" only when the price was within 0.15%
const APPROACH = 0.001;   // the price "came to" a wall within 0.1%
const LEFT = 0.003;       // and "left" it 0.3% away: the wall held
const ABSORB_FRACTION = 0.25, ABSORB_MIN_USD = 250_000;
const MAX_PER_SIDE = 5;

export const SIZE_FILTERS: [number, string][] = [[0, "auto (4x the book around)"], [250_000, "from $250K"], [500_000, "from $500K"], [1_000_000, "from $1M"], [5_000_000, "from $5M"]];
export type End = "held" | "eaten" | "pulled" | "moved" | "removed";

export interface Wall {
  id: number; src: string; spot: boolean; bid: boolean; price: number;
  t0: number; t1: number | null;          // appeared / ended (null: still there)
  size: number; peak: number;             // now / largest, in the window's units (coins)
  absorbed: number;                       // market volume traded into it while it stood
  approached: boolean; left: boolean;     // the price came to it / then went away while it stood
  end: End | null;
  heldAt: number | null;                  // time it first held a hit
}
export interface Absorb {
  t: number; src: string; spot: boolean; bid: boolean; price: number; q: number; usd: number; oi: number | null; wall: number;
  // did the price react? ok: it moved 0.15% away from the level (the absorption worked); fail: it went through;
  // stall: neither within 15 minutes (no reaction: not a reason to enter)
  status?: "wait" | "ok" | "fail" | "stall"; tDone?: number;
}
const CONFIRM = 0.0015, BREAK = 0.0005, STALL_MS = 15 * 60_000;
interface Rep { held: number; eaten: number; pulled: number }

const CODE: Record<string, string> = { bnf: "BN", bns: "BN", byf: "BY", okf: "OKX", hl: "HL" };
const tag = (src: string, spot: boolean) => `${CODE[src] ?? src} ${spot ? "S" : "F"}`;
const BUY = "102,228,102", SELL = "185,150,217";
const fmtUsd = (v: number) => "$" + (v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : (v / 1e3).toFixed(0) + "K");
const fmtQ = (v: number) => v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e4 ? (v / 1e3).toFixed(1) + "K" : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } },
};

/** A round row height near 0.02% of the price: 10 for BTC at 46K, 0.5 for ETH at 3K. */
function rowStep(price: number): number {
  const raw = price * 0.0002;
  const e = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= raw) return m * e;
  return 10 * e;
}

interface Venue {
  src: BookSource; book: Book; state: State | "off"; note?: string; stop?: () => void; deepTimer?: number;
  cand: Map<string, number>;              // row key -> since when it looks like a wall
  hits: Map<string, { t: number; q: number }[]>; // recent market volume per row (15 s)
}

export class Walls {
  on: string[];
  minUsd: number;
  showEnded: boolean;
  /** which ended walls stay on the chart: "held" (the ones that took hits), "held+eaten", "all", or "none" */
  endedMode: "held" | "held+eaten" | "all" | "none";
  /** walls that ended before this moment are hidden, except the ones that held (the Clear button) */
  clearedAt: number;
  live = new Map<string, Wall>();          // key: src|b/a|row
  ended: Wall[] = [];
  absorbs: Absorb[] = [];
  rep: Record<string, Rep> = {};
  venues = new Map<string, Venue>();
  step = 0;
  private symbol = "";
  private base = "";
  private seq = 1;
  private timer = 0;
  private lastAbsorb = new Map<number, number>();
  private dirtyDays = new Set<number>();
  private recentEnds: Wall[] = [];
  onChange: () => void = () => {};
  onAbsorb: (a: Absorb) => void = () => {};
  onAbsorbDone: (a: Absorb) => void = () => {};
  onPulled: (w: Wall, mid: number) => void = () => {};
  /** % change of that exchange's open interest over the last 3 minutes (from the OI panes), or null */
  oiChange: (src: string) => number | null = () => null;

  constructor() {
    this.on = ls.get("tfc-walls-on", ["bnf", "bns", "byf", "okf", "hl"]);
    this.minUsd = ls.get("tfc-walls-min", 0);
    this.showEnded = ls.get("tfc-walls-ended", true);
    this.endedMode = ls.get("tfc-walls-ended-mode", "held");
    this.clearedAt = ls.get("tfc-walls-cleared", 0);
  }

  async setSymbol(symbol: string, base: string, days: number) {
    await this.save();
    for (const v of this.venues.values()) v.stop?.();
    window.clearInterval(this.timer);
    this.venues.clear(); this.live.clear(); this.ended = []; this.absorbs = []; this.recentEnds = [];
    this.symbol = symbol; this.base = base; this.step = 0;
    this.rep = ls.get(`tfc-walls-rep-${symbol}`, {});
    for (const src of BOOKS) {
      const v: Venue = { src, book: new Book(), state: "off", cand: new Map(), hits: new Map() };
      this.venues.set(src.id, v);
      this.start(v);
    }
    this.timer = window.setInterval(() => this.scan(), SCAN_MS);
    const from = dayOf(Date.now()) - days + 1;
    const [w, a] = await Promise.all([getDays<Wall>(symbol, "walls", from), getDays<Absorb>(symbol, "absorb", from)]);
    if (symbol !== this.symbol) return;
    this.ended = w.flat().concat(this.ended).sort((x, y) => x.t0 - y.t0);
    this.absorbs = a.flat().concat(this.absorbs).sort((x, y) => x.t - y.t);
    this.seq = Math.max(this.seq, ...this.ended.map((x) => x.id + 1), 1);
    this.onChange();
  }

  private start(v: Venue) {
    v.stop?.(); v.stop = undefined; v.book.clear();
    if (!this.on.includes(v.src.id)) { v.state = "off"; return; }
    if (!v.src.market(this.base)) { v.state = "absent"; v.note = "not listed"; return; }
    v.state = "connecting";
    v.stop = v.src.open(this.base, v.book, (s, n) => { v.state = s; v.note = n; this.onChange(); });
    if (v.src.deep) {
      const base = this.base, deep = v.src.deep;
      const pull = () => deep(base).then((d) => {
        if (!d || base !== this.base) return;
        v.book.deepBids = new Map(d.bids); v.book.deepAsks = new Map(d.asks);
      }).catch(() => { /* the live part still works */ });
      pull();
      v.deepTimer = window.setInterval(pull, 30_000);
      const stop = v.stop;
      v.stop = () => { window.clearInterval(v.deepTimer); stop(); };
    }
  }

  setOn(ids: string[]) {
    this.on = ids; ls.set("tfc-walls-on", ids);
    for (const v of this.venues.values()) {
      const want = ids.includes(v.src.id);
      if (want && v.state === "off") this.start(v);
      if (!want && v.state !== "off") {
        v.stop?.(); v.stop = undefined; v.book.clear(); v.state = "off";
        for (const [k, w] of this.live) if (w.src === v.src.id) this.live.delete(k);
      }
    }
    this.onChange();
  }
  setMin(usd: number) { this.minUsd = usd; ls.set("tfc-walls-min", usd); this.onChange(); }
  setShowEnded(on: boolean) { this.showEnded = on; ls.set("tfc-walls-ended", on); this.onChange(); }
  setEndedMode(m: Walls["endedMode"]) { this.endedMode = m; ls.set("tfc-walls-ended-mode", m); this.onChange(); }
  clearChart() { this.clearedAt = Date.now(); ls.set("tfc-walls-cleared", this.clearedAt); this.onChange(); }
  /** Is this ended wall worth keeping on the chart? */
  keepEnded(w: Wall): boolean {
    const held = !!w.heldAt || w.end === "held";
    if (!held && (w.t1 ?? 0) <= this.clearedAt) return false;
    if (this.endedMode === "none") return false;
    if (this.endedMode === "all") return true;
    if (this.endedMode === "held+eaten") return held || w.end === "eaten";
    return held;
  }

  /** Market trades of an exchange: volume that hits a wall (sellers into bids, buyers into asks). */
  trade(src: string, trades: Trade[]) {
    const v = this.venues.get(src);
    if (!v || v.state === "off" || !this.step) return;
    for (const t of trades) {
      const row = Math.floor(t.p / this.step);
      const key = `${src}|${t.buy ? "a" : "b"}|${row}`;
      let h = v.hits.get(key);
      if (!h) { h = []; v.hits.set(key, h); }
      h.push({ t: t.t, q: t.q });
      const w = this.live.get(key);
      if (w) w.absorbed += t.q;
    }
  }

  private scan() {
    const now = Date.now();
    let mid0: number | null = null;
    for (const v of this.venues.values()) if (v.book.ready) { mid0 = v.book.mid(); if (mid0) break; }
    if (!mid0) return;
    if (!this.step || Math.abs(rowStep(mid0) / this.step - 1) > 0.01) {
      // a new row height (the price moved a lot): start the standing walls over
      this.step = rowStep(mid0);
      this.live.clear();
      for (const v of this.venues.values()) { v.cand.clear(); v.hits.clear(); }
    }
    const step = this.step;
    const seen = new Set<string>();
    for (const v of this.venues.values()) {
      if (!v.book.ready || v.state === "off") continue;
      const mid = v.book.mid() ?? mid0;
      // forget hits older than 15 s
      for (const [k, h] of v.hits) { while (h.length && h[0].t < now - 15_000) h.shift(); if (!h.length) v.hits.delete(k); }
      for (const [bid, side, deepSide] of [[true, v.book.bids, v.book.deepBids], [false, v.book.asks, v.book.deepAsks]] as const) {
        const rows = new Map<number, number>();
        let edge = bid ? Infinity : -Infinity; // how far the live stream reaches
        for (const [p, q] of side) {
          if (Math.abs(p / mid - 1) > RANGE) continue;
          const r = Math.floor(p / step);
          rows.set(r, (rows.get(r) ?? 0) + q);
          edge = bid ? Math.min(edge, p) : Math.max(edge, p);
        }
        // beyond that, the deep snapshot (refreshed every 30 s)
        for (const [p, q] of deepSide) {
          if (Math.abs(p / mid - 1) > RANGE || (bid ? p >= edge : p <= edge)) continue;
          if (bid ? p > mid : p < mid) continue;
          const r = Math.floor(p / step);
          rows.set(r, (rows.get(r) ?? 0) + q);
        }
        if (rows.size < 3) continue; // (some exchanges send only the levels nearest the price)
        const sizes = [...rows.values()].sort((a, b) => a - b);
        const median = sizes[Math.floor(sizes.length / 2)];
        const minQ = Math.max(REL * median, (this.minUsd || 50_000) / mid);
        const big = [...rows.entries()].filter(([, q]) => q >= minQ).sort((a, b) => b[1] - a[1]).slice(0, MAX_PER_SIDE);
        const bigSet = new Set(big.map(([r]) => r));
        for (const [r, q] of big) {
          const key = `${v.src.id}|${bid ? "b" : "a"}|${r}`;
          seen.add(key);
          const w = this.live.get(key);
          if (w) { w.size = q; if (q > w.peak) w.peak = q; continue; }
          const since = v.cand.get(key) ?? now;
          v.cand.set(key, since);
          if (now - since >= APPEAR_MS) {
            const nw: Wall = { id: this.seq++, src: v.src.id, spot: v.src.spot, bid, price: (r + 0.5) * step, t0: since, t1: null,
              size: q, peak: q, absorbed: 0, approached: false, left: false, end: null, heldAt: null };
            this.live.set(key, nw);
            this.movedFrom(nw);
          }
        }
        for (const k of [...v.cand.keys()]) if (k.startsWith(`${v.src.id}|${bid ? "b" : "a"}|`) && !bigSet.has(Number(k.split("|")[2]))) v.cand.delete(k);
        // walls of this side that are no longer among the big rows: still there, or gone?
        for (const [key, w] of this.live) {
          if (w.src !== v.src.id || w.bid !== bid || seen.has(key)) continue;
          const r = Number(key.split("|")[2]);
          const q = rows.get(r) ?? 0;
          w.size = q;
          if (q >= END_FRACTION * w.peak) continue; // smaller than the biggest rows now, but still standing
          this.finish(key, w, v, mid, now);
        }
        // the price and each standing wall: came to it, left it, took hits
        for (const [key, w] of this.live) {
          if (w.src !== v.src.id || w.bid !== bid) continue;
          const d = Math.abs(mid / w.price - 1);
          if (d <= APPROACH) w.approached = true;
          if (w.approached && !w.left && d >= LEFT && (w.bid ? mid > w.price : mid < w.price)) {
            w.left = true;
            this.count(w, "held");
          }
          this.absorption(key, w, v, mid, now);
        }
      }
    }
    this.confirm(mid0, now);
    this.onChange();
  }

  private absorption(key: string, w: Wall, v: Venue, mid: number, now: number) {
    const h = v.hits.get(key);
    if (!h || !h.length) return;
    const q = h.reduce((s, x) => s + x.q, 0);
    const usd = q * w.price;
    if (q < ABSORB_FRACTION * w.peak || usd < ABSORB_MIN_USD) return;
    if (w.bid ? mid < w.price - this.step : mid > w.price + this.step) return; // the price went through
    if (now - (this.lastAbsorb.get(w.id) ?? 0) < 120_000) return;
    this.lastAbsorb.set(w.id, now);
    w.heldAt ??= now;
    w.absorbed = Math.max(w.absorbed, q); // (hits counted before it became a wall too)
    const a: Absorb = { t: now, src: w.src, spot: w.spot, bid: w.bid, price: w.price, q, usd, oi: w.spot ? this.oiChange("all") : this.oiChange(w.src), wall: w.id, status: "wait" };
    this.absorbs.push(a);
    if (this.absorbs.length > 20_000) this.absorbs.splice(0, this.absorbs.length - 20_000);
    this.dirtyDays.add(dayOf(now));
    this.onAbsorb(a);
  }

  /** After an absorption: did the price move away from the level (ok), go through it (fail), or do neither (stall)? */
  private confirm(mid: number, now: number) {
    for (let i = this.absorbs.length - 1; i >= 0; i--) {
      const a = this.absorbs[i];
      if (now - a.t > STALL_MS + 60_000) break;
      if (a.status !== "wait") continue;
      const away = a.bid ? mid / a.price - 1 : 1 - mid / a.price;
      let st: Absorb["status"] = "wait";
      if (away >= CONFIRM) st = "ok";
      else if (away <= -BREAK) st = "fail";
      else if (now - a.t >= STALL_MS) st = "stall";
      if (st !== "wait") { a.status = st; a.tDone = now; this.dirtyDays.add(dayOf(a.t)); this.onAbsorbDone(a); }
    }
  }

  private finish(key: string, w: Wall, v: Venue, mid: number, now: number) {
    this.live.delete(key);
    const traded = (v.hits.get(key) ?? []).filter((x) => x.t >= now - 10_000).reduce((s, x) => s + x.q, 0);
    const drop = w.peak - w.size;
    const d = Math.abs(mid / w.price - 1);
    w.t1 = now;
    if (traded >= 0.5 * drop) w.end = "eaten";
    else if (d <= NEAR) w.end = "pulled";
    else w.end = "removed";
    if (w.end === "pulled") this.onPulled(w, mid);
    if (w.approached && !w.left && (w.end === "eaten" || w.end === "pulled")) this.count(w, w.end);
    if (w.end === "removed" || w.end === "pulled") this.recentEnds.push(w);
    this.recentEnds = this.recentEnds.filter((x) => now - (x.t1 ?? 0) < 5000);
    this.ended.push(w);
    if (this.ended.length > 50_000) this.ended.splice(0, this.ended.length - 50_000);
    this.dirtyDays.add(dayOf(w.t0));
  }

  /** A new wall close to one that just went away, of about the same size: that one was moved. */
  private movedFrom(nw: Wall) {
    const old = this.recentEnds.find((x) => x.src === nw.src && x.bid === nw.bid && Math.abs(x.price / nw.price - 1) <= 0.003
      && nw.peak >= 0.6 * x.peak && nw.peak <= 1.4 * x.peak);
    if (old) { old.end = "moved"; this.recentEnds = this.recentEnds.filter((x) => x !== old); this.dirtyDays.add(dayOf(old.t0)); }
  }

  private count(w: Wall, how: keyof Rep) {
    const k = `${w.src}|${w.bid ? "b" : "a"}`;
    const r = this.rep[k] ??= { held: 0, eaten: 0, pulled: 0 };
    r[how]++;
    ls.set(`tfc-walls-rep-${this.symbol}`, this.rep);
  }

  async save() {
    if (!this.symbol) return;
    const sym = this.symbol, days = [...this.dirtyDays];
    this.dirtyDays.clear();
    for (const d of days) {
      const lo = d * 86_400_000, hi = lo + 86_400_000;
      await putDay(sym, "walls", d, this.ended.filter((w) => w.t0 >= lo && w.t0 < hi && w.end !== "removed"));
      await putDay(sym, "absorb", d, this.absorbs.filter((a) => a.t >= lo && a.t < hi));
    }
  }

  shown(w: Wall) { return this.on.includes(w.src) && w.peak * w.price >= this.minUsd; }

  // ---------------------------------------------------------------- the panel
  panelHtml(coin: string, clock: (ms: number) => string): string {
    const v = [...this.venues.values()];
    const status = v.filter((x) => x.state !== "off").map((x) =>
      `<span class="wv" title="${x.note ?? ""}"><span class="dot ${x.state === "live" ? "on" : x.state === "absent" ? "off" : "wait"}"></span>${tag(x.src.id, x.src.spot)}${x.state === "absent" ? ` (${x.note || "none"})` : ""}</span>`).join(" ");
    let mid: number | null = null;
    for (const x of v) if (x.book.ready) { mid = x.book.mid(); if (mid) break; }
    const live = [...this.live.values()].filter((w) => this.shown(w));
    // the 10 nearest on each side
    const asks = live.filter((w) => !w.bid).sort((a, b) => a.price - b.price).slice(0, 10).reverse();
    const bids = live.filter((w) => w.bid).sort((a, b) => b.price - a.price).slice(0, 10);
    const row = (w: Wall) => {
      const age = Math.round((Date.now() - w.t0) / 60000);
      const notes: string[] = [];
      if (w.absorbed > 0) notes.push(t("took {q}", { q: fmtQ(w.absorbed) }));
      if (w.absorbed > w.peak) notes.push(t("iceberg"));
      if (w.heldAt) notes.push(t("held"));
      const d = mid ? ((w.price / mid - 1) * 100).toFixed(2) + "%" : "";
      return `<div class="wl ${w.bid ? "b" : "a"}"><span class="wp">${w.price.toLocaleString("en-US", { maximumFractionDigits: 8 })}</span>` +
        `<span class="tp-x">${CODE[w.src]} <i class="mk ${w.spot ? "s" : "f"}">${w.spot ? "S" : "F"}</i></span>` +
        `<span class="wu">${fmtUsd(w.size * w.price)}</span><span class="wd">${d}</span>` +
        `<div class="wn">${fmtQ(w.size)} ${coin} · ${age < 1 ? t("new") : t("{m} min", { m: age })}${notes.length ? " · " + notes.join(" · ") : ""}</div></div>`;
    };
    const reps = Object.entries(this.rep).filter(([k]) => this.on.includes(k.split("|")[0])).map(([k, r]) => {
      const [src, s] = k.split("|");
      const n = r.held + r.eaten + r.pulled;
      if (n < 3) return "";
      const pc = (x: number) => Math.round((100 * x) / n);
      return `<div class="rep"><span class="tp-x">${CODE[src]} <i class="mk ${src === "bns" ? "s" : "f"}">${src === "bns" ? "S" : "F"}</i></span> ${t(s === "b" ? "bids" : "asks")}: ` +
        `<b class="up">${t("held {p}%", { p: pc(r.held) })}</b> · <span>${t("eaten {p}%", { p: pc(r.eaten) })}</span> · <span class="down">${t("pulled {p}%", { p: pc(r.pulled) })}</span> <span class="muted">(${n})</span></div>`;
    }).join("");
    const abs = this.absorbs.filter((a) => this.on.includes(a.src)).slice(-12).reverse().map((a) =>
      `<div class="ab ${a.bid ? "b" : "a"}"><span class="tp-t">${clock(a.t)}</span><span class="tp-x">${CODE[a.src]} <i class="mk ${a.spot ? "s" : "f"}">${a.spot ? "S" : "F"}</i></span>` +
      `<b class="${a.bid ? "up" : "down"}">${t(a.bid ? "bid absorbed" : "ask absorbed")}</b> <span>${fmtQ(a.q)} ${coin}</span> <span class="tp-u">${fmtUsd(a.usd)}</span>` +
      `<div class="wn"><b class="${a.status === "ok" ? "up" : a.status === "wait" || !a.status ? "" : "down"}">${t(a.status === "ok" ? "✓ price moved away" : a.status === "fail" ? "✗ price went through" : a.status === "stall" ? "✗ no reaction in 15 min" : "waiting for a reaction…")}</b> · @ ${a.price.toLocaleString("en-US", { maximumFractionDigits: 8 })}${a.oi === null ? "" : a.oi > 0.02 ? ` · ${t("OI +{x}%: new positions against it", { x: a.oi.toFixed(2) })}` : a.oi < -0.02 ? ` · ${t("OI {x}%: positions closing (take-profits)", { x: a.oi.toFixed(2) })}` : ` · ${t("OI flat")}`}</div></div>`).join("");
    return `<div class="wstat">${status}</div>` +
      (asks.length ? asks.map(row).join("") : `<div class="tape-empty">${t("No big asks within 1.5%.")}</div>`) +
      `<div class="wmid">${mid ? mid.toLocaleString("en-US", { maximumFractionDigits: 8 }) : "…"}</div>` +
      (bids.length ? bids.map(row).join("") : `<div class="tape-empty">${t("No big bids within 1.5%.")}</div>`) +
      `<div class="tape-head sub">${t("Absorption")}</div>` + (abs || `<div class="tape-empty">${t("A wall that takes a big hit and stays shows here, with what the open interest did.")}</div>`) +
      `<div class="tape-head sub">${t("How walls end when the price comes")}</div>` + (reps || `<div class="tape-empty">${t("Counted while this window is open: a few touches per exchange are needed.")}</div>`);
  }
}

// ------------------------------------------------------------------ drawing on the price pane
/** What the drawing needs: the Walls of this window, or a copy sent to the main chart. */
export interface WallsData {
  on: string[]; showEnded: boolean;
  live: { values(): Iterable<Wall> }; ended: Wall[]; absorbs: Absorb[];
  shown(w: Wall): boolean;
  keepEnded?(w: Wall): boolean;
}

export class WallsPrimitive implements ISeriesPrimitive<Time> {
  private view: WallsView;
  constructor(public walls: WallsData, public chart: IChartApi, public series: ISeriesApi<SeriesType, Time>,
    public timeOf: (ms: number) => Time, public msOf: (t: number) => number) { this.view = new WallsView(this); }
  paneViews() { return [this.view]; }
  updateAllViews() { /* drawn from the live state each frame */ }
}

class WallsView implements IPrimitivePaneView {
  constructor(private p: WallsPrimitive) {}
  zOrder() { return "bottom" as const; }
  renderer(): IPrimitivePaneRenderer {
    const p = this.p;
    return {
      draw(target: CanvasRenderingTarget2D) {
        const W = p.walls;
        if (!W.on.length) return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const ts = p.chart.timeScale();
          const range = ts.getVisibleRange();
          if (!range) return;
          const from = p.msOf(Number(range.from)) - 600_000, to = p.msOf(Number(range.to)) + 600_000;
          const xOf = (ms: number) => ts.timeToCoordinate(p.timeOf(ms));
          const list: Wall[] = [];
          for (const w of W.live.values()) if (W.shown(w)) list.push(w);
          if (W.showEnded) for (const w of W.ended) if (w.end !== "removed" && W.shown(w) && (!W.keepEnded || W.keepEnded(w)) && (w.t1 ?? 0) >= from && w.t0 <= to) list.push(w);
          const top = Math.max(1, ...list.map((w) => w.peak * w.price));
          ctx.font = font(10);
          ctx.textBaseline = "middle";
          for (const w of list) {
            const y = p.series.priceToCoordinate(w.price);
            if (y === null || y < -10 || y > mediaSize.height + 10) continue;
            let x0 = xOf(w.t0) ?? 0;
            const x1 = w.t1 === null ? mediaSize.width : (xOf(w.t1) ?? mediaSize.width);
            if (x0 > x1) x0 = x1 - 2;
            const c = w.bid ? BUY : SELL;
            const lw = 1.5 + 6 * Math.sqrt((w.peak * w.price) / top);
            const fade = w.t1 === null ? 0.55 : w.end === "pulled" || w.end === "moved" ? 0.22 : 0.4;
            ctx.strokeStyle = `rgba(${c},${fade})`;
            ctx.lineWidth = lw;
            ctx.setLineDash(w.end === "pulled" ? [4, 3] : []);
            ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
            ctx.setLineDash([]);
            // how it ended
            if (w.t1 !== null) {
              ctx.lineWidth = 1.6;
              if (w.end === "pulled") {
                ctx.strokeStyle = "rgba(200,200,200,0.9)";
                ctx.beginPath(); ctx.moveTo(x1 - 4, y - 4); ctx.lineTo(x1 + 4, y + 4); ctx.moveTo(x1 + 4, y - 4); ctx.lineTo(x1 - 4, y + 4); ctx.stroke();
              } else if (w.end === "eaten") {
                ctx.fillStyle = `rgb(${c})`; ctx.beginPath(); ctx.arc(x1, y, 3.5, 0, Math.PI * 2); ctx.fill();
              } else if (w.end === "moved") {
                ctx.fillStyle = "rgba(200,200,200,0.9)"; ctx.fillText("→", x1 + 2, y);
              }
            }
            if (w.heldAt) {
              const hx = xOf(w.heldAt);
              if (hx !== null) {
                const txt = `${t("held")} ${fmtQ(w.absorbed)}`;
                const tw = ctx.measureText(txt).width + 6;
                ctx.fillStyle = "rgba(20,20,20,0.85)"; ctx.fillRect(hx - tw / 2, y - 11 - 6 * ui.scale, tw, 12 * ui.scale);
                ctx.fillStyle = `rgb(${c})`; ctx.fillText(txt, hx - tw / 2 + 3, y - 11);
              }
            }
            if (w.t1 === null) {
              const txt = `${tag(w.src, w.spot)} ${fmtUsd(w.size * w.price)}`;
              const tw = ctx.measureText(txt).width;
              ctx.fillStyle = "rgba(20,20,20,0.8)"; ctx.fillRect(mediaSize.width - tw - 8, y - 7 * ui.scale, tw + 6, 14 * ui.scale);
              ctx.fillStyle = `rgba(${c},0.95)`; ctx.fillText(txt, mediaSize.width - tw - 5, y);
            }
          }
          // absorption marks
          for (const a of W.absorbs) {
            if (a.t < from || a.t > to || !W.on.includes(a.src)) continue;
            const x = xOf(a.t), y = p.series.priceToCoordinate(a.price);
            if (x === null || y === null) continue;
            const bad = a.status === "fail" || a.status === "stall";
            const c = bad ? "150,150,150" : a.bid ? BUY : SELL;
            // filled: the price reacted (✓); hollow: still waiting; grey: it did not (✗)
            const s6 = 6 * ui.scale;
            ctx.beginPath(); ctx.moveTo(x, y - s6); ctx.lineTo(x + s6, y); ctx.lineTo(x, y + s6); ctx.lineTo(x - s6, y); ctx.closePath();
            if (a.status === "ok") { ctx.fillStyle = `rgb(${c})`; ctx.fill(); }
            else { ctx.lineWidth = 1.6; ctx.strokeStyle = `rgb(${c})`; ctx.stroke(); }
            // which wall, how much it took, what the open interest did, and whether the price reacted
            const mark = a.status === "ok" ? " ✓" : bad ? " ✗" : "";
            const txt = `${tag(a.src, a.spot)} ${t("took {q}", { q: fmtQ(a.q) })}${a.oi === null ? "" : a.oi > 0.02 ? " · OI+" : a.oi < -0.02 ? " · OI−" : " · OI="}${mark}`;
            ctx.fillStyle = "rgba(20,20,20,0.85)";
            const tw = ctx.measureText(txt).width + 6;
            ctx.fillRect(x + 8, y - 6 * ui.scale, tw, 12 * ui.scale);
            ctx.fillStyle = `rgb(${c})`; ctx.fillText(txt, x + 11, y);
          }
        });
      },
    };
  }
}
