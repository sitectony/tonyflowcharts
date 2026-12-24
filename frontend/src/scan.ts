// "Signals": watches several coins at once for absorption series (scanCalc.ts), sends a message (sound, page, Telegram),
// marks them on the chart and keeps score of what happened after each one.
//
// Needs one open tab. Everything is driven by the arriving 1-minute candles, not by timers: browsers slow timers down
// in tabs in the background. Of several open tabs one does the watching (Web Locks); the others are told.

import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, SeriesType, Time, UTCTimestamp } from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { REST, WS_MARKET, get } from "./web/binance";
import { HOLD, detect, follow, tally, type Min, type Signal, type Strength } from "./scanCalc";
import { wallIsoMs } from "./tz";
import { font } from "./cvd/ui";
import { t } from "./i18n";

export const SCAN_COINS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "ZECUSDT", "HYPEUSDT", "LITUSDT", "1000PEPEUSDT"];
const TFS = [1, 5, 15];
interface Prefs { on: boolean; coins: string[]; tf: Record<string, { n: number; s: Strength }>; oi: "up" | "down" | "both"; side: "both" | "long" | "short"; swept: boolean }
const DEFAULT: Prefs = {
  on: false, coins: ["BTCUSDT", "SOLUSDT", "ZECUSDT", "HYPEUSDT"],
  tf: { 1: { n: 2, s: "usual" }, 5: { n: 1, s: "very" }, 15: { n: 0, s: "strong" } }, oi: "up", side: "both", swept: false,
};
/** Messages per coin and day in the 13 months to December 2026 (average of five coins), rising open interest. */
const RATE: Record<string, number> = {
  "1|1|usual|up": 35.56, "1|2|usual|up": 2.78, "1|3|usual|up": 0.27, "1|1|strong|up": 15.94, "1|2|strong|up": 1.21, "1|3|strong|up": 0.12,
  "1|1|very|up": 3.5, "1|2|very|up": 0.16, "1|3|very|up": 0.01, "1|1|usual|down": 34.45, "1|2|usual|down": 2.61, "1|3|usual|down": 0.27,
  "1|1|strong|down": 15.81, "1|2|strong|down": 1.12, "1|3|strong|down": 0.12, "1|1|very|down": 3.52, "1|2|very|down": 0.16, "1|3|very|down": 0.01,
  "5|1|usual|up": 6.79, "5|2|usual|up": 0.49, "5|3|usual|up": 0.05, "5|1|strong|up": 2.98, "5|2|strong|up": 0.21, "5|3|strong|up": 0.02,
  "5|1|very|up": 0.51, "5|2|very|up": 0.02, "5|1|usual|down": 5.76, "5|2|usual|down": 0.37, "5|1|strong|down": 2.53, "5|2|strong|down": 0.14,
  "5|1|very|down": 0.43, "5|2|very|down": 0.02, "15|1|usual|up": 2.34, "15|2|usual|up": 0.12, "15|1|strong|up": 1.08, "15|2|strong|up": 0.05,
  "15|1|very|up": 0.11, "15|1|usual|down": 2.08, "15|2|usual|down": 0.11, "15|1|strong|down": 0.99, "15|2|strong|down": 0.04, "15|1|very|down": 0.13,
};
const M = 60_000, KEEP = 1500, LS = "tfc-scan", LOG = "tfc-scan-log";

const read = <T>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? "null") ?? d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or none */ } };
const loadPrefs = (): Prefs => { const p = read<Partial<Prefs>>(LS, {}); return { ...DEFAULT, ...p, tf: { ...DEFAULT.tf, ...p.tf } }; };
const loadLog = () => read<Signal[]>(LOG, []);
const name = (sym: string) => sym.replace(/USDT$/, "");

class Coin {
  mins: Min[] = [];
  oi = new Map<number, number>();      // at the end of each minute (ms)
  busy: Promise<void> = Promise.resolve();
  constructor(readonly sym: string) {}
  get end() { return this.mins.length ? this.mins[this.mins.length - 1].t + M : 0; }

