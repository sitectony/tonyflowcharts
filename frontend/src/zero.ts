// "Zero prints" on the main chart (TonyFlowCharts), see zeroCalc.ts. A zone runs to the right until the price comes back to it.
// Works where single trades are loaded (live and replay): 1-minute candles do not say who traded at which price.

import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time, UTCTimestamp } from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type { Engine } from "./engine";
import { findZones, pickStep, type Bars, type Dense, type Zone } from "./zeroCalc";
import { t } from "./i18n";

const SHARE = { few: 0.01, medium: 0.04, many: 0.12 } as const;
type Amount = keyof typeof SHARE;
const KEEP = 3000; // candles looked at

export interface ZeroSource { engine: Engine; bars: Bars; tf: number; tick: number; precision: number; symbol: string }

export function initZero(chart: IChartApi, series: ISeriesApi<SeriesType, Time>[], source: () => ZeroSource | null) {
  const box = document.getElementById("zero-on") as HTMLInputElement | null;
  if (!box) return;
  const amount = document.getElementById("zero-amount") as HTMLSelectElement;
  const tested = document.getElementById("zero-tested") as HTMLInputElement;
  const info = document.getElementById("zero-info")!;
  let set: { on: boolean; amount: Amount; tested: boolean } = { on: false, amount: "medium", tested: true };
  try { set = { ...set, ...JSON.parse(localStorage.getItem("tfc-zero") ?? "{}") }; } catch { /* defaults */ }
  if (!(set.amount in SHARE)) set.amount = "medium";
  box.checked = set.on; amount.value = set.amount; tested.checked = set.tested;

  let zones: Zone[] = [], step = 0, stepKey = "", stepOf = 0, last = "";
  const redraw = () => { for (const s of series) s.applyOptions({}); };

  const run = () => {
    const src = set.on ? source() : null;
    if (!src) {
      if (zones.length) { zones = []; redraw(); }
      info.textContent = set.on ? t("Waiting for trades (live or replay).") : "";
      last = "";
      return;
    }
    const { engine, bars, tf, tick } = src;
    const fps = new Map<number, Dense>();
    for (let i = Math.max(0, bars.t.length - KEEP); i < bars.t.length; i++) {
      if (bars.t[i] < engine.base || bars.t[i] + tf > engine.now) continue; // (finished candles only)
      const fp = engine.footprint(bars.t[i], tf, tick);
      if (fp) fps.set(i, fp);
    }
    // the row height is chosen again only when there is much more to choose from, so zones do not jump about
    const key = `${src.symbol}|${tf}|${set.amount}`;
    if (key !== stepKey || fps.size > stepOf * 2) { step = pickStep(bars, fps, tick, SHARE[set.amount]); stepKey = key; stepOf = Math.max(30, fps.size); }
    zones = findZones(bars, fps, step, tick);
    const back = zones.filter((z) => z.test !== null).length;
    info.textContent = t("{n} zones in {c} candles, price came back to {b}. Row {r}.", { n: zones.length, c: fps.size, b: back, r: (step * tick).toFixed(src.precision) });
    const now = zones.map((z) => `${z.t}:${z.lo}:${z.test}`).join();
    if (now !== last) { last = now; redraw(); }
  };

  for (const s of series) {
    const mine: IPrimitivePaneView = { zOrder: () => "bottom", renderer: (): IPrimitivePaneRenderer => ({
      draw(target: CanvasRenderingTarget2D) {
        if (!set.on || !zones.length) return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const ts = chart.timeScale();
          for (const z of zones) {
            if (z.test !== null && !set.tested) continue;
            const y1 = s.priceToCoordinate(z.hi), y2 = s.priceToCoordinate(z.lo);
            if (y1 === null || y2 === null || y2 < 0 || y1 > mediaSize.height) continue;
            const x0 = ts.timeToCoordinate(z.t as UTCTimestamp);
            const x1 = z.test === null ? mediaSize.width : ts.timeToCoordinate(z.test as UTCTimestamp);
            if (x0 === null || x1 === null || x1 < 0 || x0 > mediaSize.width) continue;
            const c = z.up ? "102,230,102" : "176,132,220", open = z.test === null;
            const h = Math.max(2, y2 - y1), w = Math.max(2, x1 - x0);
            ctx.fillStyle = `rgba(${c},${open ? 0.24 : 0.1})`;
            ctx.fillRect(x0, y1, w, h);
            ctx.fillStyle = `rgba(${c},${open ? 0.9 : 0.35})`;
            ctx.fillRect(x0, z.up ? y1 : y1 + h - 1, w, 1); // the edge the price meets first
          }
        });
      },
    }) };
    const p: ISeriesPrimitive<Time> = { paneViews: () => [mine], updateAllViews: () => { /* drawn from the current state */ } };
    s.attachPrimitive(p);
  }

  const change = () => {
    set = { on: box.checked, amount: amount.value as Amount, tested: tested.checked };
    try { localStorage.setItem("tfc-zero", JSON.stringify(set)); } catch { /* fine */ }
    last = "";
    run();
    redraw();
  };
  for (const el of [box, amount, tested]) el.addEventListener("change", change);
  setInterval(run, 2000);
  run();
}
