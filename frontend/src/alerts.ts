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
import { askNotifications, chime, systemNotify, tgFindChat, tgSave, tgSend, tgState } from "./notify";

export interface Alert { id: string; symbol: string; price: number; dir: "up" | "down"; created: number; fired: number | null }

interface Prefs { sound: boolean; volume: number; telegram: boolean }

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
}

export class Alerts {
  list: Alert[] = load<Alert[]>(LS_ALERTS, []);
  prefs: Prefs = { sound: true, volume: 0.5, telegram: true, ...load<Partial<Prefs>>(LS_PREFS, {}) };
  private lines = new Map<string, IPriceLine>();
  private symbol = "";
  private precision = 2;
  private seen: { symbol: string; t: number; h: number; l: number } | null = null;
  private toastTimer: number | undefined;

  constructor(private series: ISeriesApi<"Candlestick">, private ui: AlertsUi, private lastPrice: () => number | null) {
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
    this.symbol = symbol;
    this.precision = precision;
    this.seen = null;
    this.redraw();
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
    const text = `${a.symbol} ${a.dir === "up" ? "rose to" : "fell to"} ${this.fmt(a.price)} (now ${this.fmt(price)})`;
    if (this.prefs.sound) chime(this.prefs.volume);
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
