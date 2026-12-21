// Multi-day levels on the main chart (TonyFlowCharts): yesterday's high and low, last week's and last month's,
// and where today and this week opened. Losing streaks often come from seeing only today's session: a break of the
// session high looks like strength when it is a sweep into last week's high.
// From Binance's daily, weekly and monthly candles (UTC).

import { LineStyle, type IPriceLine, type ISeriesApi, type SeriesType } from "lightweight-charts";
import { REST } from "./web/binance";
import { t } from "./i18n";

type K = [number, number, number, number, number]; // open time, open, high, low, close
async function klines(symbol: string, interval: string, limit: number): Promise<K[]> {
  const r = await fetch(`${REST}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
  if (!r.ok) return [];
  return (await r.json()).map((k: string[]) => [Number(k[0]), Number(k[1]), Number(k[2]), Number(k[3]), Number(k[4])]);
}

export function initLevels(series: ISeriesApi<SeriesType>[], symbol: () => string) {
  const btn = document.getElementById("levels-btn");
  if (!btn) return;
  let on = true;
  try { on = localStorage.getItem("tfc-levels") !== "0"; } catch { /* default on */ }
  let lines: [ISeriesApi<SeriesType>, IPriceLine][] = [];
  let loadedFor = "";
  const clear = () => { for (const [s, l] of lines) { try { s.removePriceLine(l); } catch { /* gone */ } } lines = []; };
  const load = async () => {
    const sym = symbol();
    if (!on || !sym || !/USDT$/.test(sym)) { clear(); return; }
    try {
      const [d, w, m] = await Promise.all([klines(sym, "1d", 2), klines(sym, "1w", 2), klines(sym, "1M", 2)]);
      if (sym !== symbol() || !on) return;
      clear();
      const add = (price: number | undefined, title: string, color: string, style: LineStyle) => {
        if (!price) return;
        for (const s of series) lines.push([s, s.createPriceLine({ price, title, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true })]);
      };
      const GOLD = "#d9a441", TEAL = "#4fc3c7", LILAC = "#b996d9";
      if (d.length >= 2) { add(d[0][2], "PDH", GOLD, LineStyle.Dashed); add(d[0][3], "PDL", GOLD, LineStyle.Dashed); add(d[1][1], t("D open"), GOLD, LineStyle.Dotted); }
      if (w.length >= 2) { add(w[0][2], "PWH", TEAL, LineStyle.Dashed); add(w[0][3], "PWL", TEAL, LineStyle.Dashed); add(w[1][1], t("W open"), TEAL, LineStyle.Dotted); }
      if (m.length >= 2) { add(m[0][2], "PMH", LILAC, LineStyle.Dashed); add(m[0][3], "PML", LILAC, LineStyle.Dashed); }
      loadedFor = sym;
    } catch { /* no network: try again later */ }
  };
  const show = () => { btn.classList.toggle("active", on); if (on) load(); else clear(); };
  btn.addEventListener("click", () => { on = !on; try { localStorage.setItem("tfc-levels", on ? "1" : "0"); } catch { /* fine */ } show(); });
  document.getElementById("symbol")?.addEventListener("change", () => setTimeout(load, 300));
  setInterval(() => { if (on) load(); }, 10 * 60_000);
  // the symbol list fills in after start: wait for it
  const first = setInterval(() => { if (symbol()) { clearInterval(first); show(); } }, 500);
  void loadedFor;
}
