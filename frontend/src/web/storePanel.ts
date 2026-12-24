// Settings: how many days of trades stay on this computer, what is there, and a button to delete it.
import { clearTrades, keepDays, setKeepDays, storageFailed, stored } from "./store";
import { t } from "../i18n";
import { wallIsoMs } from "../tz";

export function initStorePanel() {
  const panel = document.getElementById("store-panel"), pop = document.getElementById("settings-pop");
  if (!panel || !pop) return;
  panel.classList.remove("hidden");
  const keep = document.getElementById("store-keep") as HTMLSelectElement, list = document.getElementById("store-list")!;
  keep.value = String(keepDays());
  const size = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`);
  const at = (ms: number) => { const s = wallIsoMs(ms); return `${s.slice(8, 10)}.${s.slice(5, 7)} ${s.slice(11, 16)}`; };
  const show = async () => {
    if (pop.classList.contains("hidden")) return;
    const rows = [...await stored()].sort((a, b) => b[1][2] - a[1][2]);
    list.replaceChildren(...rows.map(([sym, [a, b, n]]) => {
      const row = document.createElement("div"), left = document.createElement("span"), right = document.createElement("b");
      row.className = "row";
      left.textContent = sym; right.textContent = `${at(a)} – ${at(b)} · ${size(n)}`;
      row.append(left, right);
      return row;
    }));
    if (!rows.length || storageFailed()) {
      const note = document.createElement("div");
      note.className = "pop-note";
      note.textContent = storageFailed() ? t("This browser does not let the site keep data, or there is no room left.") : t("Nothing kept yet.");
      list.append(note);
    }
  };
  new MutationObserver(show).observe(pop, { attributes: true, attributeFilter: ["class"] });
  setInterval(show, 5000);
  const wipe = async () => { await clearTrades(); location.reload(); };
  keep.addEventListener("change", () => {
    const before = keepDays();
    setKeepDays(Number(keep.value));
    if (keep.value === "0") wipe(); else if (!before) location.reload(); // (starts keeping)
  });
  document.getElementById("store-clear")!.addEventListener("click", () => { if (confirm(t("Delete all kept trades? The chart will download them again."))) wipe(); });
  // ask the browser not to throw the data away when the disk gets full (Chrome decides by itself, without a question)
  if (keepDays() > 0 && !/firefox/i.test(navigator.userAgent)) navigator.storage?.persist?.().catch(() => { /* fine */ });
}
