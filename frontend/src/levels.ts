// Levels on the main chart (TonyFlowCharts): last day's, week's and month's high and low, the last US session's high,
// low, POC and value area, the night's. Losing streaks often come from seeing only today's session: a break of the
// session high looks like strength when it is a sweep into last week's high.
// Which groups are shown is chosen in the menu next to the button; how they are worked out is in levelsCalc.ts.

import { LineStyle, type IPriceLine, type ISeriesApi, type SeriesType } from "lightweight-charts";
import { get } from "./web/binance";
import { cmeLevels, lastCash, merge, nightLevels, sessionLevels, type Bar, type Group, type Level } from "./levelsCalc";
import { t } from "./i18n";

export const NASDAQ = "QQQUSDT";
const ON: Record<Group, boolean> = { day: true, week: true, month: true, us: true, va: false, night: false, asia: false };
const COLOR: Record<Group, string> = {
  day: "#d9a441", week: "#4fc3c7", month: "#b996d9", us: "#e8e8e8", va: "#8f9aa8", night: "#6f9be8", asia: "#6f9be8",
};

async function klines(symbol: string, interval: string, limit: number, more: Record<string, number> = {}): Promise<Bar[]> {
  const w = limit > 1000 ? 10 : limit > 500 ? 5 : limit >= 100 ? 2 : 1;
  const r = await get<string[][]>("/fapi/v1/klines", { symbol, interval, limit, ...more }, w, true);
  return r.map((k) => ({ t: Number(k[0]), o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]), v: Number(k[5]) }));
}
const read = <T>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* fine */ } };

export function initLevels(series: ISeriesApi<SeriesType>[], symbol: () => string, spec: () => { tick: number; precision: number } | undefined) {
  const btn = document.getElementById("levels-btn");
  const pop = document.getElementById("levels-pop");
  if (!btn || !pop) return;
  let on = read<unknown>("tfc-levels", 1) !== 0;
  const groups: Record<Group, boolean> = { ...ON, ...read<Partial<Record<Group, boolean>>>("tfc-levels-groups", {}) };
  // NQ points per 1.00 of QQQ, from the NQ price typed in by hand
  let nq = read<{ k: number; at: number } | null>("tfc-nq", null);
  let lines: [ISeriesApi<SeriesType>, IPriceLine][] = [];
  let levels: Level[] = [];
  let turn = 0;

  const inNq = (p: number) => (nq && symbol() === NASDAQ ? Math.round(p * nq.k * 4) / 4 : null);
  const list = document.getElementById("levels-list")!;
  const nqBox = document.getElementById("levels-nq")!;
  const nqInfo = document.getElementById("levels-nq-info")!;

  const clear = () => { for (const [s, l] of lines) { try { s.removePriceLine(l); } catch { /* gone */ } } lines = []; };
  const draw = () => {
    clear();
    const shown = on ? merge(levels.filter((l) => groups[l.group])) : [];
    for (const l of shown) {
      const n = inNq(l.price);
      const title = l.names.map((x) => t(x)).join(" · ") + (n ? `  NQ ${n.toFixed(0)}` : "");
      for (const s of series) lines.push([s, s.createPriceLine({
        price: l.price, title, color: COLOR[l.group], lineWidth: 1, axisLabelVisible: true,
        lineStyle: l.open ? LineStyle.Dotted : l.names.includes("US POC") ? LineStyle.Solid : LineStyle.Dashed,
      })]);
    }
    const dp = spec()?.precision ?? 2;
    list.replaceChildren(...[...shown].sort((a, b) => b.price - a.price).map((l) => {
      const row = document.createElement("div");
      row.className = "row";
      const n = inNq(l.price);
      const name = document.createElement("span"), price = document.createElement("b");
      name.textContent = l.names.map((x) => t(x)).join(" · "); name.style.color = COLOR[l.group];
      price.textContent = n ? `${l.price.toFixed(dp)}  →  NQ ${n.toFixed(2)}` : l.price.toFixed(dp);
      row.append(name, price);
      return row;
    }));
    nqBox.classList.toggle("hidden", symbol() !== NASDAQ);
    nqInfo.textContent = nq ? t("Set {h} h ago. Set it again once a day and when the contract rolls.", { h: Math.floor((Date.now() - nq.at) / 3_600_000) })
      : t("Type the NQ price you see now: every level then also shows its NQ price.");
  };

  const load = async () => {
    const sym = symbol(), me = ++turn;
    if (!on || !sym || !/USDT$/.test(sym)) { levels = []; draw(); return; }
    const cme = sym === NASDAQ, now = Date.now(), cash = lastCash(now, cme);
    const safe = (p: Promise<Level[]>) => p.catch(() => null); // one part failing does not take the others along
    const parts = await Promise.all([
      safe(cme ? klines(sym, "1h", 1500).then((b) => cmeLevels(b, now)) : utcLevels(sym)),
      safe(cash ? klines(sym, "1m", 400, { startTime: cash[0], endTime: cash[1] - 1 }).then((b) => sessionLevels(b, spec()?.tick ?? 0.01)) : Promise.resolve([])),
      safe(klines(sym, "5m", 1500).then((b) => nightLevels(b, now, cme))),
    ]);
    if (me !== turn || sym !== symbol()) return;
    if (parts.every((p) => p === null)) return; // no network: keep what is there, try again later
    levels = parts.flatMap((p) => p ?? []);
    draw();
  };
  const utcLevels = async (sym: string): Promise<Level[]> => {
    const [m, w, d] = await Promise.all([klines(sym, "1M", 2), klines(sym, "1w", 2), klines(sym, "1d", 2)]);
    const out: Level[] = [];
    const add = (b: Bar[], high: string, low: string, open: string, group: Group) => {
      if (b.length < 2) return;
      out.push({ price: b[0].h, name: high, group }, { price: b[0].l, name: low, group });
      if (open) out.push({ price: b[1].o, name: open, group, open: true });
    };
    add(m, "PMH", "PML", "", "month"); add(w, "PWH", "PWL", "W open", "week"); add(d, "PDH", "PDL", "D open", "day");
    return out;
  };

  const show = () => { btn.classList.toggle("active", on); load(); };
  btn.addEventListener("click", () => { on = !on; write("tfc-levels", on ? 1 : 0); show(); });
  for (const box of pop.querySelectorAll<HTMLInputElement>("input[data-g]")) {
    const g = box.dataset.g as Group;
    box.checked = groups[g];
    box.addEventListener("change", () => { groups[g] = box.checked; write("tfc-levels-groups", groups); draw(); });
  }
  const input = document.getElementById("levels-nq-price") as HTMLInputElement;
  const setNq = async () => {
    const v = Number(input.value.replace(/[\s,]/g, ""));
    if (!(v > 0)) return;
    try {
      const last = (await klines(NASDAQ, "1m", 1))[0]?.c;
      const k = v / last;
      if (!(k > 35 && k < 50)) { nqInfo.textContent = t("This does not look like an NQ price. Check the number."); return; }
      nq = { k, at: Date.now() };
      write("tfc-nq", nq);
      input.value = "";
      draw();
    } catch { nqInfo.textContent = t("No answer from Binance. Try again."); }
  };
  document.getElementById("levels-nq-set")!.addEventListener("click", setNq);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") setNq(); });
  document.getElementById("symbol")?.addEventListener("change", () => { levels = []; draw(); setTimeout(load, 300); });
  setInterval(() => { if (on) load(); }, 5 * 60_000);
  // the symbol list fills in after start: wait for it
  const first = setInterval(() => { if (symbol()) { clearInterval(first); show(); } }, 500);
}
