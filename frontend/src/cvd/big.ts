// Big orders on every exchange of the CVD window.
//
// One order = all fills of one side on one exchange within 30 ms (a market order that sweeps the book arrives
// as several prints); on Coinbase, exactly the fills of one taker order (it gives the order id). Every order of $100K and more is kept, and so is every order in the top 1% of its own
// exchange (10 BTC is huge on Coinbase spot and ordinary on Binance futures). What is shown is a filter over the
// kept orders, so changing it acts at once, on the whole history:
//   - by size in dollars: from $100K, $250K, $500K, $1M, $5M
//   - or against each exchange's own orders: top 1% / 0.5% / 0.2%
// On the price pane: filled circle = spot, ring = futures; green = bought, purple = sold; size grows with the order.
// Whales get a label; a tape on the right lists them. Hyperliquid orders from $500K also show the taker's position.
//
// Streaks: a big buyer often splits his order into hundreds of small ones (algorithms, TWAP), so no single order
// is big while the delta runs. A streak is a minute in which one exchange's net market buying (or selling) is
// unusual for it: at least $300K and above 99% of its recent minutes. It is shown as a tag on the chart and a line
// in the tape: "CB S  BUY streak  $1.2M · 45 s · 310 trades".

import type {
  IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time,
} from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { hlPosition, type HlPosition, type Trade } from "./feeds";
import { dayOf, getDays, putDay } from "./db";
import { t } from "../i18n";
import { font, ui } from "./ui";

/** "usd:100000" (from that many dollars) or "rel:1".."rel:3" (top 1% / 0.5% / 0.2% of the exchange's orders), or "off". */
export type Filter = string;
export const FILTERS: [Filter, string][] = [
  ["usd:100000", "from $100K"], ["usd:250000", "from $250K"], ["usd:500000", "from $500K"],
  ["usd:1000000", "from $1M"], ["usd:5000000", "from $5M"],
  ["rel:1", "top 1% of each exchange"], ["rel:2", "top 0.5% of each exchange"], ["rel:3", "top 0.2% of each exchange"],
  ["off", "off"],
];
const REL_BIG = [0.99, 0.995, 0.998];      // percentiles of the exchange's own orders: big at level 1, 2, 3
const REL_WHALE = [0.999, 0.9995, 0.9998]; // whale at level 1, 2, 3
const KEEP_USD = 100_000;   // always kept from this size
const FLOOR_USD = 20_000;   // never kept below this
const RECENT = 4000;        // recent orders per exchange for its percentiles
const WARM = 300;           // orders needed before an exchange's percentiles are trusted
const MAX_KEPT = 200_000;   // in memory
const HL_POSITION_USD = 500_000;

export interface Big {
  t: number; src: string; spot: boolean; buy: boolean; q: number; p: number; usd: number;
  rel: number;   // 0..3: the highest "top %" level this order reached on its exchange
  wrel: number;  // 0..3: the same for the whale levels
  who?: string; pos?: HlPosition | null;
}
interface Group { buy: boolean; t0: number; q: number; usd: number; who?: string; oid?: string }

export interface Streak { t: number; t1: number; src: string; spot: boolean; buy: boolean; usd: number; n: number; p: number }
const STREAK_MS = 60_000;
const STREAK_MIN_USD = 300_000;
const STREAK_Q = 0.99;

export const CODE: Record<string, string> = { bnf: "BN", bns: "BN", byf: "BY", bys: "BY", okf: "OKX", oks: "OKX", cb: "CB", hl: "HL" };
/** "BN F" (futures) / "BN S" (spot): which exchange and which market */
const tag = (src: string, spot: boolean) => `${CODE[src]} ${spot ? "S" : "F"}`;
const BUY = "102,228,102", SELL = "185,150,217";

export const fmtUsd = (v: number) => "$" + (v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : (v / 1e3).toFixed(0) + "K");
const fmtQ = (v: number) => v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e4 ? (v / 1e3).toFixed(1) + "K" : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);

const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } },
};

