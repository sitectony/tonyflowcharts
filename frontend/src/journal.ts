// Trade journal (TonyFlowCharts): each trade with a picture of the chart, the setup, the plan (entry, stop, target),
// the result in R and a note on how you felt; then the numbers: win rate, average R, by setup.
// Kept in this browser (IndexedDB). A screenshot from DeepCharts or anywhere can be pasted (Ctrl+V) or added as a file.

import type { IChartApi } from "lightweight-charts";
import { t } from "./i18n";
import { REST } from "./web/binance";

export interface Trade {
  id: number; time: number; symbol: string; side: "long" | "short";
  entry: number | null; stop: number | null; target: number | null; exit: number | null;
  r: number | null;            // result in R: from exit, or typed in
  setup: string; mood: string; note: string;
  img: string | null;          // a JPEG as a data URL
  exitTime?: number;           // when the exit was written in
  mfe?: number | null;         // the most the price went your way during the trade, in R
  after?: number | null;       // how much further it went your way in the 2 hours after the exit, in R
  afterFinal?: boolean;        // (the 2 hours are over: no need to look again)
}

/** From Binance 1-minute candles: the best price for the trade during it, and in the 2 hours after the exit. */
async function afterExit(x: Trade): Promise<boolean> {
  if (x.afterFinal || x.entry === null || x.stop === null || x.exit === null || !x.exitTime || !/USDT$/.test(x.symbol)) return false;
  const risk = Math.abs(x.entry - x.stop);
  if (!risk) return false;
  const end = Math.min(Date.now(), x.exitTime + 2 * 3_600_000);
  try {
    const r = await fetch(`${REST}/fapi/v1/klines?symbol=${x.symbol}&interval=1m&startTime=${x.time - 60_000}&endTime=${end}&limit=1500`);
    if (!r.ok) return false;
    const k: string[][] = await r.json();
    const d = x.side === "long" ? 1 : -1;
    let inTrade = -Infinity, later = -Infinity;
    for (const c of k) {
      const tt = Number(c[0]), best = d > 0 ? Number(c[2]) : Number(c[3]);
      if (tt <= x.exitTime) inTrade = Math.max(inTrade, (d * (best - x.entry)) / risk);
      if (tt + 60_000 > x.exitTime) later = Math.max(later, (d * (best - x.exit)) / risk);
    }
    x.mfe = Number.isFinite(inTrade) ? inTrade : null;
    x.after = Number.isFinite(later) ? Math.max(0, later) : null;
    x.afterFinal = end >= x.exitTime + 2 * 3_600_000;
    return true;
  } catch { return false; }
}

const DB = "tonyflowcharts-journal", ST = "trades";
let opening: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((res) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(ST, { keyPath: "id" });
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    } catch { res(null); }
  });
  return opening;
}
async function all(): Promise<Trade[]> {
  const d = await db(); if (!d) return [];
  return new Promise((res) => { const q = d.transaction(ST).objectStore(ST).getAll(); q.onsuccess = () => res((q.result as Trade[]).sort((a, b) => b.time - a.time)); q.onerror = () => res([]); });
}
async function put(x: Trade) { const d = await db(); if (!d) return; await new Promise<void>((res) => { const tx = d.transaction(ST, "readwrite"); tx.objectStore(ST).put(x); tx.oncomplete = () => res(); tx.onerror = () => res(); }); }
async function del(id: number) { const d = await db(); if (!d) return; await new Promise<void>((res) => { const tx = d.transaction(ST, "readwrite"); tx.objectStore(ST).delete(id); tx.oncomplete = () => res(); tx.onerror = () => res(); }); }

/** R from the plan: how far the exit went from the entry, in stops. */
function rOf(x: Trade): number | null {
  if (x.entry === null || x.stop === null || x.exit === null || x.entry === x.stop) return null;
  const d = x.side === "long" ? 1 : -1;
  return (d * (x.exit - x.entry)) / Math.abs(x.entry - x.stop);
}

