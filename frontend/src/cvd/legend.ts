// What every mark of the CVD window means, in the chosen language.
import { lang } from "../i18n";

const UK = `
<h2>Легенда</h2>
<h3>Панелі</h3>
<p><b>Ціна</b> зверху (Binance ф'ючерси), під нею <b>CVD кожної біржі</b>: накопичена різниця ринкових покупок і продажів, у монетах. <b>Весь спот</b> і <b>Усі ф'ючерси</b> — суми. Ф'ючерси продають, а спот купує — рух, найімовірніше, на плечах. <b>OI</b> — відкритий інтерес бірж свічками, у підписі зміна за свічку.</p>
<h3>Великі ордери (бульбашки)</h3>
<p><span class="lg dot-f"></span> <b>кільце</b> = ф'ючерси (F), <span class="lg dot-s"></span> <b>заповнений кружок</b> = спот (S). <span class="up">Зелений</span> = купили ринком, <span class="down">фіолетовий</span> = продали. Більший кружок = більша сума. Найбільші («кити») мають підпис: <code>BN F $2.4M</code>.</p>
<h3>Серії</h3>
<p><code class="down">▼ BY F $7.59M</code> над ціною — за хвилину на цій біржі чисті ринкові <b>продажі</b> на таку суму; <code class="up">▲</code> під ціною — <b>покупки</b>. Часто це великий гравець, що розбив ордер на сотні дрібних.</p>
<h3>Стінки (великі лімітки)</h3>
<p><span class="up">Зелена лінія</span> = лімітка на купівлю (бід), <span class="down">фіолетова</span> = на продаж (аск). Товща = більша. Підпис справа (<code>BN S $1.02M</code>) — біржа і сума, поки стоїть.</p>
<p>Як закінчилась: <b>✕</b> і пунктир — <b>зняли</b> без угод, коли ціна була поруч (фейк); <b>●</b> — <b>з'їли</b> угодами (рівень пробитий); <b>→</b> — <b>переставили</b> поруч; <code>втрималась 155</code> — прийняла 155 монет ринком і стоїть.</p>
<h3>Поглинання ◆</h3>
<p>Стінка прийняла великий удар, а ціна не пройшла: <code>BN S взяла 68.5 · OI−</code>. <b>OI+</b> — проти неї відкривали нові позиції (вони в пастці, паливо для руху в інший бік). <b>OI−</b> — це закривались позиції (тейк-профіти, ліквідації): продавці/покупці вигорають. Для спотових стінок береться OI усіх ф'ючерсів.</p>
<p>Далі ромб показує, <b>чи відреагувала ціна</b>: порожній — ще чекаємо; <b>заповнений ✓</b> — ціна відійшла від рівня на 0,15% (поглинання спрацювало); <b>сірий ✗</b> — ціна пройшла крізь рівень або 15 хв нічого не відбувалось. Поглинання без реакції — не привід заходити.</p>
<h3>Hyperliquid</h3>
<p>Для великих ордерів Hyperliquid стрічка показує, що ордер зробив з позицією трейдера: <b>відкрив, додав, скоротив, закрив, перевернувся</b>, і позицію після: розмір, плече, вхід, ціна ліквідації, посилання на адресу.</p>
<h3>Вкладка «Стінки»</h3>
<p>Лімітки, що стоять (до 10 з кожного боку), поглинання і <b>як зазвичай закінчуються стінки кожної біржі</b>, коли до них приходить ціна: скільки втрималися, з'їли, зняли.</p>
<p class="muted">Інші біржі, крім Binance, рахуються, поки це вікно відкрите. Лімітки можна зняти будь-коли: це інструмент аналізу, не фінансова порада.</p>`;

const EN = `
<h2>Legend</h2>
<h3>Panes</h3>
<p><b>Price</b> on top (Binance futures), then the <b>CVD of each exchange</b>: market buys minus market sells, added up, in coins. <b>All spot</b> and <b>All futures</b> are the sums. Futures selling while spot buys usually means a move on leverage. <b>OI</b>: the exchanges' open interest as candles, with the change over the bar.</p>
<h3>Big orders (bubbles)</h3>
<p><span class="lg dot-f"></span> <b>ring</b> = futures (F), <span class="lg dot-s"></span> <b>filled circle</b> = spot (S). <span class="up">Green</span> = bought at market, <span class="down">purple</span> = sold. Bigger = more dollars. The largest ("whales") get a label: <code>BN F $2.4M</code>.</p>
<h3>Streaks</h3>
<p><code class="down">▼ BY F $7.59M</code> above the price: in one minute this exchange's net market <b>selling</b> reached that much; <code class="up">▲</code> below the price: <b>buying</b>. Often a big player splitting his order into hundreds of small ones.</p>
<h3>Walls (big limit orders)</h3>
<p><span class="up">Green line</span> = a resting buy order (bid), <span class="down">purple</span> = a resting sell order (ask). Thicker = bigger. The label on the right (<code>BN S $1.02M</code>): exchange and size, while it stands.</p>
<p>How it ended: <b>✕</b> and dashes = <b>pulled</b> without trades with the price near (fake); <b>●</b> = <b>eaten</b> by trades (the level broke); <b>→</b> = <b>moved</b> close by; <code>held 155</code> = it took 155 coins of market orders and stayed.</p>
<h3>Absorption ◆</h3>
<p>A wall took a big hit and the price did not go through: <code>BN S took 68.5 · OI−</code>. <b>OI+</b>: new positions were opened against it (trapped: fuel for the other way). <b>OI−</b>: positions were closing (take-profits, liquidations): the pressure is running out. Spot walls use the open interest of all futures.</p>
<p>Then the diamond shows <b>whether the price reacted</b>: hollow = still waiting; <b>filled ✓</b> = the price moved 0.15% away from the level (the absorption worked); <b>grey ✗</b> = the price went through, or nothing happened for 15 min. An absorption without a reaction is not a reason to enter.</p>
<h3>Hyperliquid</h3>
<p>For big Hyperliquid orders the tape says what the order did to the trader's position: <b>opened, added to, cut, closed, flipped</b>, and the position after it: size, leverage, entry, liquidation price, with a link to the address.</p>
<h3>Walls tab</h3>
<p>The standing walls (up to 10 a side), absorptions, and <b>how each exchange's walls usually end</b> when the price comes to them: held, eaten, pulled.</p>
<p class="muted">Exchanges other than Binance count while this window is open. Limit orders can be pulled any time: this is a tool for reading the market, not financial advice.</p>`;

export function legendHtml(): string { return lang === "uk" ? UK : EN; }
