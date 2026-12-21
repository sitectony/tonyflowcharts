// First visit: five short notes pointing at the parts of the CVD window.
import { lang } from "../i18n";

const STEPS: [string, string, string][] = [ // [element, Ukrainian, English]
  ["#chart", "Це вікно — все, що не вміщається на основному графіку: зверху ціна, під нею <b>CVD кожної біржі</b>, <b>відкритий інтерес</b> і <b>премія Coinbase</b>. Ф'ючерси продають, а спот купує? Тут це видно одразу.",
    "This window holds what does not fit on the main chart: price on top, then the <b>CVD of each exchange</b>, <b>open interest</b> and the <b>Coinbase premium</b>. Futures selling while spot buys? You see it here at once."],
  ["#ex-btn", "<b>Біржі</b>: які панелі показувати, фільтр великих ордерів, стінки, алерти в Telegram і скільки днів зберігати історію.",
    "<b>Exchanges</b>: which panes to show, the big order filter, walls, Telegram alerts and how many days of history to keep."],
  ["#tape-btn", "<b>Стрічка</b>: великі ордери всіх бірж і серії (сотні дрібних ордерів в один бік). Вкладка <b>Стінки</b> — великі лімітки і чим вони закінчились.",
    "<b>Tape</b>: big orders of every exchange and streaks (hundreds of small orders one way). The <b>Walls</b> tab: big limit orders and how they ended."],
  ["#legend-btn", "<b>?</b> — легенда: що означає кожна позначка (кружки, ▲▼, лінії, ✕ ● →, ◆ з OI).",
    "<b>?</b> is the legend: what every mark means (circles, ▲▼, lines, ✕ ● →, ◆ with OI)."],
  ["#stream-btn", "<b>Стрім</b> робить усе крупнішим, щоб глядачам на телефоні було видно. А кнопка <b>Стінки</b> на основному графіку малює лімітки й там, поки це вікно відкрите.",
    "<b>Stream</b> makes everything bigger for viewers on a phone. The <b>Walls</b> button on the main chart draws the walls there too, while this window is open."],
];

export function tour(force = false) {
  try { if (!force && localStorage.getItem("tfc-cvd-tour") === "done") return; } catch { /* show it */ }
  let i = 0;
  const box = document.createElement("div");
  box.className = "tour";
  document.body.appendChild(box);
  const ring = document.createElement("div");
  ring.className = "tour-ring";
  document.body.appendChild(ring);
  const end = () => { box.remove(); ring.remove(); try { localStorage.setItem("tfc-cvd-tour", "done"); } catch { /* fine */ } };
  const show = () => {
    const [sel, uk, en] = STEPS[i];
    const el = document.querySelector(sel) as HTMLElement | null;
    const r = el?.getBoundingClientRect();
    box.innerHTML = `<div class="tour-n">${i + 1} / ${STEPS.length}</div><div>${lang === "uk" ? uk : en}</div>` +
      `<div class="tour-b"><button class="btn" data-a="skip">${lang === "uk" ? "Пропустити" : "Skip"}</button>` +
      `<button class="btn active" data-a="next">${i === STEPS.length - 1 ? (lang === "uk" ? "Готово" : "Done") : (lang === "uk" ? "Далі" : "Next")}</button></div>`;
    if (r && sel !== "#chart") {
      ring.style.cssText = `display:block;left:${r.left - 4}px;top:${r.top - 4}px;width:${r.width + 8}px;height:${r.height + 8}px`;
      const left = Math.min(Math.max(8, r.left), innerWidth - 340);
      box.style.cssText = `left:${left}px;top:${r.bottom + 12}px`;
    } else {
      ring.style.display = "none";
      box.style.cssText = `left:${Math.max(8, innerWidth / 2 - 170)}px;top:${innerHeight / 3}px`;
    }
  };
  box.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).dataset.a;
    if (a === "skip") end();
    if (a === "next") { if (++i >= STEPS.length) end(); else show(); }
  });
  show();
}
