// Big orders on every exchange of the CVD window.
//
// One order = all fills of one side on one exchange within 30 ms (a market order that sweeps the book arrives
// as several prints). "Big" is measured against that exchange's own orders: 10 BTC is huge on Coinbase spot and
// ordinary on Binance futures, so each exchange has its own threshold (a high percentile of its recent orders).
// On the price pane: filled circle = spot, ring = futures; green = bought, purple = sold; size grows with the order.
// Whales get a label; a tape on the right lists them. Hyperliquid whales also show the taker's position and leverage.

import type {
  IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time,
} from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { hlPosition, type HlPosition, type Trade } from "./feeds";

export type Strength = "off" | "low" | "medium" | "strong";
const LEVELS: Record<Exclude<Strength, "off">, [number, number]> = { // [big, whale] percentiles of the exchange's orders
  low: [0.99, 0.999], medium: [0.995, 0.9995], strong: [0.998, 0.9998],
};
const FLOOR_USD = 20_000;   // never smaller than this, whatever the exchange
const KEEP = 4000;          // recent orders per exchange for its threshold
const WARM = 300;           // orders needed before an exchange's threshold is trusted
const KEEP_MS = 3 * 86_400_000;

export interface Big {
  t: number; src: string; spot: boolean; buy: boolean; q: number; p: number; usd: number; whale: boolean;
  who?: string; pos?: HlPosition | null;
}
interface Group { buy: boolean; t0: number; t: number; q: number; usd: number; who?: string }

export const CODE: Record<string, string> = { bnf: "BN", bns: "BN spot", byf: "BY", bys: "BY spot", okf: "OKX", oks: "OKX spot", cb: "CB", hl: "HL" };
const BUY = "102,228,102", SELL = "185,150,217";

export const fmtUsd = (v: number) => "$" + (v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : (v / 1e3).toFixed(0) + "K");
const fmtQ = (v: number) => v >= 1e4 ? (v / 1e3).toFixed(1) + "K" : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);

const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } },
};

class Venue {
  recent: number[] = [];      // notional of recent orders, a ring
  at = 0;
  q: [number, number] | null; // [big, whale] thresholds in USD
  pending: Group | null = null;
  sinceSort = 0;
  constructor(public id: string, public spot: boolean, saved: [number, number] | null) { this.q = saved; }
  push(usd: number, lv: [number, number]) {
    if (this.recent.length < KEEP) this.recent.push(usd); else { this.recent[this.at] = usd; this.at = (this.at + 1) % KEEP; }
    if (++this.sinceSort >= 200 || (!this.q && this.recent.length >= WARM)) {
      this.sinceSort = 0;
      if (this.recent.length >= WARM) {
        const s = [...this.recent].sort((a, b) => a - b);
        const at = (f: number) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
        this.q = [at(lv[0]), at(lv[1])];
      }
    }
  }
}

export class BigTrades {
  strength: Strength;
  labels: boolean;
  list: Big[] = [];
  private venues = new Map<string, Venue>();
  private symbol = "";
  private coin = "";
  private timer = 0;
  onChange: () => void = () => {};

  constructor() {
    this.strength = store.get("tfc-cvd-big", "medium" as Strength);
    this.labels = store.get("tfc-cvd-big-labels", true);
    this.timer = window.setInterval(() => this.flushOld(), 100);
  }

  setSymbol(symbol: string, coin: string) {
    this.save();
    this.symbol = symbol; this.coin = coin;
    this.venues.clear();
    const old = Date.now() - KEEP_MS;
    this.list = store.get<Big[]>(`tfc-cvd-bigs-${symbol}`, []).filter((b) => b.t >= old);
  }

  setStrength(s: Strength) {
    this.strength = s; store.set("tfc-cvd-big", s);
    for (const v of this.venues.values()) { v.q = null; v.sinceSort = 1e9; } // thresholds come again from the recent orders
    this.onChange();
  }

  private venue(id: string, spot: boolean) {
    let v = this.venues.get(id);
    if (!v) {
      v = new Venue(id, spot, store.get<[number, number] | null>(`tfc-cvd-q-${this.symbol}-${id}-${this.strength}`, null));
      this.venues.set(id, v);
    }
    return v;
  }

  feed(id: string, spot: boolean, trades: Trade[]) {
    if (this.strength === "off") return;
    const v = this.venue(id, spot);
    for (const t of trades) {
      const usd = t.q * t.p;
      if (!(usd > 0)) continue;
      const g = v.pending;
      if (g && g.buy === t.buy && t.t - g.t0 <= 30) { g.q += t.q; g.usd += usd; g.t = t.t; g.who ??= t.who; continue; }
      if (g) this.close(v);
      v.pending = { buy: t.buy, t0: t.t, t: t.t, q: t.q, usd, who: t.who };
    }
  }

  private flushOld() {
    const now = Date.now();
    for (const v of this.venues.values()) if (v.pending && now - v.pending.t0 > 150) this.close(v);
  }

  private close(v: Venue) {
    const g = v.pending!;
    v.pending = null;
    if (this.strength === "off") return;
    v.push(g.usd, LEVELS[this.strength]);
    if (!v.q || g.usd < Math.max(FLOOR_USD, v.q[0])) return;
    const b: Big = { t: g.t0, src: v.id, spot: v.spot, buy: g.buy, q: g.q, p: g.usd / g.q, usd: g.usd, whale: g.usd >= Math.max(FLOOR_USD * 5, v.q[1]) };
    if (v.id === "hl" && g.who) b.who = g.who;
    this.list.push(b);
    if (this.list.length > 3000) this.list.splice(0, this.list.length - 3000);
    if (b.whale && b.who) {
      hlPosition(b.who, this.coin).then((p) => { b.pos = p; this.onChange(); }).catch(() => { b.pos = null; });
    }
    this.onChange();
  }

