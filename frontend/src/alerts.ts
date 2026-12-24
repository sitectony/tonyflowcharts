/**
 * TonyFlowCharts: price alerts, like TradingView's "crossing" alert on a level.
 *
 * An alert is a price on one symbol. It remembers on which side of the price it was made, and fires once when live
 * trades reach it (the candles' highs and lows are checked, so a quick wick through the level counts too). Then it
 * stays on the chart as "fired" until it is armed again or deleted. Alerts are kept in this browser.
 *
 * Firing: a chime, a short note on the page, a system notification when the page is in the background, and a
 * Telegram message when a bot is set up (see notify.ts).
 */
import { LineStyle, type IPriceLine, type ISeriesApi } from "lightweight-charts";
import { getOi } from "./api";
import type { BigTrades } from "./engine";
import { askNotifications, chime, systemNotify, tgFindChat, tgSave, tgSend, tgState } from "./notify";

export interface Alert { id: string; symbol: string; price: number; dir: "up" | "down"; created: number; fired: number | null }

type BigLevel = "off" | "low" | "medium" | "strong";
interface OiPrefs { on: boolean; minutes: number; dir: "both" | "up" | "down"; pct: Record<string, number> }
interface Prefs { sound: boolean; volume: number; telegram: boolean; big: BigLevel; oi: OiPrefs }

/** Open interest change worth a message, % within the window: big coins move less than small ones. */
const OI_DEFAULT: Record<string, number> = { BTCUSDT: 0.5, ETHUSDT: 0.6, SOLUSDT: 0.8 };
const OI_OTHER = 1.5;
const OI_POLL_MS = 15_000;
const BIG_BATCH_MS = 6000;     // big trades close together go out as one message
const RECENT_MS = 120_000;
const DEBUG = (() => { try { return localStorage.getItem("tfc-debug") === "1"; } catch { return false; } })();     // big trades older than this when they are listed (filled-in history) do not alert

const LS_ALERTS = "tfc-alerts", LS_PREFS = "tfc-alert-prefs";
const C = { armed: "#d9a441", fired: "#6b6b6b" };
const TOKEN = /^\d{5,}:[\w-]{20,}$/;   // a Telegram bot token: the bot's number, a colon, then the secret

const load = <T>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? "") ?? d; } catch { return d; } };
const keep = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or none */ } };

export interface AlertsUi {
  count: HTMLElement; list: HTMLElement; price: HTMLInputElement; add: HTMLButtonElement;
  sound: HTMLInputElement; test: HTMLButtonElement; toast: HTMLElement;
  tgToken: HTMLInputElement; tgChat: HTMLInputElement; tgFind: HTMLButtonElement; tgTest: HTMLButtonElement;
  tgOn: HTMLInputElement; tgStatus: HTMLElement;
  big: HTMLSelectElement; oiOn: HTMLInputElement; oiPct: HTMLInputElement; oiMin: HTMLSelectElement; oiDir: HTMLSelectElement;
  oiHint: HTMLElement;
}

export class Alerts {
  list: Alert[] = load<Alert[]>(LS_ALERTS, []);
  prefs: Prefs = {
    sound: true, volume: 0.5, telegram: true, big: "off",
    oi: { on: false, minutes: 5, dir: "both", pct: {} },
    ...load<Partial<Prefs>>(LS_PREFS, {}),
  };
  private lines = new Map<string, IPriceLine>();
  private symbol = "";
  private precision = 2;
  private seen: { symbol: string; t: number; h: number; l: number } | null = null;
  private toastTimer: number | undefined;