class Venue {
  recent: number[] = [];
  at = 0;
  big: number[] | null;    // USD thresholds of levels 1..3
  whale: number[] | null;
  pending: Group | null = null;
  sinceSort = 0;
  // streaks: market trades of the last minute (signed dollars), and how unusual a minute is for this exchange
  win: { t: number; v: number; q: number }[] = [];
  head = 0; net = 0; cnt = 0; sumUsd = 0; sumQ = 0;
  samples: number[] = []; sAt = 0; lastSample = 0;
  streakQ: number | null;
  active: Streak | null = null;
  constructor(public id: string, public spot: boolean, saved: { big: number[]; whale: number[]; streak?: number } | null) {
    this.big = saved?.big ?? null; this.whale = saved?.whale ?? null; this.streakQ = saved?.streak ?? null;
  }
  trade(t: number, v: number, q: number) {
    this.win.push({ t, v, q }); this.net += v; this.cnt++; this.sumUsd += Math.abs(v); this.sumQ += q;
    while (this.head < this.win.length && this.win[this.head].t < t - STREAK_MS) {
      const x = this.win[this.head++]; this.net -= x.v; this.cnt--; this.sumUsd -= Math.abs(x.v); this.sumQ -= x.q;
    }
    if (this.head > 5000) { this.win = this.win.slice(this.head); this.head = 0; }
  }
  /** Every 5 s: one sample of the minute's net, for this exchange's own percentile. */
  sample(now: number) {
    if (now - this.lastSample < 5000 || !this.cnt) return;
    this.lastSample = now;
    const a = Math.abs(this.net);
    if (this.samples.length < 720) this.samples.push(a); else { this.samples[this.sAt] = a; this.sAt = (this.sAt + 1) % 720; }
    if (this.samples.length >= 120 && this.samples.length % 12 === 0) {
      const s = [...this.samples].sort((x, y) => x - y);
      this.streakQ = s[Math.floor(STREAK_Q * (s.length - 1))];
    }
  }
  push(usd: number) {
    if (this.recent.length < RECENT) this.recent.push(usd); else { this.recent[this.at] = usd; this.at = (this.at + 1) % RECENT; }
    if (++this.sinceSort >= 200 || (!this.big && this.recent.length >= WARM)) {
      this.sinceSort = 0;
      if (this.recent.length >= WARM) {
        const s = [...this.recent].sort((a, b) => a - b);
        const at = (f: number) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
        this.big = REL_BIG.map(at); this.whale = REL_WHALE.map(at);
      }
    }
  }
  level(usd: number, q: number[] | null) { let l = 0; if (q) for (let i = 0; i < 3; i++) if (usd >= Math.max(FLOOR_USD, q[i])) l = i + 1; return l; }
}

export class BigTrades {
  filter: Filter;
  labels: boolean;
  spot = true;
  perp = true;
  list: Big[] = [];             // time-sorted
  streaks: Streak[] = [];       // time-sorted
  showStreaks: boolean;
  private dirtyStreak = new Set<number>();
  private venues = new Map<string, Venue>();
  private symbol = "";
  private coin = "";
  private timer = 0;
  private dirty = new Set<number>();
  onChange: () => void = () => {};
  onStreak: (s: Streak) => void = () => {};
  onWhale: (b: Big) => void = () => {};

  constructor() {
    const old = ls.get<string>("tfc-cvd-big", "");
    this.filter = ls.get<string>("tfc-cvd-big-filter", old === "off" ? "off" : "usd:100000");
    this.labels = ls.get("tfc-cvd-big-labels", true);
    this.spot = ls.get("tfc-cvd-big-spot", true);
    this.perp = ls.get("tfc-cvd-big-perp", true);
    this.showStreaks = ls.get("tfc-cvd-streaks", true);
    this.timer = window.setInterval(() => this.flushOld(), 100);
  }

  /** Load the kept orders of the last `days` days. */
  async setSymbol(symbol: string, coin: string, days: number) {
    await this.save();
    this.symbol = symbol; this.coin = coin;
    this.venues.clear();
    this.list = [];
    this.streaks = [];
    this.dirty.clear();
    this.dirtyStreak.clear();
    try { localStorage.removeItem(`tfc-cvd-bigs-${symbol}`); } catch { /* older versions kept 3 days there */ }
    const chunks = await getDays<Big>(symbol, "big", dayOf(Date.now()) - days + 1);
    if (symbol !== this.symbol) return;
    const loaded = chunks.flat();
    this.list = loaded.concat(this.list).sort((a, b) => a.t - b.t);
    const st = await getDays<Streak>(symbol, "streak", dayOf(Date.now()) - days + 1);
    if (symbol !== this.symbol) return;
    this.streaks = st.flat().concat(this.streaks).sort((a, b) => a.t - b.t);
    this.onChange();
  }