  /** Candles (and 5-minute open interest) up to now: at the start, and after a pause. */
  async load() {
    const from = this.mins.length ? Math.max(this.end, Date.now() - KEEP * M) : Date.now() - KEEP * M;
    const rows = await get<any[]>("/fapi/v1/klines", { symbol: this.sym, interval: "1m", startTime: from, limit: 1500 }, 10);
    for (const r of rows) if (r[6] < Date.now()) this.add({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5], b: +r[9] });
    const h = await fetch(`${REST}/futures/data/openInterestHist?symbol=${this.sym}&period=5m&limit=30`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
    for (const x of h as any[]) if (!this.oi.has(Number(x.timestamp))) this.oi.set(Number(x.timestamp), Number(x.sumOpenInterest));
  }
  add(x: Min) {
    if (x.t < this.end) return;
    this.mins.push(x);
    if (this.mins.length > KEEP) this.mins.splice(0, this.mins.length - KEEP);
    for (const k of this.oi.keys()) if (k < x.t - 3 * 3_600_000) this.oi.delete(k);
  }
  async readOi(at: number) {
    const x = await get<{ openInterest: string }>("/fapi/v1/openInterest", { symbol: this.sym }, 1);
    if (Date.now() - at < 30_000) this.oi.set(at, Number(x.openInterest)); // (later it is not this minute's value any more)
  }
}

export interface ScanHooks {
  /** Tell the person; `lead` = this tab is the one that also makes the sound and writes to Telegram. */
  notify(text: string, lead: boolean): void;
  symbol(): string;
  open(sym: string, tf: string): void;
  tf(): number;                          // seconds of the chart's candles
  precision(sym: string): number;
}