  constructor(private series: ISeriesApi<"Candlestick">, private ui: AlertsUi, private lastPrice: () => number | null) {
    this.prefs.oi = Object.assign({ on: false, minutes: 5, dir: "both", pct: {} }, this.prefs.oi); // (older saved settings)
    this.initExtra();
    ui.add.onclick = () => {
      const p = Number(ui.price.value.replace(",", ".").replace(/\s/g, ""));
      if (!Number.isFinite(p) || p <= 0) { ui.price.focus(); return; }
      this.add(p);
      ui.price.value = "";
    };
    ui.price.addEventListener("keydown", (e) => { if (e.key === "Enter") ui.add.click(); });
    ui.sound.checked = this.prefs.sound;
    ui.sound.onchange = () => { this.prefs.sound = ui.sound.checked; keep(LS_PREFS, this.prefs); };
    ui.test.onclick = () => chime(this.prefs.volume);
    ui.tgOn.checked = this.prefs.telegram;
    ui.tgOn.onchange = () => { this.prefs.telegram = ui.tgOn.checked; keep(LS_PREFS, this.prefs); };
    ui.tgToken.onchange = async () => {
      const v = ui.tgToken.value.trim();
      if (!v) return;
      if (!TOKEN.test(v)) {
        ui.tgStatus.textContent = "This does not look like a bot token (it looks like 123456789:AAH...). Copy it again from @BotFather.";
        ui.tgStatus.classList.add("bad");
        return;
      }
      await this.tg(() => tgSave(v, null), "Token saved. Now open your bot in Telegram, press Start, then press Find.");
      ui.tgToken.value = "";
    };
    ui.tgChat.onchange = () => {
      const v = ui.tgChat.value.trim();
      if (TOKEN.test(v)) { // (the token pasted into the chat id field: it goes where it belongs)
        ui.tgChat.value = "";
        this.tg(() => tgSave(v, ""), "That was the bot token: saved as the token. Now open your bot, press Start, then press Find.");
        return;
      }
      this.tg(() => tgSave(null, v), "Chat id saved.");
    };
    ui.tgFind.onclick = () => this.tg(async () => {
      const r = await tgFindChat();
      ui.tgChat.value = r.chat;
      return `Found: ${r.name || r.chat}. Press Send test.`;
    });
    ui.tgTest.onclick = () => this.tg(async () => { await tgSend("TonyFlowCharts: test message. Price alerts will come here."); return "Sent: check Telegram."; });
    this.refreshTelegram();
  }

  /** Telegram settings: run one step and show what happened. */
  private async tg(step: () => Promise<unknown>, done?: string) {
    this.ui.tgStatus.textContent = "…";
    this.ui.tgStatus.classList.remove("bad");
    try {
      const r = await step();
      await this.refreshTelegram(typeof r === "string" ? r : done);
    } catch (e) {
      this.ui.tgStatus.textContent = (e as Error).message;
      this.ui.tgStatus.classList.add("bad");
    }
  }

  private async refreshTelegram(msg?: string) {
    try {
      const s = await tgState();
      this.ui.tgToken.placeholder = s.token_set ? "token saved (paste a new one to change it)" : "bot token from @BotFather";
      if (document.activeElement !== this.ui.tgChat) this.ui.tgChat.value = s.chat;
      this.ui.tgStatus.textContent = msg ?? (s.token_set && s.chat ? "Ready." : s.token_set ? "Token saved; chat not found yet." : "Not set up.");
    } catch (e) {
      this.ui.tgStatus.textContent = (e as Error).message;
    }
  }

  // ---------------------------------------------------------------- list
  setSymbol(symbol: string, precision: number) {
    if (symbol !== this.symbol) { this.bigFrom = null; this.oiLast = 0; this.oiFired = { up: 0, down: 0 }; }
    this.symbol = symbol;
    this.precision = precision;
    this.seen = null;
    this.redraw();
    this.showOiPct();
  }

