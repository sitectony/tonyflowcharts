/**
 * Indicator panes under the price chart: buy/sell volume, delta, CVD.
 * Each pane can be switched on/off; the set of visible panes is kept in the URL.
 */
import {
  CandlestickSeries, HistogramSeries, type WhitespaceData,
  type CandlestickData, type HistogramData, type IChartApi, type ISeriesApi, type UTCTimestamp,
  type AutoscaleInfo,
} from "lightweight-charts";
import { ui, withRoom } from "./ui";
import { getOi, type Candles } from "./api";

export type PaneId = "vol" | "delta" | "cvd" | "oi";
export const PANE_IDS: PaneId[] = ["vol", "delta", "cvd", "oi"];
export const PANE_NAMES: Record<PaneId, string> = { vol: "Volume", delta: "Delta", cvd: "CVD", oi: "Open Interest" };

/** What the open interest pane needs to know about the chart (set by main before setData). */
export interface OiContext { symbol: string; tf: number; binance: boolean; until?: number }
const OI_REFRESH_MS = 10_000;

const C = {
  buy: "rgba(102, 228, 102, 0.85)",
  sell: "rgba(160, 123, 193, 0.85)",
  up: "#66e466",
  down: "#a07bc1",
};

export const fmtVol = (v: number) => {
  const a = Math.abs(v);
  const s = a >= 1e6 ? (a / 1e6).toFixed(2) + "M" : a >= 1e3 ? (a / 1e3).toFixed(2) + "K" : a >= 100 ? a.toFixed(1) : a.toFixed(3);
  return (v < 0 ? "-" : "") + s;
};
const volumeFormat = { type: "custom" as const, formatter: fmtVol, minMove: 0.001 };

interface PaneSeries {
  id: PaneId;
  series: ISeriesApi<"Histogram" | "Candlestick">[];
  label: HTMLDivElement;
}

/** Room at the top of a pane for its legend line (it grows with the text size). */
/** Room above for the pane's legend, and a little above and below so the price labels at the pane's edges are not cut. */
const room = (base: () => AutoscaleInfo | null) => withRoom(base(), Math.round(6 * ui.ts), Math.round(9 * ui.ts)) as AutoscaleInfo | null;

export class IndicatorPanes {
  private active: PaneSeries[] = [];
  private data: Candles | null = null;
  private resizeObs = new ResizeObserver(() => this.layoutLabels());
  /** open interest: chart context, points (t seconds ascending), value per candle */
  oiContext: OiContext | null = null;
  private oiT: number[] = [];
  private oiV: number[] = [];
  /** open interest candles: open, high, low, close per chart candle (NaN = no data) */
  private oiO: number[] = [];
  private oiH: number[] = [];
  private oiL: number[] = [];
  private oiC: number[] = [];
  private oiNote: string | null = null;
  private oiKey = "";
  private oiFetched = 0;
  private oiLoading = false;

  constructor(private chart: IChartApi, private host: HTMLElement) {
    this.resizeObs.observe(host);
  }

  /** (Re)create the panes in the given order. Pane 0 is the price chart. */
  setPanes(ids: PaneId[]) {
    for (const p of this.active) {
      for (const s of p.series) this.chart.removeSeries(s);
      p.label.remove();
    }
    this.active = [];
    while (this.chart.panes().length > 1) this.chart.removePane(this.chart.panes().length - 1);

    ids.forEach((id, k) => {
      const paneIndex = k + 1;
      const series: PaneSeries["series"] = [];
      if (id === "vol") {
        // "stacked" look: total volume in sell colour, buy volume drawn on top from zero
        series.push(this.chart.addSeries(HistogramSeries, { color: C.sell, priceFormat: volumeFormat, priceLineVisible: false, lastValueVisible: false, autoscaleInfoProvider: room }, paneIndex));
        series.push(this.chart.addSeries(HistogramSeries, { color: C.buy, priceFormat: volumeFormat, priceLineVisible: false, lastValueVisible: false, autoscaleInfoProvider: room }, paneIndex));
      } else if (id === "delta") {
        series.push(this.chart.addSeries(HistogramSeries, { priceFormat: volumeFormat, priceLineVisible: false, lastValueVisible: false, autoscaleInfoProvider: room }, paneIndex));
      } else if (id === "oi") {
        series.push(this.chart.addSeries(CandlestickSeries, {
          autoscaleInfoProvider: room,
          upColor: C.up, downColor: C.down, borderUpColor: C.up, borderDownColor: C.down,
          wickUpColor: C.up, wickDownColor: C.down, priceFormat: volumeFormat, priceLineVisible: false,
        }, paneIndex));
      } else {
        series.push(this.chart.addSeries(CandlestickSeries, {
          autoscaleInfoProvider: room,
          upColor: C.up, downColor: C.down, borderUpColor: C.up, borderDownColor: C.down,
          wickUpColor: C.up, wickDownColor: C.down, priceFormat: volumeFormat, priceLineVisible: false,
        }, paneIndex));
      }
      const label = document.createElement("div");
      label.className = "legend pane-legend";
      this.host.appendChild(label);
      this.active.push({ id, series, label });
    });

    const panes = this.chart.panes();
    panes[0]?.setStretchFactor(3);
    for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(1);
    for (const p of panes) {
      const el = p.getHTMLElement();
      if (el) this.resizeObs.observe(el);
    }
    if (this.data) this.setData(this.data);
    requestAnimationFrame(() => this.layoutLabels());
  }