export function initScan(chart: IChartApi, series: ISeriesApi<SeriesType, Time>[], hooks: ScanHooks) {
  const $ = (id: string) => document.getElementById(id)!;
  const btn = document.getElementById("sig-btn");
  if (!btn) return;
  let prefs = loadPrefs(), log = loadLog(), leader = false, state = "";
  const chan = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("tonyflowcharts-signals");
  const redraw = () => { for (const s of series) s.applyOptions({}); };

  // ---------------------------------------------------------------- watching
  let coins = new Map<string, Coin>(), ws: WebSocket | null = null, heard = 0, retry: number | undefined, round = 0;
  const saveLog = () => { // (a tick "took it" may have come from another tab meanwhile)
    const took = new Map(loadLog().map((g) => [g.id, g.took]));
    for (const g of log) if (took.has(g.id)) g.took = took.get(g.id);
    log = log.slice(-400);
    write(LOG, log);
    chan?.postMessage({ type: "log" });
    show();
  };

  const closed = async (c: Coin, x: Min) => {
    if (c.end && x.t > c.end) await c.load(); // (minutes are missing: the computer slept, or the connection was gone)
    c.add(x);
    let changed = false;
    for (const g of log) if (g.sym === c.sym && !g.end) for (const m of c.mins) if (m.t > g.seen) changed = follow(g, m) || changed;
    const end = x.t + M;
    if (c.end === end) {
      await c.readOi(end).catch(() => { /* no value: nothing to judge this minute by */ });
      for (const tf of TFS) {
        const { n, s } = prefs.tf[tf];
        if (!n) continue;
        for (const od of prefs.oi === "both" ? [1, -1] as const : prefs.oi === "up" ? [1] as const : [-1] as const) {
          const f = detect(c.mins, tf, n, s, od, (ms) => c.oi.get(ms));
          if (!f || (prefs.side !== "both" && f.long !== (prefs.side === "long")) || (prefs.swept && !f.swept)) continue;
          const g: Signal = { ...f, id: `${c.sym}-${tf}-${f.t}-${f.long ? 1 : 0}`, sym: c.sym, best: 0, end: null, seen: f.t - M };
          if (log.some((y) => y.id === g.id)) continue;
          log.push(g);
          changed = true;
          const text = message(g);
          hooks.notify(text, true);
          chan?.postMessage({ type: "signal", text });
        }
      }
    }
    if (changed) saveLog();
  };

  const message = (g: Signal) => {
    const p = (v: number) => v.toFixed(hooks.precision(g.sym)), usd = Math.abs(g.delta), sign = (v: number) => (v >= 0 ? "+" : "−");
    const money = usd >= 1e6 ? `$${(usd / 1e6).toFixed(1)}M` : `$${Math.round(usd / 1e3)}K`;
    const what = g.long ? (g.oi > 0 ? t("new shorts absorbed") : t("selling absorbed, positions closing")) : g.oi > 0 ? t("new longs absorbed") : t("buying absorbed, positions closing");
    return [
      `${g.long ? "🟢" : "🟣"} ${name(g.sym)} ${g.tf}m: ${what}${g.n > 1 ? `, ${t("{n} candles in a row", { n: g.n })}` : ""}`,
      `OI ${sign(g.oi)}${Math.abs(g.oi).toFixed(2)}% · ${t("delta")} ${sign(g.delta)}${money} · ${t("volume")} ×${g.vol.toFixed(1)}`,
      `${t("Price")} ${p(g.price)} · ${g.long ? t("low of the first candle") : t("high of the first candle")} ${p(g.stop)} (${((Math.abs(g.price - g.stop) / g.price) * 100).toFixed(2)}%)`,
      ...(g.swept ? [g.long ? t("After the 12-hour low was taken") : t("After the 12-hour high was taken")] : []),
      `${location.origin}${location.pathname}?symbol=${g.sym}&tf=${g.tf}m&live=1`,
    ].join("\n");
  };

  const start = async () => {
    const me = ++round;
    clearTimeout(retry);
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
    if (!leader || !prefs.on || !prefs.coins.length) { state = ""; show(); return; }
    state = "wait"; show();
    const want = prefs.coins.filter((s) => SCAN_COINS.includes(s));
    coins = new Map(want.map((s) => [s, coins.get(s) ?? new Coin(s)]));
    try {
      for (const c of coins.values()) { await c.load(); if (me !== round) return; }
    } catch (e) {
      state = (e as Error).message; show();
      retry = window.setTimeout(start, 30_000);
      return;
    }
    // signals from before: what happened to them while no tab was open
    for (const g of log) {
      if (g.end) continue;
      const c = coins.get(g.sym);
      if (!c) { if (Date.now() > g.t + HOLD) g.end = "time"; continue; } // (this coin is not watched any more)
      if (c.mins.length && g.seen + M < c.mins[0].t) g.end = "time"; // (too long ago to say: keeps what was seen)
      else for (const m of c.mins) follow(g, m);
    }
    saveLog();
    const sock = ws = new WebSocket(`${WS_MARKET}/${want.map((s) => `${s.toLowerCase()}@kline_1m`).join("/")}`);
    sock.onopen = () => { heard = Date.now(); state = "on"; show(); };
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data), k = (m.data ?? m).k;
      if (!k) return;
      // a silent stretch means the computer slept: candles are missing, read them again
      heard = Date.now();
      const c = coins.get(k.s);
      if (!k.x || !c) return;
      const x: Min = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, b: +k.V };
      c.busy = c.busy.then(() => closed(c, x)).catch(() => { /* Binance did not answer: the next candle tries again */ });
    };
    sock.onclose = () => { if (ws === sock) { state = "wait"; show(); retry = window.setTimeout(start, 3000); } };
  };
  setInterval(() => { if (ws && ws.readyState === 1 && Date.now() - heard > 90_000) start(); }, 30_000);

  const lead = () => { leader = true; log = loadLog(); start(); };
  if (navigator.locks) navigator.locks.request("tfc-scan", () => new Promise<void>(() => { lead(); })).catch(() => { /* not allowed */ });
  else lead();
  if (chan) chan.onmessage = (e) => {
    if (e.data.type === "signal") hooks.notify(e.data.text, false);
    else if (e.data.type === "prefs") { prefs = loadPrefs(); fill(); start(); }
    else if (e.data.type === "took") { log = leader ? log.map((g) => (g.id === e.data.id ? { ...g, took: e.data.took } : g)) : loadLog(); show(); }
    else { if (!leader) log = loadLog(); show(); }
  };

  // ---------------------------------------------------------------- the menu
  const on = $("sig-on") as HTMLInputElement, oi = $("sig-oi") as HTMLSelectElement, side = $("sig-side") as HTMLSelectElement, swept = $("sig-swept") as HTMLInputElement;
  const coinBox = $("sig-coins");
  for (const s of SCAN_COINS) {
    const l = document.createElement("label"), i = document.createElement("input");
    i.type = "checkbox"; i.value = s;
    l.append(i, ` ${name(s).replace("1000", "")}`);
    coinBox.append(l);
  }
  const boxes = [...coinBox.querySelectorAll("input")];
  const nOf = (tf: number) => $(`sig-n${tf}`) as HTMLSelectElement, sOf = (tf: number) => $(`sig-s${tf}`) as HTMLSelectElement;
  const rate = () => {
    let sum = 0;
    for (const tf of TFS) {
      const { n, s } = prefs.tf[tf];
      if (n) sum += (RATE[`${tf}|${n}|${s}|up`] ?? 0) * (prefs.oi !== "down" ? 1 : 0) + (RATE[`${tf}|${n}|${s}|down`] ?? 0) * (prefs.oi !== "up" ? 1 : 0);
    }
    return sum * prefs.coins.length * (prefs.side === "both" ? 1 : 0.5);
  };
  function fill() {
    on.checked = prefs.on; oi.value = prefs.oi; side.value = prefs.side; swept.checked = prefs.swept;
    for (const b of boxes) b.checked = prefs.coins.includes(b.value);
    for (const tf of TFS) { nOf(tf).value = String(prefs.tf[tf].n); sOf(tf).value = prefs.tf[tf].s; }
    show();
  }
  const change = () => {
    const was = prefs.on;
    prefs = {
      on: on.checked, oi: oi.value as Prefs["oi"], side: side.value as Prefs["side"], swept: swept.checked, coins: boxes.filter((b) => b.checked).map((b) => b.value),
      tf: Object.fromEntries(TFS.map((tf) => [tf, { n: Number(nOf(tf).value), s: sOf(tf).value as Strength }])),
    };
    if (!was && prefs.on && "Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => { /* fine */ });
    write(LS, prefs);
    chan?.postMessage({ type: "prefs" });
    start();
    show();
  };
  for (const el of [on, oi, side, swept, ...boxes, ...TFS.flatMap((tf) => [nOf(tf), sOf(tf)])]) el.addEventListener("change", change);
  $("sig-clear").addEventListener("click", () => { if (confirm(t("Delete the list of signals and its score?"))) { log = []; write(LOG, log); chan?.postMessage({ type: "cleared" }); show(); } });

  const list = $("sig-list"), score = $("sig-score");
  function show() {
    btn!.classList.toggle("active", prefs.on);
    const per = rate();
    $("sig-info").textContent = !prefs.on ? t("Off.") : !leader ? t("Another tab is watching.") : state === "on" ? t("Watching {c} coins.", { c: coins.size }) : state === "wait" ? t("Connecting...") : state;
    $("sig-rate").textContent = per ? t("About {n} signals a day with these settings", { n: per < 3 ? per.toFixed(1) : Math.round(per) }) + (prefs.swept ? t(" (fewer: only after a sweep)") : "") + "." : "";
    const line = (label: string, g: Signal[]) => {
      const x = tally(g);
      if (!x.n) return null;
      const d = document.createElement("div");
      d.textContent = `${label}: ${x.n}. ` + x.at.map((a) => `1:${a.k} — ${Math.round(a.share * 100)}% (${a.r >= 0 ? "+" : "−"}${Math.abs(a.r).toFixed(2)}R)`).join(" · ");
      return d;
    };
    score.replaceChildren(...[line(t("All"), log), line(t("Taken by you"), log.filter((g) => g.took))].filter((x) => x !== null));
    list.replaceChildren(...log.slice(-12).reverse().map((g) => {
      const row = document.createElement("div"), go = document.createElement("button"), res = document.createElement("span"), took = document.createElement("label"), box = document.createElement("input");
      const w = wallIsoMs(g.t);
      row.className = "sig-row";
      go.className = "sig-go"; go.style.color = g.long ? "#66e466" : "#b48be0";
      go.textContent = `${w.slice(8, 10)}.${w.slice(5, 7)} ${w.slice(11, 16)} ${g.long ? "▲" : "▼"} ${name(g.sym)} ${g.tf}m ×${g.n}${g.swept ? " ⤴" : ""}`;
      go.title = t("Open this coin");
      go.onclick = () => hooks.open(g.sym, `${g.tf}m`);
      res.textContent = `${g.best.toFixed(1)}R${g.end === "stop" ? " ✕" : g.end ? "" : " …"}`;
      res.title = t("Best move before the stop, in stops. ✕ = the stop was reached, … = still running");
      box.type = "checkbox"; box.checked = !!g.took;
      box.onchange = () => {
        const all = loadLog().map((y) => (y.id === g.id ? { ...y, took: box.checked } : y));
        g.took = box.checked;
        write(LOG, all);
        chan?.postMessage({ type: "took", id: g.id, took: box.checked });
        show();
      };
      took.append(box, ` ${t("took it")}`);
      row.append(go, res, took);
      return row;
    }));
    redraw();
  }
  if (chan) { // (a cleared list: also forget it in the tab that watches)
    chan.addEventListener("message", (e) => { if (e.data.type === "cleared") { log = []; show(); } });
  }

  // ---------------------------------------------------------------- marks on the chart
  for (const s of series) {
    const view: IPrimitivePaneView = { zOrder: () => "top", renderer: (): IPrimitivePaneRenderer => ({
      draw(target: CanvasRenderingTarget2D) {
        const mine = log.filter((g) => g.sym === hooks.symbol());
        if (!mine.length) return;
        const tf = hooks.tf(), ts = chart.timeScale();
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          ctx.font = font(11); ctx.textAlign = "center";
          for (const g of mine) {
            const at = Math.floor((g.t / 1000 - 1) / tf) * tf, x = ts.timeToCoordinate(at as UTCTimestamp), y = s.priceToCoordinate(g.stop);
            if (x === null || y === null || x < 0 || x > mediaSize.width) continue;
            const d = g.long ? 1 : -1;
            ctx.fillStyle = ctx.strokeStyle = g.long ? "#66e466" : "#b48be0";
            ctx.beginPath(); ctx.moveTo(x - 14, y); ctx.lineTo(x + 14, y); ctx.stroke(); // the stop: beyond the first candle
            ctx.beginPath(); ctx.moveTo(x, y + d * 5); ctx.lineTo(x - 5, y + d * 13); ctx.lineTo(x + 5, y + d * 13); ctx.fill();
            ctx.fillText(`×${g.n}`, x, y + (d > 0 ? 25 : -17));
          }
        });
      },
    }) };
    s.attachPrimitive({ paneViews: () => [view], updateAllViews: () => { /* drawn from the current state */ } });
  }
  btn.addEventListener("click", (e) => { e.stopPropagation(); document.querySelector<HTMLButtonElement>('[data-pop="sig-pop"]')?.click(); });
  fill();
}