  setFilter(f: Filter) { this.filter = f; ls.set("tfc-cvd-big-filter", f); this.onChange(); }
  setStreaks(on: boolean) { this.showStreaks = on; ls.set("tfc-cvd-streaks", on); this.onChange(); }
  streakShown(s: Streak) { return this.filter !== "off" && this.showStreaks && (s.spot ? this.spot : this.perp); }
  setKinds(spot: boolean, perp: boolean) { this.spot = spot; this.perp = perp; ls.set("tfc-cvd-big-spot", spot); ls.set("tfc-cvd-big-perp", perp); this.onChange(); }

  /** Does the current filter show this order (1), as a whale (2), or not (0)? */
  shows(b: Big): 0 | 1 | 2 {
    if (this.filter === "off" || (b.spot ? !this.spot : !this.perp)) return 0;
    const [kind, v] = this.filter.split(":");
    if (kind === "usd") {
      const min = Number(v);
      if (b.usd < min) return 0;
      return b.usd >= Math.max(min * 5, 1_000_000) ? 2 : 1;
    }
    const lv = Number(v);
    if ((b.rel ?? 0) < lv) return 0;
    return (b.wrel ?? 0) >= lv ? 2 : 1;
  }

  private venue(id: string, spot: boolean) {
    let v = this.venues.get(id);
    if (!v) {
      v = new Venue(id, spot, ls.get(`tfc-cvd-q2-${this.symbol}-${id}`, null) ?? (ls.get(`tfc-cvd-qs-${this.symbol}-${id}`, null) !== null ? { big: [], whale: [], streak: ls.get(`tfc-cvd-qs-${this.symbol}-${id}`, 0) } : null));
      if (v.big && !v.big.length) { v.big = null; v.whale = null; }
      this.venues.set(id, v);
    }
    return v;
  }

  feed(id: string, spot: boolean, trades: Trade[]) {
    const v = this.venue(id, spot);
    for (const t of trades) {
      const usd = t.q * t.p;
      if (!(usd > 0)) continue;
      v.trade(t.t, t.buy ? usd : -usd, t.q);
      const g = v.pending;
      // one order: the same taker order id where the exchange gives it, else the same side within 30 ms
      const same = g && g.buy === t.buy && (t.oid && g.oid ? t.oid === g.oid : t.t - g.t0 <= 30);
      if (g && same) { g.q += t.q; g.usd += usd; g.who ??= t.who; continue; }
      if (g) this.close(v);
      v.pending = { buy: t.buy, t0: t.t, q: t.q, usd, who: t.who, oid: t.oid };
    }
    if (trades.length) this.streak(v, trades[trades.length - 1].t);
  }

  /** Start, grow or end this exchange's streak after new trades. */
  private streak(v: Venue, t: number) {
    if (v.streakQ === null) return;
    const thr = Math.max(STREAK_MIN_USD, v.streakQ);
    const a = Math.abs(v.net), buy = v.net > 0;
    const s = v.active;
    if (s && (s.buy !== buy || a < thr * 0.5)) { v.active = null; return; }       // over
    if (s) {
      s.t1 = t;
      if (a > s.usd) { s.usd = a; s.n = v.cnt; s.p = v.sumUsd / v.sumQ; this.dirtyStreak.add(dayOf(s.t)); this.onChange(); this.onStreak(s); }
      return;
    }
    if (a < thr) return;
    const n: Streak = { t: v.win[v.head]?.t ?? t, t1: t, src: v.id, spot: v.spot, buy, usd: a, n: v.cnt, p: v.sumUsd / v.sumQ };
    v.active = n;
    this.streaks.push(n);
    if (this.streaks.length > 20_000) this.streaks.splice(0, this.streaks.length - 20_000);
    this.dirtyStreak.add(dayOf(n.t));
    this.onChange();
    this.onStreak(n);
  }

  private flushOld() {
    const now = Date.now();
    for (const v of this.venues.values()) {
      if (v.pending && now - v.pending.t0 > 150) this.close(v);
      v.sample(now);
    }
  }