  save() {
    if (!this.symbol) return;
    const old = Date.now() - KEEP_MS;
    store.set(`tfc-cvd-bigs-${this.symbol}`, this.list.filter((b) => b.t >= old));
    if (this.strength !== "off") for (const v of this.venues.values()) if (v.q) store.set(`tfc-cvd-q-${this.symbol}-${v.id}-${this.strength}`, v.q);
  }

  /** Largest order of each exchange's threshold, for the menu: "BN ≥ $240K". */
  thresholds(): string {
    return [...this.venues.values()].filter((v) => v.q).map((v) => `${CODE[v.id]} ≥ ${fmtUsd(Math.max(FLOOR_USD, v.q![0]))}`).join(" · ");
  }

  destroy() { window.clearInterval(this.timer); }
}

// ------------------------------------------------------------------ drawing on the price pane
export class BigPrimitive implements ISeriesPrimitive<Time> {
  private view: BigView;
  constructor(public big: BigTrades, public chart: IChartApi, public series: ISeriesApi<SeriesType, Time>,
    public timeOf: (ms: number) => Time) {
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
        if (p.big.strength === "off") return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const ts = p.chart.timeScale();
          const range = ts.getVisibleRange();
          if (!range) return;
          const from = Number(range.from), to = Number(range.to);
          const items = p.big.list;
          // the smallest bubbles first, so the biggest stay on top
          const vis: [number, number, Big][] = [];
          for (const b of items) {
            const t = Number(p.timeOf(b.t));
            if (t < from - 3600 || t > to + 3600) continue;
            const x = ts.timeToCoordinate(p.timeOf(b.t));
            const y = p.series.priceToCoordinate(b.p);
            if (x === null || y === null || x < -30 || x > mediaSize.width + 30) continue;
            vis.push([x, y, b]);
          }
          vis.sort((a, b) => a[2].usd - b[2].usd);
          const top = vis.length ? vis[vis.length - 1][2].usd : 1;
          ctx.font = "600 11px Onest, Inter, system-ui, sans-serif";
          ctx.textBaseline = "middle";
          for (const [x, y, b] of vis) {
            const r = Math.max(3.5, Math.min(26, 26 * Math.sqrt(b.usd / top)));
            const c = b.buy ? BUY : SELL;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            if (b.spot) {
              ctx.fillStyle = `rgba(${c},${b.whale ? 0.75 : 0.45})`; ctx.fill();
              ctx.lineWidth = 1; ctx.strokeStyle = `rgba(${c},0.95)`; ctx.stroke();
            } else {
              ctx.fillStyle = `rgba(${c},0.10)`; ctx.fill();
              ctx.lineWidth = b.whale ? 2.5 : 1.6; ctx.strokeStyle = `rgba(${c},${b.whale ? 1 : 0.85})`; ctx.stroke();
            }
            if (b.whale && p.big.labels) {
              const txt = `${CODE[b.src]} ${fmtUsd(b.usd)}`;
              const w = ctx.measureText(txt).width;
              const lx = x + r + 4 + w + 4 > mediaSize.width ? x - r - 4 - w : x + r + 4; // left of the bubble near the edge
              ctx.fillStyle = "rgba(20,20,20,0.8)";
              ctx.fillRect(lx - 2, y - 8, w + 4, 16);
              ctx.fillStyle = `rgb(${c})`;
              ctx.fillText(txt, lx, y);
            }
          }
        });
      },
    };
  }
}

// ------------------------------------------------------------------ the tape
export function tapeHtml(list: Big[], coin: string, fmtTime: (ms: number) => string): string {
  const rows = list.slice(-60).reverse();
  if (!rows.length) return `<div class="tape-empty">Big orders appear here. Each exchange first needs a few hundred orders to know what "big" means for it.</div>`;
  return rows.map((b) => {
    let pos = "";
    if (b.pos && b.pos.size !== 0) {
      const side = b.pos.size > 0 ? "long" : "short";
      pos = `<div class="tp-pos">${side} ${fmtQ(Math.abs(b.pos.size))} ${coin} · ${b.pos.lev}x ${b.pos.levType === "isolated" ? "isolated" : "cross"}` +
        ` · entry ${b.pos.entry.toLocaleString("en-US")}${b.pos.liq ? ` · liq. ${Math.round(b.pos.liq).toLocaleString("en-US")}` : ""}</div>`;
    } else if (b.pos && b.pos.size === 0) {
      pos = `<div class="tp-pos">position closed by this order</div>`;
    }
    const link = b.who ? ` <a href="https://hypurrscan.io/address/${b.who}" target="_blank" rel="noopener">${b.who.slice(0, 6)}…</a>` : "";
    return `<div class="tp ${b.whale ? "whale" : ""}"><span class="tp-t">${fmtTime(b.t)}</span>` +
      `<span class="tp-x">${CODE[b.src]}</span><b class="${b.buy ? "up" : "down"}">${b.buy ? "BUY" : "SELL"}</b>` +
      `<span class="tp-q">${fmtQ(b.q)}</span><span class="tp-u">${fmtUsd(b.usd)}</span>${link}${pos}</div>`;
  }).join("");
}