  setData(c: Candles) {
    this.data = c;
    const n = c.t.length;
    for (const p of this.active) {
      if (p.id === "vol") {
        const total: HistogramData<UTCTimestamp>[] = new Array(n);
        const buy: HistogramData<UTCTimestamp>[] = new Array(n);
        for (let i = 0; i < n; i++) {
          const time = c.t[i] as UTCTimestamp;
          total[i] = { time, value: c.v[i] };
          buy[i] = { time, value: c.bv[i] };
        }
        p.series[0].setData(total);
        p.series[1].setData(buy);
      } else if (p.id === "delta") {
        const d: HistogramData<UTCTimestamp>[] = new Array(n);
        for (let i = 0; i < n; i++) {
          const value = c.bv[i] - c.sv[i];
          d[i] = { time: c.t[i] as UTCTimestamp, value, color: value >= 0 ? C.buy : C.sell };
        }
        p.series[0].setData(d);
      } else if (p.id === "oi") {
        this.oiMap(0);
        (p.series[0] as ISeriesApi<"Candlestick">).setData(this.oiData(0));
        this.oiLoad(true);
      } else {
        const d: CandlestickData<UTCTimestamp>[] = new Array(n);
        for (let i = 0; i < n; i++) {
          d[i] = { time: c.t[i] as UTCTimestamp, open: c.cvd_o[i], high: c.cvd_h[i], low: c.cvd_l[i], close: c.cvd_c[i] };
        }
        p.series[0].setData(d);
      }
    }
    this.updateLegends(n - 1);
  }

  /** Candles from index i0 on changed or were added (replay / live). */
  updateFrom(i0: number) {
    const c = this.data;
    if (!c) return;
    for (const p of this.active) {
      for (let i = i0; i < c.t.length; i++) {
        const time = c.t[i] as UTCTimestamp;
        if (p.id === "vol") {
          p.series[0].update({ time, value: c.v[i] });
          p.series[1].update({ time, value: c.bv[i] });
        } else if (p.id === "delta") {
          const value = c.bv[i] - c.sv[i];
          p.series[0].update({ time, value, color: value >= 0 ? C.buy : C.sell });
        } else if (p.id === "oi") {
          if (i === i0) this.oiMap(i0);
          if (Number.isFinite(this.oiC[i])) {
            (p.series[0] as ISeriesApi<"Candlestick">).update({ time, open: this.oiO[i], high: this.oiH[i], low: this.oiL[i], close: this.oiC[i] });
          }
        } else {
          p.series[0].update({ time, open: c.cvd_o[i], high: c.cvd_h[i], low: c.cvd_l[i], close: c.cvd_c[i] });
        }
      }
    }
  }

  /** Values for candle index i (crosshair position, or the last bar). */
  updateLegends(i: number) {
    const c = this.data;
    for (const p of this.active) {
      if (!c || i < 0 || i >= c.t.length) { p.label.innerHTML = ""; continue; }
      const name = `<span class="pane-name">${PANE_NAMES[p.id]}</span>`;
      if (p.id === "vol") {
        const buyPct = c.v[i] > 0 ? Math.round((c.bv[i] / c.v[i]) * 100) : 0;
        p.label.innerHTML = `${name}<span>Total <b>${fmtVol(c.v[i])}</b></span>` +
          `<span>Buy <b class="up">${fmtVol(c.bv[i])}</b></span>` +
          `<span>Sell <b class="down">${fmtVol(c.sv[i])}</b></span>` +
          `<span>Buy% <b>${buyPct}%</b></span>`;
      } else if (p.id === "delta") {
        const d = c.bv[i] - c.sv[i];
        p.label.innerHTML = `${name}<span><b class="${d >= 0 ? "up" : "down"}">${d >= 0 ? "+" : ""}${fmtVol(d)}</b></span>`;
      } else if (p.id === "oi") {
        if (!Number.isFinite(this.oiC[i])) {
          p.label.innerHTML = `${name}<span class="muted">${this.oiNote ?? (this.oiLoading ? "loading…" : "no data")}</span>`;
        } else {
          const o = this.oiO[i], cl = this.oiC[i], d = cl - o, cls = d >= 0 ? "up" : "down";
          p.label.innerHTML = `${name}<span>O <b class="${cls}">${fmtVol(o)}</b></span>` +
            `<span>H <b class="${cls}">${fmtVol(this.oiH[i])}</b></span>` +
            `<span>L <b class="${cls}">${fmtVol(this.oiL[i])}</b></span>` +
            `<span>C <b class="${cls}">${fmtVol(cl)}</b></span>` +
            `<span>Δ <b class="${cls}">${d >= 0 ? "+" : ""}${fmtVol(d)}</b></span>`;
        }
      } else {
        const cls = c.cvd_c[i] >= c.cvd_o[i] ? "up" : "down";
        p.label.innerHTML = `${name}<span>O <b class="${cls}">${fmtVol(c.cvd_o[i])}</b></span>` +
          `<span>H <b class="${cls}">${fmtVol(c.cvd_h[i])}</b></span>` +
          `<span>L <b class="${cls}">${fmtVol(c.cvd_l[i])}</b></span>` +
          `<span>C <b class="${cls}">${fmtVol(c.cvd_c[i])}</b></span>`;
      }
    }
  }