  private close(v: Venue) {
    const g = v.pending!;
    v.pending = null;
    v.push(g.usd);
    const rel = v.level(g.usd, v.big), wrel = v.level(g.usd, v.whale);
    if (g.usd < FLOOR_USD || (g.usd < KEEP_USD && rel === 0)) return;
    const b: Big = { t: g.t0, src: v.id, spot: v.spot, buy: g.buy, q: g.q, p: g.usd / g.q, usd: g.usd, rel, wrel };
    if (v.id === "hl" && g.who) b.who = g.who;
    const last = this.list[this.list.length - 1];
    if (!last || last.t <= b.t) this.list.push(b);
    else { let i = this.list.length; while (i > 0 && this.list[i - 1].t > b.t) i--; this.list.splice(i, 0, b); }
    if (this.list.length > MAX_KEPT) this.list.splice(0, this.list.length - MAX_KEPT);
    this.dirty.add(dayOf(b.t));
    if (b.who && b.usd >= HL_POSITION_USD) {
      hlPosition(b.who, this.coin).then((p) => { b.pos = p; this.dirty.add(dayOf(b.t)); this.onChange(); this.onWhale(b); }).catch(() => { b.pos = null; });
    }
    if (this.shows(b)) this.onChange();
  }

  async save() {
    if (!this.symbol) return;
    const sym = this.symbol;
    for (const v of this.venues.values()) {
      if (v.big && v.whale) ls.set(`tfc-cvd-q2-${sym}-${v.id}`, { big: v.big, whale: v.whale, streak: v.streakQ ?? undefined });
      else if (v.streakQ !== null) ls.set(`tfc-cvd-qs-${sym}-${v.id}`, v.streakQ);
    }
    const sdays = [...this.dirtyStreak];
    this.dirtyStreak.clear();
    for (const d of sdays) {
      const lo = d * 86_400_000, hi = lo + 86_400_000;
      await putDay(sym, "streak", d, this.streaks.filter((x) => x.t >= lo && x.t < hi));
    }
    const days = [...this.dirty];
    this.dirty.clear();
    for (const d of days) {
      const lo = d * 86_400_000, hi = lo + 86_400_000;
      await putDay(sym, "big", d, this.list.filter((b) => b.t >= lo && b.t < hi));
    }
  }

  /** The exchanges' own thresholds for the chosen "top %" level, for the menu. */
  thresholds(): string {
    const [kind, v] = this.filter.split(":");
    if (kind !== "rel") return "";
    const i = Number(v) - 1;
    return [...this.venues.values()].filter((x) => x.big).map((x) => `${tag(x.id, x.spot)} ≥ ${fmtUsd(Math.max(FLOOR_USD, x.big![i]))}`).join(" · ");
  }

  /** Orders between two times (binary search on the time-sorted list). */
  between(from: number, to: number): Big[] {
    const l = this.list;
    let lo = 0, hi = l.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (l[m].t < from) lo = m + 1; else hi = m; }
    const out: Big[] = [];
    for (let i = lo; i < l.length && l[i].t <= to; i++) out.push(l[i]);
    return out;
  }

  destroy() { window.clearInterval(this.timer); }
}

// ------------------------------------------------------------------ drawing on the price pane
export class BigPrimitive implements ISeriesPrimitive<Time> {
  private view: BigView;
  constructor(public big: BigTrades, public chart: IChartApi, public series: ISeriesApi<SeriesType, Time>,
    public timeOf: (ms: number) => Time, public msOf: (t: number) => number) {
    this.view = new BigView(this);
  }
  paneViews() { return [this.view]; }
  updateAllViews() { /* drawn from the live list each frame */ }
}

