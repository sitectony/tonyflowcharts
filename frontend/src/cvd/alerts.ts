// Alerts of the CVD window: a sound, a note on the page, a system notification and Telegram (set up in the main
// window's Alerts: the same bot, sound and volume).
//   streaks     - a streak of at least $X on one exchange (spot only, if chosen)
//   absorption  - a wall took a big hit near the price (any open interest, or only when OI rose: trapped traders)
//   pulled      - a wall of at least $X vanished without trades while the price was near
//   whale       - a Hyperliquid order of at least $X, with what it did to the trader's position

import { chime, systemNotify, tgSend, tgState, unlockSound } from "../notify";
import { t } from "../i18n";
import type { Big, Streak } from "./big";
import type { Absorb, Wall } from "./walls";

export interface CvdAlertPrefs {
  streak: boolean; streakUsd: number; streakSpot: boolean;
  absorb: boolean; absorbOiUp: boolean; absorbConfirmed: boolean;
  pulled: boolean; pulledUsd: number;
  whale: boolean; whaleUsd: number;
}
const DEFAULTS: CvdAlertPrefs = {
  streak: true, streakUsd: 2_000_000, streakSpot: false,
  absorb: true, absorbOiUp: false, absorbConfirmed: true,
  pulled: false, pulledUsd: 3_000_000,
  whale: true, whaleUsd: 10_000_000,
};
const NAMES: Record<string, string> = {
  bnf: "Binance futures", bns: "Binance spot", byf: "Bybit futures", bys: "Bybit spot",
  okf: "OKX futures", oks: "OKX spot", cb: "Coinbase spot", hl: "Hyperliquid",
};
const fmtUsd = (v: number) => "$" + (v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : (v / 1e3).toFixed(0) + "K");
const fmtP = (p: number) => (+p.toPrecision(7)).toLocaleString("en-US");
const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? { ...d, ...JSON.parse(v) } as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } },
};

export class CvdAlerts {
  prefs: CvdAlertPrefs = ls.get("tfc-cvd-alerts", DEFAULTS);
  private done = new WeakSet<object>();
  private last = new Map<string, number>();
  coin = "BTC";
  toastEl: HTMLElement | null = null;

  constructor() { unlockSound(); }
  save() { ls.set("tfc-cvd-alerts", this.prefs); }

  private fire(key: string, text: string, times: number) {
    const now = Date.now();
    if (now - (this.last.get(key) ?? 0) < 60_000) return; // the same alert at most once a minute
    this.last.set(key, now);
    const main = ls.get<{ sound: boolean; volume: number; telegram: boolean }>("tfc-alert-prefs", { sound: true, volume: 0.5, telegram: true });
    if (main.sound) chime(main.volume, times);
    this.toast(text);
    if (document.hidden) systemNotify("TonyFlowCharts", text);
    if (main.telegram) tgState().then((s) => (s.token_set && s.chat ? tgSend(`🔔 ${text}`) : undefined)).catch(() => { /* shown in the main window */ });
  }

  private toast(text: string) {
    const el = this.toastEl;
    if (!el) return;
    const d = document.createElement("div");
    d.className = "toast";
    d.textContent = text;
    el.prepend(d);
    while (el.children.length > 4) el.lastElementChild?.remove();
    setTimeout(() => d.remove(), 20_000);
    d.onclick = () => d.remove();
  }

  streak(s: Streak) {
    const p = this.prefs;
    if (!p.streak || s.usd < p.streakUsd || (p.streakSpot && !s.spot) || this.done.has(s)) return;
    this.done.add(s);
    this.fire(`streak|${s.src}|${s.buy}`, t("{coin} · {what} on {ex}: {usd} in a minute, price {p}", {
      coin: this.coin, what: t(s.buy ? "BUY streak" : "SELL streak"), ex: t(NAMES[s.src] ?? s.src), usd: fmtUsd(s.usd), p: fmtP(s.p),
    }), 2);
  }

  /** When it happens (if chosen), or once the price reacted (absorbDone). */
  absorb(a: Absorb, done = false) {
    const p = this.prefs;
    if (!p.absorb || (p.absorbOiUp && !(a.oi !== null && a.oi > 0.02))) return;
    if (p.absorbConfirmed !== done || (done && a.status !== "ok")) return;
    const oi = a.oi === null ? "" : a.oi > 0.02 ? " · " + t("OI +{x}%: new positions against it", { x: a.oi.toFixed(2) })
      : a.oi < -0.02 ? " · " + t("OI {x}%: positions closing (take-profits)", { x: a.oi.toFixed(2) }) : " · " + t("OI flat");
    this.fire(`absorb|${a.wall}|${done}`, (done ? "✓ " : "") + t("{coin} · absorption: {side} on {ex} took {q} ({usd}) at {p}", {
      coin: this.coin, side: t(a.bid ? "bid" : "ask"), ex: t(NAMES[a.src] ?? a.src), q: `${(+a.q.toPrecision(4))} ${this.coin}`, usd: fmtUsd(a.usd), p: fmtP(a.price),
    }) + oi, 2);
  }

  pulled(w: Wall, mid: number) {
    const p = this.prefs;
    const usd = w.peak * w.price;
    if (!p.pulled || usd < p.pulledUsd) return;
    this.fire(`pulled|${w.id}`, t("{coin} · wall pulled: {side} {usd} on {ex} at {p}, price {mid}", {
      coin: this.coin, side: t(w.bid ? "bid" : "ask"), usd: fmtUsd(usd), ex: t(NAMES[w.src] ?? w.src), p: fmtP(w.price), mid: fmtP(mid),
    }), 1);
  }

  whale(b: Big, what: string) {
    const p = this.prefs;
    if (!p.whale || b.usd < p.whaleUsd || this.done.has(b)) return;
    this.done.add(b);
    this.fire(`whale|${b.who}|${b.t}`, t("{coin} · Hyperliquid whale: {side} {usd} at {p} · {what}", {
      coin: this.coin, side: b.buy ? "BUY" : "SELL", usd: fmtUsd(b.usd), p: fmtP(b.p), what,
    }), 3);
  }
}
