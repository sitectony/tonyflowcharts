// History of the CVD window in the browser's own database (IndexedDB): one record per symbol, series and day.
// localStorage holds only a few megabytes; a month of 1-minute data of several exchanges needs more.

const NAME = "tonyflowcharts-cvd", STORE = "days";
let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (!opening) {
    opening = new Promise((res) => {
      try {
        const r = indexedDB.open(NAME, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE);
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
        r.onblocked = () => res(null);
      } catch { res(null); }
    });
  }
  return opening;
}

export const dayOf = (ms: number) => Math.floor(ms / 86_400_000);
const key = (sym: string, id: string, day: number) => `${sym}|${id}|${String(day).padStart(6, "0")}`;

/** Write one day of one series. */
export async function putDay(sym: string, id: string, day: number, rows: unknown[]): Promise<void> {
  const db = await open();
  if (!db) return;
  await new Promise<void>((res) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(rows, key(sym, id, day));
      tx.oncomplete = () => res(); tx.onerror = () => res(); tx.onabort = () => res();
    } catch { res(); }
  });
}

/** All days of one series from `fromDay` on, oldest first. */
export async function getDays<T>(sym: string, id: string, fromDay: number): Promise<T[][]> {
  const db = await open();
  if (!db) return [];
  return new Promise((res) => {
    try {
      const rq = db.transaction(STORE).objectStore(STORE).getAll(IDBKeyRange.bound(key(sym, id, fromDay), `${sym}|${id}|\uffff`));
      rq.onsuccess = () => res(rq.result as T[][]);
      rq.onerror = () => res([]);
    } catch { res([]); }
  });
}

/** Forget every day older than `fromDay` (all symbols). */
export async function prune(fromDay: number): Promise<void> {
  const db = await open();
  if (!db) return;
  try {
    const rq = db.transaction(STORE, "readwrite").objectStore(STORE).openCursor();
    rq.onsuccess = () => {
      const c = rq.result;
      if (!c) return;
      const day = Number(String(c.key).split("|").pop());
      if (day < fromDay) c.delete();
      c.continue();
    };
  } catch { /* nothing to prune */ }
}