class BigView implements IPrimitivePaneView {
  constructor(private p: BigPrimitive) {}
  zOrder() { return "top" as const; }
  renderer(): IPrimitivePaneRenderer {
    const p = this.p;
    return {
      draw(target: CanvasRenderingTarget2D) {
        if (p.big.filter === "off") return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const ts = p.chart.timeScale();
          const range = ts.getVisibleRange();
          if (!range) return;
          const items = p.big.between(p.msOf(Number(range.from)) - 3_600_000, p.msOf(Number(range.to)) + 3_600_000);
          let vis: [number, number, Big, boolean][] = [];
          for (const b of items) {
            const s = p.big.shows(b);
            if (!s) continue;
            const x = ts.timeToCoordinate(p.timeOf(b.t));
            const y = p.series.priceToCoordinate(b.p);
            if (x === null || y === null || x < -30 || x > mediaSize.width + 30) continue;
            vis.push([x, y, b, s === 2]);
          }
          // streaks: a tag at the minute they started, at the average price of that minute
          const tags: [number, number, Streak][] = [];
          if (p.big.showStreaks) {
            const from = p.msOf(Number(range.from)) - 3_600_000, to = p.msOf(Number(range.to)) + 3_600_000;
            for (const s of p.big.streaks) {
              if (s.t < from || s.t > to || !p.big.streakShown(s)) continue;
              const x = ts.timeToCoordinate(p.timeOf(s.t)), y = p.series.priceToCoordinate(s.p);
              if (x !== null && y !== null && x > -60 && x < mediaSize.width + 10) tags.push([x, y, s]);
            }
          }
          if (vis.length > 3000) vis = vis.sort((a, b) => b[2].usd - a[2].usd).slice(0, 3000); // the largest when there are too many
          vis.sort((a, b) => a[2].usd - b[2].usd); // the biggest drawn last, on top
          const top = vis.length ? vis[vis.length - 1][2].usd : 1;
          ctx.font = font(11);
          ctx.textBaseline = "middle";
          for (const [x, y, b, whale] of vis) {
            const r = Math.max(3.5, Math.min(26, 26 * Math.sqrt(b.usd / top))) * ui.scale;
            const c = b.buy ? BUY : SELL;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            if (b.spot) {
              ctx.fillStyle = `rgba(${c},${whale ? 0.75 : 0.45})`; ctx.fill();
              ctx.lineWidth = 1; ctx.strokeStyle = `rgba(${c},0.95)`; ctx.stroke();
            } else {
              ctx.fillStyle = `rgba(${c},0.10)`; ctx.fill();
              ctx.lineWidth = whale ? 2.5 : 1.6; ctx.strokeStyle = `rgba(${c},${whale ? 1 : 0.85})`; ctx.stroke();
            }
            if (whale && p.big.labels) {
              const txt = `${tag(b.src, b.spot)} ${fmtUsd(b.usd)}`;
              const w = ctx.measureText(txt).width;
              const lx = x + r + 4 + w + 4 > mediaSize.width ? x - r - 4 - w : x + r + 4; // left of the bubble near the edge
              ctx.fillStyle = "rgba(20,20,20,0.8)";
              ctx.fillRect(lx - 2, y - 8 * ui.scale, w + 4, 16 * ui.scale);
              ctx.fillStyle = `rgb(${c})`;
              ctx.fillText(txt, lx, y);
            }
          }
          for (const [x, y, s] of tags) {
            const c = s.buy ? BUY : SELL;
            const txt = `${s.buy ? "▲" : "▼"} ${tag(s.src, s.spot)} ${fmtUsd(s.usd)}`;
            const w = ctx.measureText(txt).width + 10;
            const ty = s.buy ? y + 14 : y - 14;   // buying streak under the price, selling above
            const lx = Math.min(Math.max(2, x - w / 2), mediaSize.width - w - 2);
            ctx.fillStyle = "rgba(20,20,20,0.88)";
            const hh = 18 * ui.scale;
            ctx.fillRect(lx, ty - hh / 2, w, hh);
            ctx.lineWidth = 1.2; ctx.strokeStyle = `rgb(${c})`;
            ctx.strokeRect(lx + 0.5, ty - hh / 2 + 0.5, w - 1, hh - 1);
            ctx.fillStyle = `rgb(${c})`;
            ctx.fillText(txt, lx + 5, ty);
          }
        });
      },
    };
  }
}

