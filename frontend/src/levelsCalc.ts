// The numbers behind the "Levels" button, without anything of the page in it (so they can be tested on their own).
//
// Crypto: days, weeks and months are UTC, as Binance counts them. NASDAQ (QQQUSDT): Binance trades it around the
// clock, the CME future does not, so candles from hours when CME is shut are left out, a day runs 18:00-17:00 New York
// time and a week is Sunday 18:00 - Friday 17:00, as on an NQ chart.

export interface Bar { t: number; o: number; h: number; l: number; c: number; v: number } // t in ms, UTC
export type Group = "month" | "week" | "day" | "us" | "va" | "night" | "asia";
export interface Level { price: number; name: string; group: Group; open?: boolean }

const H = 3_600_000, DAY = 24 * H;

let fmt: Intl.DateTimeFormat | null = null;
const offs = new Map<number, number>();
/** New York's clock at UTC ms, as if it were UTC ms (daylight saving included). */
export function ny(ms: number): number {
  const slot = Math.floor(ms / H);
  let off = offs.get(slot);
  if (off === undefined) {
    fmt ??= new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric" });
    const p: Record<string, number> = {};
    for (const x of fmt.formatToParts(new Date(slot * H))) if (x.type !== "literal") p[x.type] = Number(x.value);
    off = Date.UTC(p.year, p.month - 1, p.day, p.hour) - slot * H;
    offs.set(slot, off);
  }
  return ms + off;
}

