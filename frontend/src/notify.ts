/**
 * TonyFlowCharts: how an alert reaches the trader: a sound (made here, no sound files), a system notification
 * when the page is in the background, and a Telegram message.
 *
 * Telegram: the app on a computer keeps the bot token in data/telegram.json and sends through its own server;
 * the website keeps it in this browser only and talks to Telegram's Bot API from the page.
 */
import { WEB } from "./mode";

// ------------------------------------------------------------------ sound
let audio: AudioContext | null = null;

/** Browsers only play sound after the person has clicked or typed on the page: unlock it at the first one. */
export function unlockSound() {
  const go = () => {
    try {
      audio ??= new AudioContext();
      if (audio.state === "suspended") audio.resume();
    } catch { /* no Web Audio */ }
  };
  for (const ev of ["pointerdown", "keydown", "touchend"]) window.addEventListener(ev, go, { passive: true });
}

/** A short bright chime, `times` times (three: about 1.5 s). */
export function chime(volume = 0.5, times = 3) {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") audio.resume();
    const a = audio, t0 = a.currentTime + 0.02;
    const master = a.createGain();
    master.gain.value = volume;
    master.connect(a.destination);
    for (let rep = 0; rep < times; rep++) {
      for (const [i, f] of [880, 1318.5].entries()) {
        const t = t0 + rep * 0.5 + i * 0.12;
        const o = a.createOscillator(), g = a.createGain();
        o.type = "sine";
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.6, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        o.connect(g).connect(master);
        o.start(t);
        o.stop(t + 0.4);
      }
    }
  } catch { /* no Web Audio */ }
}

// ------------------------------------------------------------------ system notification
export async function askNotifications() {
  try {
    if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission();
  } catch { /* not supported */ }
}

export function systemNotify(title: string, body: string) {
  try {
    if ("Notification" in window && Notification.permission === "granted") new Notification(title, { body, icon: "./tf-mark.svg" });
  } catch { /* not supported (some phones only allow it from an installed app) */ }
}

// ------------------------------------------------------------------ Telegram
export interface TgState { token_set: boolean; chat: string }
const LS = "tfc-telegram";

function local(): { token?: string; chat?: string } {
  try { return JSON.parse(localStorage.getItem(LS) ?? "{}"); } catch { return {}; }
}

async function bot(method: string, params: Record<string, string>) {
  const { token } = local();
  if (!token) throw new Error("No bot token yet");
  // a GET with the parameters in the address: no preflight, so the browser sends it straight away
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}?${new URLSearchParams(params)}`);
  const x = await r.json().catch(() => ({}));
  if (!x.ok) throw new Error(x.description ?? `Telegram answered ${r.status}`);
  return x.result;
}

async function server<T>(path: string, body?: object): Promise<T> {
  const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const x = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(x.detail ?? `HTTP ${r.status}`);
  return x as T;
}

export async function tgState(): Promise<TgState> {
  if (WEB) { const l = local(); return { token_set: !!l.token, chat: l.chat ?? "" }; }
  return server<TgState>("/api/telegram");
}

export async function tgSave(token: string | null, chat: string | null): Promise<TgState> {
  if (WEB) {
    const l = local();
    if (token !== null) l.token = token.trim();
    if (chat !== null) l.chat = chat.trim();
    try { localStorage.setItem(LS, JSON.stringify(l)); } catch { /* no storage */ }
    return tgState();
  }
  return server<TgState>("/api/telegram", { token, chat });
}

/** The chat of the newest message sent to the bot (the person writes anything to it first). */
export async function tgFindChat(): Promise<{ chat: string; name: string }> {
  if (!WEB) return server("/api/telegram/find_chat", {});
  const ups: any[] = await bot("getUpdates", { limit: "50" });
  for (const u of ups.reverse()) {
    const m = u.message ?? u.channel_post;
    if (m?.chat?.id !== undefined) {
      const chat = String(m.chat.id);
      await tgSave(null, chat);
      return { chat, name: m.chat.first_name ?? m.chat.title ?? m.chat.username ?? "" };
    }
  }
  throw new Error("No message to the bot found: open your bot in Telegram, press Start or write anything, then press Find again");
}

export async function tgSend(text: string) {
  if (!WEB) { await server("/api/telegram/send", { text }); return; }
  const { chat } = local();
  if (!chat) throw new Error("No chat id yet: write to your bot, then press Find");
  await bot("sendMessage", { chat_id: chat, text, disable_web_page_preview: "true" });
}