// ------------------------------------------------------------------ the tape
export function tapeHtml(big: BigTrades, coin: string, fmtTime: (ms: number) => string): string {
  if (big.filter === "off") return `<div class="tape-empty">${t("Big orders are switched off (Exchanges menu).")}</div>`;
  const rows: [Big, boolean][] = [];
  for (let i = big.list.length - 1; i >= 0 && rows.length < 80; i--) {
    const s = big.shows(big.list[i]);
    if (s) rows.push([big.list[i], s === 2]);
  }
  const streaks = big.showStreaks ? big.streaks.filter((s) => big.streakShown(s)).slice(-30) : [];
  if (!rows.length && !streaks.length) return `<div class="tape-empty">${t("No orders of this size yet. Lower the filter in Exchanges → Big orders.")}</div>`;
  let lastDay = "";
  type Item = { t: number; html: string };
  const items: Item[] = streaks.map((s) => ({
    t: s.t,
    html: `<div class="tp streak ${s.buy ? "b" : "s"}"><span class="tp-t">${fmtTime(s.t)}</span>` +
      `<span class="tp-x" title="${s.spot ? "spot" : "futures"}">${CODE[s.src]} <i class="mk ${s.spot ? "s" : "f"}">${s.spot ? "S" : "F"}</i></span>` +
      `<b class="${s.buy ? "up" : "down"}">${t(s.buy ? "BUY streak" : "SELL streak")}</b><span class="tp-u">${fmtUsd(s.usd)}</span>` +
      `<div class="tp-pos">${t(s.buy ? "net market buying in one minute · {s} s · {n} trades" : "net market selling in one minute · {s} s · {n} trades",
        { s: Math.max(1, Math.round((s.t1 - s.t) / 1000)), n: s.n.toLocaleString("en-US") })}</div></div>`,
  }));
  return items.concat(rows.map(([b, whale]) => ({ t: b.t, html: row(b, whale) }))).sort((a, b) => b.t - a.t).slice(0, 90).map((it) => {
    const day = new Date(it.t).toISOString().slice(0, 10);
    const sep = day !== lastDay && lastDay ? `<div class="tp-day">${day}</div>` : "";
    lastDay = day;
    return sep + it.html;
  }).join("");

  function row(b: Big, whale: boolean) {
    const pt = positionText(b, coin);
    const pos = pt ? `<div class="tp-pos"><b>${pt.what}</b>${pt.now}</div>` : "";
    const link = b.who ? ` <a href="https://hypurrscan.io/address/${b.who}" target="_blank" rel="noopener">${b.who.slice(0, 6)}…</a>` : "";
    return `<div class="tp ${whale ? "whale" : ""}"><span class="tp-t">${fmtTime(b.t)}</span>` +
      `<span class="tp-x" title="${b.spot ? "spot" : "futures"}">${CODE[b.src]} <i class="mk ${b.spot ? "s" : "f"}">${b.spot ? "S" : "F"}</i></span><b class="${b.buy ? "up" : "down"}">${b.buy ? "BUY" : "SELL"}</b>` +
      `<span class="tp-q">${fmtQ(b.q)}</span><span class="tp-u">${fmtUsd(b.usd)}</span>${link}${pos}</div>`;
  }
}

/** What a Hyperliquid order did to the taker's position (known right after it), and the position now. */
export function positionText(b: Big, coin: string): { what: string; now: string } | null {
  if (!b.pos) return null;
  // before = after minus the order (a sell takes size away, a buy adds it)
  const after = b.pos.size, before = after + (b.buy ? -b.q : b.q);
  const tiny = Math.max(Math.abs(before), Math.abs(after), b.q) * 0.02;
  const side = (x: number) => t(x > 0 ? "long" : "short");
  const sz = (x: number) => `${fmtQ(Math.abs(x))} ${coin}`;
  let what: string;
  if (Math.abs(after) <= tiny) what = Math.abs(before) <= tiny ? t("no position") : t("closed {side} of {was}", { side: side(before), was: sz(before) });
  else if (Math.abs(before) <= tiny) what = t("opened {side}", { side: side(after) });
  else if (Math.sign(before) !== Math.sign(after)) what = t("flipped {from} {was} → {to}", { from: side(before), was: sz(before), to: side(after) });
  else if (Math.abs(after) > Math.abs(before)) what = t("added to {side} (was {was})", { side: side(after), was: sz(before) });
  else what = t("cut {side} (was {was})", { side: side(after), was: sz(before) });
  const now = Math.abs(after) <= tiny ? "" : ` · ${t("now {side} {size}", { side: side(after), size: sz(after) })} · ${b.pos.lev}x ${t(b.pos.levType === "isolated" ? "isolated" : "cross")}` +
    ` · ${t("entry")} ${b.pos.entry.toLocaleString("en-US")}${b.pos.liq ? ` · ${t("liq.")} ${(+b.pos.liq.toPrecision(6)).toLocaleString("en-US")}` : ""}`;
  return { what, now };
}