  // ---------------------------------------------------------------- big trades and open interest
  private initExtra() {
    const ui = this.ui, save = () => keep(LS_PREFS, this.prefs);
    ui.big.value = this.prefs.big;
    ui.big.onchange = () => { this.prefs.big = ui.big.value as BigLevel; this.bigFrom = null; save(); if (this.prefs.big !== "off") askNotifications(); };
    ui.oiOn.checked = this.prefs.oi.on;
    ui.oiOn.onchange = () => { this.prefs.oi.on = ui.oiOn.checked; this.oiLast = 0; save(); if (ui.oiOn.checked) askNotifications(); };
    ui.oiMin.value = String(this.prefs.oi.minutes);
    ui.oiMin.onchange = () => { this.prefs.oi.minutes = Number(ui.oiMin.value); save(); };
    ui.oiDir.value = this.prefs.oi.dir;
    ui.oiDir.onchange = () => { this.prefs.oi.dir = ui.oiDir.value as OiPrefs["dir"]; save(); };
    ui.oiPct.onchange = () => {
      const v = Number(ui.oiPct.value.replace(",", "."));
      if (Number.isFinite(v) && v > 0) this.prefs.oi.pct[this.symbol] = v;
      else delete this.prefs.oi.pct[this.symbol];
      save();
      this.showOiPct();
    };
  }

  private oiPct() { return this.prefs.oi.pct[this.symbol] ?? OI_DEFAULT[this.symbol] ?? OI_OTHER; }

  private showOiPct() {
    if (!this.ui.oiPct) return;
    this.ui.oiPct.value = String(this.oiPct());
    this.ui.oiHint.textContent = `${this.symbol}: suggested ${OI_DEFAULT[this.symbol] ?? OI_OTHER}% in 5 min ` +
      `(BTC 0.5, ETH 0.6, SOL 0.8, smaller coins 1.5). Lower = more messages.`;
  }

  private base() { return this.symbol.replace(/USDT$|USDC$|USD$/, ""); }

  private bigFrom: number | null = null;        // engine big-trade list: index from which new ones are looked at
  private bigEngine: object | null = null;
  private bigPending: { t: number; sell: boolean; q: number; p: number; level: string }[] = [];
  private bigFirst = 0;

  /** Live: new big trades from the engine (see bubbles.ts); `now` = Binance time in ms. */
  checkBig(engine: { big: BigTrades } | null, now: number) {
    if (!engine) return;
    const b = engine.big;
    if (engine !== this.bigEngine || this.bigFrom === null || this.bigFrom > b.t.length) {
      this.bigEngine = engine;
      this.bigFrom = b.t.length; // (what is already there is history: only new ones alert)
    }
    const want = this.prefs.big;
    for (; this.bigFrom < b.t.length; this.bigFrom++) {
      const i = this.bigFrom;
      if (want === "off" || now - b.t[i] > RECENT_MS) continue;
      const day = b.days.find((d) => d.t * 1000 <= b.t[i] && b.t[i] < d.t * 1000 + 86_400_000);
      if (!day) continue;
      const th = day.thresholds, q = b.q[i];
      const level = q >= th.strong ? "strong" : q >= th.medium ? "medium" : q >= th.low ? "low" : null;
      const rank = { low: 1, medium: 2, strong: 3 } as const;
      if (!level || rank[level] < rank[want]) continue;
      if (!this.bigPending.length) this.bigFirst = Date.now();
      this.bigPending.push({ t: b.t[i], sell: b.sell[i] === 1, q, p: b.p[i], level });
    }
    if (this.bigPending.length && Date.now() - this.bigFirst >= BIG_BATCH_MS) {
      const list = this.bigPending;
      this.bigPending = [];
      const one = (x: (typeof list)[number]) => `${x.sell ? "SELL" : "BUY"} ${x.q.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${this.base()} at ${this.fmt(x.p)} (${x.level})`;
      const text = list.length === 1 ? `${this.symbol} big trade: ${one(list[0])}`
        : `${this.symbol} ${list.length} big trades: ` + list.slice(0, 5).map(one).join("; ") + (list.length > 5 ? "; …" : "");
      this.notify(text, 1);
    }
  }

  private oiLast = 0;
  private oiFired = { up: 0, down: 0 };
  private oiBusy = false;