const SETUPS = ["absorption", "OI flush", "level retest", "breakout", "trapped traders", "other"];
const MOODS = ["calm", "confident", "rushed", "fear of missing out", "after a loss", "tired"];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const num = (v: string) => { const x = Number(v.replace(",", ".")); return v.trim() !== "" && Number.isFinite(x) ? x : null; };
const fmtR = (r: number | null) => (r === null ? "—" : `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`);

export function initJournal(chart: IChartApi, symbol: () => string, price: () => number | null) {
  const btn = document.getElementById("journal-btn");
  if (!btn) return;
  const box = document.createElement("div");
  box.className = "jr hidden";
  box.innerHTML = `<div class="jr-box"><button class="btn jr-x" data-a="close">✕</button><div class="jr-body"></div></div>`;
  document.body.appendChild(box);
  const body = box.querySelector(".jr-body") as HTMLElement;
  let editing: Trade | null = null;

  const close = () => box.classList.add("hidden");
  (box.querySelector(".jr-x") as HTMLElement).onclick = () => close();
  box.addEventListener("click", (e) => { if (e.target === box) close(); });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !box.classList.contains("hidden")) close(); });

  const shot = (): string | null => {
    try { return chart.takeScreenshot().toDataURL("image/jpeg", 0.8); } catch { return null; }
  };

  async function list(again = true) {
    const trades = await all();
    // how far the price went after each exit (once the 2 hours are over, it is kept)
    if (again) {
      const todo = trades.filter((x) => !x.afterFinal && x.exit !== null && x.exitTime);
      if (todo.length) Promise.all(todo.map(async (x) => { if (await afterExit(x)) await put(x); })).then(() => list(false));
    }
    const done = trades.filter((x) => x.r !== null);
    const wins = done.filter((x) => x.r! > 0).length;
    const sum = done.reduce((s, x) => s + x.r!, 0);
    const by = new Map<string, number[]>();
    for (const x of done) { const k = x.setup || "—"; by.set(k, [...(by.get(k) ?? []), x.r!]); }
    const setups = [...by.entries()].sort((a, b) => b[1].length - a[1].length).map(([k, rs]) => {
      const w = rs.filter((r) => r > 0).length, avg = rs.reduce((a, b) => a + b, 0) / rs.length;
      return `<tr><td>${esc(t(k))}</td><td>${rs.length}</td><td>${Math.round((100 * w) / rs.length)}%</td><td class="${avg >= 0 ? "up" : "down"}">${fmtR(avg)}</td></tr>`;
    }).join("");
    const moods = new Map<string, number[]>();
    for (const x of done) if (x.mood) moods.set(x.mood, [...(moods.get(x.mood) ?? []), x.r!]);
    const moodRows = [...moods.entries()].map(([k, rs]) => {
      const avg = rs.reduce((a, b) => a + b, 0) / rs.length;
      return `<tr><td>${esc(t(k))}</td><td>${rs.length}</td><td class="${avg >= 0 ? "up" : "down"}">${fmtR(avg)}</td></tr>`;
    }).join("");
    body.innerHTML = `<h2>${t("Trade journal")}</h2>
      <div class="jr-top"><button class="btn active" data-a="new">${t("Record a trade")}</button>
      <button class="btn" data-a="csv">${t("Export CSV")}</button></div>
      <div class="jr-stats">
        <div><span>${t("Trades")}</span><b>${trades.length}</b></div>
        <div><span>${t("Win rate")}</span><b>${done.length ? Math.round((100 * wins) / done.length) + "%" : "—"}</b></div>
        <div><span>${t("Average")}</span><b class="${sum >= 0 ? "up" : "down"}">${done.length ? fmtR(sum / done.length) : "—"}</b></div>
        <div><span>${t("Total")}</span><b class="${sum >= 0 ? "up" : "down"}">${done.length ? fmtR(sum) : "—"}</b></div>
        ${(() => {
          const wins = done.filter((x) => x.r! > 0 && typeof x.after === "number");
          if (!wins.length) return "";
          const avg = wins.reduce((a, x) => a + x.after!, 0) / wins.length;
          return `<div title="${t("After your winning exits, the price went on this far your way within 2 hours (on average)")}"><span>${t("Left after the exit")}</span><b>${fmtR(avg)}</b></div>`;
        })()}
      </div>
      ${setups ? `<h3>${t("By setup")}</h3><table class="jr-t"><tr><th>${t("Setup")}</th><th>${t("Trades")}</th><th>${t("Win rate")}</th><th>${t("Average")}</th></tr>${setups}</table>` : ""}
      ${moodRows ? `<h3>${t("By how you felt")}</h3><table class="jr-t"><tr><th>${t("State")}</th><th>${t("Trades")}</th><th>${t("Average")}</th></tr>${moodRows}</table>` : ""}
      <h3>${t("Trades")}</h3>
      ${trades.length ? trades.map((x) => `<div class="jr-row" data-id="${x.id}">
        ${x.img ? `<img src="${x.img}" alt="">` : `<div class="jr-noimg"></div>`}
        <div class="jr-info"><b>${new Date(x.time).toLocaleString()} · ${esc(x.symbol)} · <span class="${x.side === "long" ? "up" : "down"}">${t(x.side)}</span></b>
        <div>${esc(t(x.setup || "—"))}${x.mood ? " · " + esc(t(x.mood)) : ""}</div>
        ${typeof x.mfe === "number" || typeof x.after === "number" ? `<div class="muted">${typeof x.mfe === "number" ? t("best in the trade {r}", { r: fmtR(x.mfe) }) : ""}${typeof x.after === "number" ? " · " + t("after the exit {r} more", { r: fmtR(x.after) }) : ""}</div>` : ""}
        <div class="muted">${esc(x.note).slice(0, 140)}</div></div>
        <div class="jr-r ${x.r === null ? "" : x.r >= 0 ? "up" : "down"}">${fmtR(x.r)}</div></div>`).join("")
        : `<p class="muted">${t("No trades yet. Record one right after you enter: the chart is saved with it.")}</p>`}`;
    body.querySelectorAll<HTMLElement>(".jr-row").forEach((el) => el.onclick = () => { const x = trades.find((y) => y.id === Number(el.dataset.id)); if (x) form(x); });
  }

  function form(x: Trade) {
    editing = x;
    const opt = (vals: string[], v: string) => vals.map((s) => `<option value="${s}" ${s === v ? "selected" : ""}>${esc(t(s))}</option>`).join("");
    const f = (v: number | null) => (v === null ? "" : String(v));
    body.innerHTML = `<h2>${t("Trade")}</h2>
      <div class="jr-form">
        <label>${t("Symbol")}<input id="jr-sym" value="${esc(x.symbol)}"></label>
        <label>${t("Side")}<select id="jr-side"><option value="long" ${x.side === "long" ? "selected" : ""}>${t("long")}</option><option value="short" ${x.side === "short" ? "selected" : ""}>${t("short")}</option></select></label>
        <label>${t("Entry")}<input id="jr-entry" inputmode="decimal" value="${f(x.entry)}"></label>
        <label>${t("Stop")}<input id="jr-stop" inputmode="decimal" value="${f(x.stop)}"></label>
        <label>${t("Target")}<input id="jr-target" inputmode="decimal" value="${f(x.target)}"></label>
        <label>${t("Exit")}<input id="jr-exit" inputmode="decimal" value="${f(x.exit)}" placeholder="${t("later")}"></label>
        <label>${t("Result, R")}<input id="jr-r" inputmode="decimal" value="${f(x.r)}" placeholder="${t("from the exit")}"></label>
        <label>${t("Setup")}<select id="jr-setup">${opt(SETUPS, x.setup)}</select></label>
        <label>${t("How you felt")}<select id="jr-mood"><option value=""></option>${opt(MOODS, x.mood)}</select></label>
        <label class="wide">${t("Note: why you entered, what you saw, what you would do differently")}<textarea id="jr-note" rows="4">${esc(x.note)}</textarea></label>
      </div>
      <div class="jr-img">${x.img ? `<img src="${x.img}" alt="">` : `<div class="muted">${t("No picture")}</div>`}</div>
      <div class="jr-top">
        <button class="btn" data-a="shot">${t("Take the chart again")}</button>
        <label class="btn">${t("Add a picture")}<input type="file" id="jr-file" accept="image/*" hidden></label>
        <span class="muted">${t("or paste one (Ctrl+V), for example from DeepCharts")}</span>
      </div>
      <div class="jr-top"><button class="btn active" data-a="save">${t("Save")}</button><button class="btn" data-a="list">${t("Back")}</button>
      ${x.id ? `<button class="btn danger" data-a="del">${t("Delete")}</button>` : ""}</div>`;
    (body.querySelector("#jr-file") as HTMLInputElement).onchange = (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) readImage(file);
    };
  }

  function readImage(file: Blob) {
    const r = new FileReader();
    r.onload = () => {
      // shrink to at most 1600 px wide, as a JPEG, so a month of trades stays small
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1600 / img.width);
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        if (editing) { editing.img = c.toDataURL("image/jpeg", 0.8); keepForm(); form(editing); }
      };
      img.src = String(r.result);
    };
    r.readAsDataURL(file);
  }
  addEventListener("paste", (e) => {
    if (box.classList.contains("hidden") || !editing) return;
    const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
    const file = item?.getAsFile();
    if (file) { e.preventDefault(); readImage(file); }
  });

  /** Read the form into the trade being edited. */
  function keepForm() {
    const x = editing!;
    const v = (id: string) => (body.querySelector(`#${id}`) as HTMLInputElement | null)?.value ?? "";
    if (!body.querySelector("#jr-sym")) return;
    x.symbol = v("jr-sym"); x.side = v("jr-side") as Trade["side"];
    x.entry = num(v("jr-entry")); x.stop = num(v("jr-stop")); x.target = num(v("jr-target")); x.exit = num(v("jr-exit"));
    x.setup = v("jr-setup"); x.mood = v("jr-mood"); x.note = v("jr-note");
    x.r = rOf(x) ?? num(v("jr-r"));
    if (x.exit !== null && !x.exitTime) x.exitTime = Date.now();
    if (x.exit === null) { x.exitTime = undefined; x.mfe = undefined; x.after = undefined; x.afterFinal = undefined; }
  }

  body.addEventListener("click", async (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-a]")?.dataset.a;
    if (!a) return;
    if (a === "new") {
      form({ id: 0, time: Date.now(), symbol: symbol(), side: "long", entry: price(), stop: null, target: null, exit: null, r: null, setup: SETUPS[0], mood: "", note: "", img: shot() });
    } else if (a === "shot" && editing) { keepForm(); editing.img = shot(); form(editing); }
    else if (a === "save" && editing) {
      keepForm();
      if (!editing.id) editing.id = Date.now();
      await put(editing); editing = null; list();
    } else if (a === "del" && editing) { await del(editing.id); editing = null; list(); }
    else if (a === "list") { editing = null; list(); }
    else if (a === "csv") {
      const rows = await all();
      const head = ["time", "symbol", "side", "entry", "stop", "target", "exit", "R", "setup", "mood", "note"];
      const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const csv = [head.join(","), ...rows.map((x) => [new Date(x.time).toISOString(), x.symbol, x.side, x.entry, x.stop, x.target, x.exit, x.r, x.setup, x.mood, x.note].map(q).join(","))].join("\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      const link = document.createElement("a");
      link.href = url; link.download = "tonyflowcharts-journal.csv"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } else if (a === "close") close();
  });

  btn.addEventListener("click", () => { box.classList.remove("hidden"); editing = null; list(); });
}