// US market holidays (New York dates). Shut all day at CME too:
const CLOSED = new Set(["2026-12-25", "2027-01-01", "2027-03-26", "2027-12-24", "2028-01-01"]);
// no cash session, the future stops at 13:00:
const NO_CASH = new Set(["2027-01-18", "2027-02-15", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25"]);
// cash session until 13:00:
const EARLY = new Set(["2026-12-24", "2027-11-26"]);

const iso = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const wday = (day: number) => new Date(day * DAY).getUTCDay();
/** The trading day (days since 1970) an instant belongs to: from 18:00 New York time it is the next day's. */
const tradeDay = (ms: number) => Math.floor((ny(ms) + 6 * H) / DAY);
const cmeOpenDay = (d: number) => wday(d) !== 0 && wday(d) !== 6 && !CLOSED.has(iso(d));

/** Is the NQ future trading at this instant? */
export function cmeOpen(ms: number): boolean {
  const d = tradeDay(ms);
  if (!cmeOpenDay(d)) return false;
  const inDay = ny(ms) + 6 * H - d * DAY;       // 0 = 18:00 the evening before
  const day = iso(d);
  return inDay < (NO_CASH.has(day) ? 19 * H : EARLY.has(day) ? 19.25 * H : 23 * H);
}
/** The trading day now, or the next one while CME is shut. */
export function currentDay(ms: number): number {
  let d = tradeDay(ms);
  if (cmeOpenDay(d) && !cmeOpen(ms)) d++;       // the pause 17:00-18:00, or after an early close
  while (!cmeOpenDay(d)) d++;
  return d;
}
const monday = (d: number) => d - ((wday(d) + 6) % 7);
const month = (d: number) => { const x = new Date(d * DAY); return x.getUTCFullYear() * 12 + x.getUTCMonth(); };

const hi = (b: Bar[]) => b.reduce((a, x) => Math.max(a, x.h), -Infinity);
const lo = (b: Bar[]) => b.reduce((a, x) => Math.min(a, x.l), Infinity);

/** Last finished day, week and month and the current opens, by CME's calendar, from 1-hour candles. */
export function cmeLevels(bars: Bar[], now: number): Level[] {
  const good = bars.filter((b) => cmeOpen(b.t)).map((b) => ({ b, d: tradeDay(b.t) }));
  const cur = currentDay(now), out: Level[] = [];
  const part = (key: (d: number) => number, high: string, low: string, open: string, group: Group) => {
    const nowKey = key(cur);
    let prev = -Infinity;
    for (const x of good) { const k = key(x.d); if (k < nowKey && k > prev) prev = k; }
    const last = good.filter((x) => key(x.d) === prev).map((x) => x.b);
    if (last.length) out.push({ price: hi(last), name: high, group }, { price: lo(last), name: low, group });
    const first = open ? good.find((x) => key(x.d) === nowKey) : undefined;
    if (first) out.push({ price: first.b.o, name: open, group, open: true });
  };
  part(month, "PMH", "PML", "", "month");
  part(monday, "PWH", "PWL", "W open", "week");
  part((d) => d, "PDH", "PDL", "D open", "day");
  return out;
}

/** The last finished US cash session (9:30-16:00 New York time, Monday to Friday) as [from, to) in UTC ms. */
export function lastCash(now: number, holidays: boolean): [number, number] | null {
  for (let d = Math.floor(ny(now) / DAY), n = 0; n < 12; d--, n++) {
    if (wday(d) === 0 || wday(d) === 6 || (holidays && (CLOSED.has(iso(d)) || NO_CASH.has(iso(d))))) continue;
    // New York's clock -> UTC: the offset at noon holds for the whole session (clocks change at night)
    const off = ny(d * DAY + 17 * H) - (d * DAY + 17 * H);
    const from = d * DAY + 9.5 * H - off, to = d * DAY + (holidays && EARLY.has(iso(d)) ? 13 : 16) * H - off;
    if (to <= now) return [from, to];
  }
  return null;
}

/** High, low, POC and the value area (70%) of a session from its 1-minute candles (each one's volume spread over its range). */
export function sessionLevels(bars: Bar[], tick: number): Level[] {
  if (!bars.length) return [];
  const top = hi(bars), bottom = lo(bars);
  const step = Math.max(tick, (top - bottom) / 200);
  const n = Math.floor((top - bottom) / step) + 1;
  const vol = new Float64Array(n);
  for (const b of bars) {
    const i0 = Math.floor((b.l - bottom) / step), i1 = Math.min(n - 1, Math.floor((b.h - bottom) / step));
    for (let i = i0; i <= i1; i++) vol[i] += b.v / (i1 - i0 + 1);
  }
  let poc = 0, sum = 0;
  for (let i = 0; i < n; i++) { sum += vol[i]; if (vol[i] > vol[poc]) poc = i; }
  const out: Level[] = [{ price: top, name: "US H", group: "us" }, { price: bottom, name: "US L", group: "us" }];
  if (!sum) return out;
  let a = poc, z = poc, got = vol[poc];
  while (got < sum * 0.7 && (a > 0 || z < n - 1)) {
    const down = a > 0 ? vol[a - 1] : -1, up = z < n - 1 ? vol[z + 1] : -1;
    if (up >= down) got += vol[++z]; else got += vol[--a];
  }
  const mid = (i: number) => Math.min(top, bottom + (i + 0.5) * step);
  out.push({ price: mid(poc), name: "US POC", group: "us" }, { price: mid(z), name: "US VAH", group: "va" }, { price: mid(a), name: "US VAL", group: "va" });
  return out;
}

/** The latest night before the US open (from 5-minute candles): all of it, and split into Asia (18:00-03:00 New York) and London (03:00-09:30). */
export function nightLevels(bars: Bar[], now: number, cme: boolean): Level[] {
  const cur = cme ? currentDay(now) : tradeDay(now);
  for (let d = cur; d > cur - 6; d--) {
    const mine = bars.filter((b) => tradeDay(b.t) === d && (!cme || cmeOpen(b.t)));
    const at = (b: Bar) => ny(b.t) + 6 * H - d * DAY;
    const night = mine.filter((b) => at(b) < 15.5 * H);
    if (!night.length) continue;
    const out: Level[] = [{ price: hi(night), name: "ONH", group: "night" }, { price: lo(night), name: "ONL", group: "night" }];
    const asia = night.filter((b) => at(b) < 9 * H), london = night.filter((b) => at(b) >= 9 * H);
    if (asia.length) out.push({ price: hi(asia), name: "Asia H", group: "asia" }, { price: lo(asia), name: "Asia L", group: "asia" });
    if (london.length) out.push({ price: hi(london), name: "LDN H", group: "asia" }, { price: lo(london), name: "LDN L", group: "asia" });
    return out;
  }
  return [];
}

/** Levels at (nearly) one price become one line with all their names. Earlier in the list = more important: keeps its price and colour. */
export function merge(levels: Level[]): (Level & { names: string[] })[] {
  const out: (Level & { names: string[] })[] = [];
  for (const l of levels) {
    if (!Number.isFinite(l.price) || l.price <= 0) continue;
    const same = out.find((x) => Math.abs(x.price - l.price) <= l.price * 0.0001);
    if (same) same.names.push(l.name); else out.push({ ...l, names: [l.name] });
  }
  return out;
}