  // ------------------------------------------------------------ open interest

  /** Open interest candles from index i0 on: open = the value at the candle's start (the last point before it),
   * high / low = the extremes of the points inside the candle, close = the last point up to its end. */
  private oiMap(i0: number) {
    const c = this.data, ctx = this.oiContext;
    if (!c) return;
    const tf = ctx?.tf ?? 60, T = this.oiT, V = this.oiV, n = c.t.length;
    for (const a of [this.oiO, this.oiH, this.oiL, this.oiC]) a.length = n;
    // k = index of the last point at or before the start of candle i0
    let lo = 0, hi = T.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (T[m] <= c.t[i0]) lo = m + 1; else hi = m; }
    let k = lo - 1;
    const gap = Math.max(3600, tf * 2);
    for (let i = i0; i < n; i++) {
      const start = c.t[i], end = start + tf;
      let o = k >= 0 && start - T[k] < gap ? V[k] : NaN;
      let h = o, l = o, cl = o;
      while (k + 1 < T.length && T[k + 1] <= end) {
        k++;
        const v = V[k];
        if (!Number.isFinite(o)) { o = h = l = v; }
        if (v > h) h = v;
        if (v < l) l = v;
        cl = v;
      }
      this.oiO[i] = o; this.oiH[i] = h; this.oiL[i] = l; this.oiC[i] = cl;
    }
  }

  private oiData(i0: number): (CandlestickData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] {
    const c = this.data!;
    const out: (CandlestickData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] = [];
    for (let i = i0; i < c.t.length; i++) {
      const time = c.t[i] as UTCTimestamp;
      out.push(Number.isFinite(this.oiC[i]) ? { time, open: this.oiO[i], high: this.oiH[i], low: this.oiL[i], close: this.oiC[i] } : { time });
    }
    return out;
  }

  /** Fetch the open interest for the candles on the chart (full = new chart; otherwise only when due, for live). */
  private async oiLoad(full: boolean) {
    const c = this.data, ctx = this.oiContext;
    if (!c || !c.t.length || !ctx) return;
    if (!ctx.binance) { this.oiT = []; this.oiV = []; this.oiNote = "only for Binance symbols"; this.oiMap(0); this.updateLegends(c.t.length - 1); return; }
    const key = `${ctx.symbol}|${ctx.tf}|${c.t[0]}`;
    if (!full && (this.oiLoading || Date.now() - this.oiFetched < OI_REFRESH_MS)) return;
    if (key !== this.oiKey) { this.oiT = []; this.oiV = []; this.oiNote = null; }
    this.oiKey = key;
    this.oiLoading = true;
    this.oiFetched = Date.now();
    try {
      const from = full || !this.oiT.length ? c.t[0] : this.oiT[this.oiT.length - 1] - 3600;
      const r = await getOi(ctx.symbol, from, Math.max(c.t[c.t.length - 1] + ctx.tf, ctx.until ?? 0), ctx.tf);
      if (key !== this.oiKey) return; // the chart changed meanwhile
      if (full || !this.oiT.length) { this.oiT = r.t; this.oiV = r.oi; }
      else { // the answer replaces what was there from `from` on (history points may give way to live samples)
        let k = this.oiT.length;
        while (k > 0 && this.oiT[k - 1] >= from) k--;
        this.oiT = this.oiT.slice(0, k).concat(r.t.filter((t) => t >= from));
        this.oiV = this.oiV.slice(0, k).concat(r.oi.filter((_, i) => r.t[i] >= from));
      }
      this.oiNote = r.note ?? null;
    } catch (e) {
      this.oiNote = `open interest: ${(e as Error).message}`;
    } finally {
      this.oiLoading = false;
    }
    const p = this.active.find((x) => x.id === "oi");
    if (!p || !this.data) return;
    this.oiMap(0);
    (p.series[0] as ISeriesApi<"Candlestick">).setData(this.oiData(0));
    this.updateLegends(this.data.t.length - 1);
  }

  /** Called regularly in live mode: fetch new open interest points when due. */
  liveTick() {
    if (this.active.some((p) => p.id === "oi")) this.oiLoad(false);
  }

  /** Put each label in the top-left corner of its pane. */
  private layoutLabels() {
    const panes = this.chart.panes();
    const top0 = this.host.getBoundingClientRect().top;
    this.active.forEach((p, k) => {
      const el = panes[k + 1]?.getHTMLElement();
      if (!el) return;
      p.label.style.top = `${el.getBoundingClientRect().top - top0 + 4}px`;
    });
  }
}