  /** Live: open interest change over the chosen window; `priceAt` = the chart's price at a time (seconds). */
  async checkOi(now: number, priceAt: (t: number) => number | null) {
    const o = this.prefs.oi;
    if (!o.on || this.oiBusy || Date.now() - this.oiLast < OI_POLL_MS || !this.symbol) return;
    this.oiLast = Date.now();
    this.oiBusy = true;
    try {
      const sym = this.symbol, W = o.minutes * 60, t1s = now / 1000;
      const r = await getOi(sym, t1s - W - 900, t1s, 60);
      if (DEBUG) console.log(`[alerts] oi poll ${sym}: ${r.t.length} points`);
      if (sym !== this.symbol || r.t.length < 2) return;
      const n = r.t.length, t1 = r.t[n - 1], v1 = r.oi[n - 1];
      let k = -1;
      for (let i = n - 1; i >= 0; i--) if (r.t[i] <= t1 - W) { k = i; break; }
      if (k < 0 || t1 - r.t[k] > W * 2) return; // (no value about a window back)
      const pct = ((v1 - r.oi[k]) / r.oi[k]) * 100, dir = pct >= 0 ? "up" : "down";
      if (DEBUG) console.log(`[alerts] oi ${sym} ${r.oi[k]} -> ${v1} = ${pct.toFixed(3)}% (limit ${this.oiPct()}%, ${n} points)`);
      if (Math.abs(pct) < this.oiPct() || (o.dir !== "both" && o.dir !== dir)) return;
      if (Date.now() - this.oiFired[dir] < W * 1000) return; // (once per window and direction)
      this.oiFired[dir] = Date.now();
      const p0 = priceAt(r.t[k]), p1 = priceAt(t1);
      const pp = p0 && p1 ? ((p1 - p0) / p0) * 100 : null;
      const sign = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}%`;
      // the usual reading of open interest against price (a hint, not a rule)
      const flat = pp !== null && Math.abs(pp) < 0.05;
      const hint = pp === null ? "" : flat ? (dir === "up" ? "positions opening, price holds" : "positions closing, price holds")
        : dir === "up" ? (pp > 0 ? "new longs?" : "new shorts?") : pp > 0 ? "shorts closing (squeeze)?" : "longs closing / liquidations?";
      this.notify(`${sym} open interest ${sign(pct)} in ${o.minutes} min` + (pp === null ? "" : `, price ${sign(pp)}: ${hint}`), 2);
    } catch (e) { if (DEBUG) console.log(`[alerts] oi error ${(e as Error).message}`); } finally {
      this.oiBusy = false;
    }
  }

  add(price: number) {
    const last = this.lastPrice();
    const dir: Alert["dir"] = last === null || price >= last ? "up" : "down";
    this.list.push({ id: Math.random().toString(36).slice(2, 10), symbol: this.symbol, price, dir, created: Date.now(), fired: null });
    askNotifications();
    this.changed();
  }

  remove(id: string) { this.list = this.list.filter((a) => a.id !== id); this.changed(); }

  rearm(id: string) {
    const a = this.list.find((x) => x.id === id);
    const last = this.lastPrice();
    if (!a) return;
    a.fired = null;
    a.dir = last === null || a.price >= last ? "up" : "down";
    this.changed();
  }

  private changed() {
    keep(LS_ALERTS, this.list);
    this.redraw();
  }

  private fmt(p: number) { return p.toLocaleString("en-US", { minimumFractionDigits: this.precision, maximumFractionDigits: this.precision }); }

  private redraw() {
    for (const l of this.lines.values()) this.series.removePriceLine(l);
    this.lines.clear();
    const mine = this.list.filter((a) => a.symbol === this.symbol).sort((a, b) => b.price - a.price);
    for (const a of mine) {
      this.lines.set(a.id, this.series.createPriceLine({
        price: a.price, color: a.fired ? C.fired : C.armed, lineWidth: 1, lineStyle: LineStyle.Dashed,
        axisLabelVisible: !a.fired, title: a.fired ? "alert fired" : "alert",
      }));
    }
    const armed = mine.filter((a) => !a.fired).length;
    this.ui.count.textContent = armed ? String(armed) : "";
    // the list in the popover
    const ul = this.ui.list;
    ul.replaceChildren();
    if (!mine.length) {
      const li = document.createElement("div");
      li.className = "al-empty";
      li.textContent = `No alerts on ${this.symbol} yet.`;
      ul.append(li);
    }
    for (const a of mine) {
      const row = document.createElement("div");
      row.className = "al-item" + (a.fired ? " fired" : "");
      const txt = document.createElement("span");
      txt.textContent = `${a.dir === "up" ? "▲" : "▼"} ${this.fmt(a.price)}` + (a.fired ? `  fired ${new Date(a.fired).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "");
      txt.title = a.dir === "up" ? "Fires when the price rises to this level" : "Fires when the price falls to this level";
      row.append(txt);
      if (a.fired) {
        const re = document.createElement("button");
        re.className = "btn"; re.textContent = "Arm again"; re.onclick = () => this.rearm(a.id);
        row.append(re);
      }
      const del = document.createElement("button");
      del.className = "btn"; del.textContent = "✕"; del.title = "Delete"; del.onclick = () => this.remove(a.id);
      row.append(del);
      ul.append(row);
    }
  }

  // ---------------------------------------------------------------- live
  /** Live: called a few times a second with the candles; fires alerts the new trades reached. */
  check(t: ArrayLike<number>, h: ArrayLike<number>, l: ArrayLike<number>, c: ArrayLike<number>) {
    const n = t.length;
    if (!n) return;
    const prev = this.seen;
    this.seen = { symbol: this.symbol, t: t[n - 1], h: h[n - 1], l: l[n - 1] };
    if (!prev || prev.symbol !== this.symbol) return;
    let i = n - 1;
    while (i > 0 && t[i] > prev.t) i--;
    if (t[i] !== prev.t) return; // (the chart was rebuilt: start again from here)
    let hi = h[i] > prev.h ? h[i] : -Infinity, lo = l[i] < prev.l ? l[i] : Infinity;
    for (let j = i + 1; j < n; j++) { hi = Math.max(hi, h[j]); lo = Math.min(lo, l[j]); }
    if (hi === -Infinity && lo === Infinity) return;
    let fired = false;
    for (const a of this.list) {
      if (a.symbol !== this.symbol || a.fired) continue;
      if ((a.dir === "up" && hi >= a.price) || (a.dir === "down" && lo <= a.price)) {
        a.fired = Date.now();
        fired = true;
        this.fire(a, c[n - 1]);
      }
    }
    if (fired) this.changed();
  }

  private fire(a: Alert, price: number) {
    this.notify(`${a.symbol} ${a.dir === "up" ? "rose to" : "fell to"} ${this.fmt(a.price)} (now ${this.fmt(price)})`, 3);
  }

  /** A signal from the scanner (scan.ts): in the tab that watches with sound and Telegram, in the others only the note. */
  signal(text: string, lead: boolean) {
    if (lead) this.notify(text, 2); else this.toast(text);
  }

  /** Sound (`chimes` times), a note on the page, a system notification in the background, Telegram. */
  private notify(text: string, chimes: number) {
    if (this.prefs.sound) chime(this.prefs.volume, chimes);
    this.toast(`🔔 ${text}`);
    if (document.hidden) systemNotify("TonyFlowCharts alert", text);
    if (this.prefs.telegram) {
      tgState().then((s) => (s.token_set && s.chat ? tgSend(`🔔 ${text}`) : undefined))
        .catch((e) => this.toast(`Telegram: ${(e as Error).message}`));
    }
  }

  private toast(msg: string) {
    const el = this.ui.toast;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.add("hidden"), 12_000);
    el.onclick = () => el.classList.add("hidden");
  }
}
