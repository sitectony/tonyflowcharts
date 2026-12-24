// Interface language: English or Ukrainian (TonyFlowCharts).
// The pages are written in English; in Ukrainian every text, tooltip and placeholder that matches a phrase below is
// swapped, also for parts the scripts add later (a MutationObserver). Scripts can also ask t("phrase").

export type Lang = "en" | "uk";

function pick(): Lang {
  try {
    const v = localStorage.getItem("tfc-lang");
    if (v === "en" || v === "uk") return v;
  } catch { /* no storage */ }
  const nav = (navigator.languages?.[0] || navigator.language || "").toLowerCase();
  return nav.startsWith("uk") || nav.startsWith("ru") ? "uk" : "en";
}
export const lang: Lang = pick();

export function setLang(l: Lang) {
  try { localStorage.setItem("tfc-lang", l); } catch { /* fine */ }
  location.reload();
}

/** A phrase in the chosen language; {name} parts are filled from vars. */
export function t(en: string, vars?: Record<string, string | number>): string {
  let s = lang === "uk" ? (UK[en] ?? en) : en;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

const UK: Record<string, string> = {
  // ---------------------------------------------------------------- main chart: toolbar
  "Symbol": "Монета",
  "Local data: show order flow from trade files on your own disk": "Локальні дані: ордер-флоу з файлів угод на вашому диску",
  "From": "З", "To": "До", "to": "до",
  "First day (UTC)": "Перший день (UTC)", "Last day (UTC)": "Останній день (UTC)",
  "Load": "Завантажити",
  "Turn every candle into a footprint (bid x ask volume per price row)": "Кожна свічка стає футпринтом (обсяг продажів і покупок на кожному рівні ціни)",
  "Footprint": "Футпринт", "Footprint settings": "Налаштування футпринту",
  "Price height of each footprint row. Auto adapts to the zoom level.": "Висота рядка футпринту в ціні. Auto підлаштовується під масштаб.",
  "Row size": "Висота рядка",
  "Highlight when one side is this many times bigger than the other side, diagonally": "Підсвічувати, коли одна сторона у стільки разів більша за іншу (по діагоналі)",
  "Imbalance": "Імбаланс",
  "Show big trades as bubbles": "Великі угоди бульбашками",
  "Big trades": "Великі угоди", "Big trade settings": "Налаштування великих угод",
  "Filter": "Фільтр", "Automatic": "Автоматично", "Manual": "Вручну", "Strength": "Сила",
  "More bubbles: the biggest 0.05% of each day's orders": "Більше бульбашок: найбільші 0,05% ордерів дня",
  "The biggest 0.01% of each day's orders": "Найбільші 0,01% ордерів дня",
  "Only the biggest: 0.005% of each day's orders": "Лише найбільші: 0,005% ордерів дня",
  "Low": "Слабкі", "Medium": "Середні", "Strong": "Сильні",
  "Size": "Розмір", "min": "мін", "Minimum order size": "Мінімальний розмір ордера",
  "no max": "без макс.", "Maximum order size (empty = no maximum)": "Максимальний розмір ордера (порожньо = без обмеження)",
  "Show size as text": "Показувати розмір текстом",
  "one fill": "одна угода", "several fills green = buyers, red = sellers": "кілька угод · зелений = покупці, червоний = продавці",
  "Moving averages of the close": "Ковзні середні за закриттям", "MA": "MA",
  "Moving average settings": "Налаштування ковзних", "Moving averages": "Ковзні середні",
  "Of the close, on the chart's timeframe. In a replay and live they only use what has happened so far.": "За закриттям, на таймфреймі графіка. У реплеї та наживо враховують лише те, що вже сталося.",
  "Volume weighted average price with standard deviation bands": "Середня ціна, зважена за обсягом, зі смугами відхилень",
  "VWAP settings": "Налаштування VWAP", "Type": "Тип",
  "Resets every day at 00:00 UTC": "Скидається щодня о 00:00 UTC", "Session": "Сесія",
  "The last N minutes, hours or days": "Останні N хвилин, годин або днів", "Rolling": "Ковзний",
  "Last": "Останні", "minutes": "хвилин", "hours": "годин", "days": "днів", "Bands": "Смуги",
  "Volume and delta profiles": "Профілі обсягу й дельти", "Profiles": "Профілі",
  "Draw a custom profile: drag across the time range on the chart (Esc cancels)": "Намалювати свій профіль: протягніть по часу на графіку (Esc — скасувати)",
  "Profile settings": "Налаштування профілів",
  "Total volume per price": "Загальний обсяг на кожній ціні", "Volume": "Обсяг",
  "Sell (bid) and buy (ask) volume per price": "Продажі (бід) і покупки (аск) на кожній ціні",
  "Buy minus sell volume per price": "Покупки мінус продажі на кожній ціні", "Delta": "Дельта",
  "Delta next to total volume": "Дельта поруч із загальним обсягом",
  "Show": "Показувати",
  "One profile per UTC day": "Один профіль на день (UTC)", "Each day": "Кожен день",
  "One profile per US cash session: 9:30-16:00 New York time (summer and winter time), Monday to Friday": "Один профіль на американську сесію: 9:30–16:00 за Нью-Йорком, понеділок–п'ятниця",
  "US session": "Сесія США",
  "The candles on screen, at the right edge": "Свічки на екрані, біля правого краю", "Visible": "Видимий",
  "Day and US session profiles of only the last days (the newest one counts as 1)": "Профілі днів і сесій США лише за останні дні (найновіший рахується як 1)",
  "all loaded days": "усі завантажені дні", "1 day": "1 день", "2 days": "2 дні", "3 days": "3 дні", "5 days": "5 днів", "7 days": "7 днів",
  "14 days": "14 днів", "30 days": "30 днів",
  "Custom": "Свій", "Draw": "Малювати",
  "Remove the last custom profile": "Прибрати останній свій профіль", "Remove last": "Прибрати останній",
  "Remove all custom profiles": "Прибрати всі свої профілі", "Clear": "Очистити",
  "Share of the volume around the POC that forms the value area": "Частка обсягу навколо POC, що утворює зону вартості",
  "Value area": "Зона вартості",
  "Price height of each profile row. Auto adapts to the zoom level.": "Висота рядка профілю в ціні. Auto підлаштовується під масштаб.",
  "A day's POC line continues to the right until price trades there again": "Лінія POC дня тягнеться вправо, доки ціна туди не повернеться",
  "Extend untested POCs": "Продовжувати неторкнуті POC",
  "VAH / VAL brighter = value area": "VAH / VAL · яскравіше = зона вартості",
  "Show or hide indicator panes": "Показати або сховати панелі індикаторів",
  "CVD (cumulative volume delta)": "CVD (кумулятивна дельта)", "Starts at zero": "Починається з нуля",
  "One running total over the whole loaded range": "Один наростаючий підсумок на весь завантажений період",
  "From range start": "З початку періоду",
  "Back to zero at 00:00 UTC every day": "Щодня з нуля о 00:00 UTC", "Reset daily": "Щодня з нуля",
  "Open Interest": "Відкритий інтерес",
  "History, replay or live": "Історія, реплей або наживо",
  "History: the days you loaded": "Історія: завантажені дні", "History": "Історія",
  "Replay: play a day back as it happened": "Реплей: прокрутити день так, як він ішов", "Replay": "Реплей",
  "Live data from Binance, trade by trade": "Живі дані Binance, угода за угодою", "Live": "Наживо",
  "Bar replay: play a day back as it happened": "Реплей свічок: прокрутити день так, як він ішов",
  "CVD by exchange in a separate window: Binance spot, Bybit, OKX, Coinbase, Hyperliquid": "CVD бірж в окремому вікні: Binance спот, Bybit, OKX, Coinbase, Hyperliquid",
  "Big limit orders (walls) of five exchanges on this chart, from the CVD window": "Великі лімітки (стінки) п'яти бірж на цьому графіку, з вікна CVD",
  "Walls: waiting for the CVD window (it finds them)": "Стінки: чекаю вікно CVD (лімітки знаходить воно)",
  "Walls": "Стінки",
  "Price alerts: a sound (and Telegram) when live trades reach a level. Alt+A puts one at the cursor.": "Алерти: звук (і Telegram), коли ціна доходить до рівня. Alt+A ставить алерт під курсором.",
  "🔔︎ Alerts": "🔔︎ Алерти", "Price alerts": "Алерти ціни", "Price": "Ціна", "e.g. 45250": "напр. 45250",
  "Add": "Додати", "Or press": "Або натисніть",
  "with the mouse over the chart: an alert at the cursor's price. An alert fires once when live trades reach its level (wicks too), then stays as \"fired\" until you arm it again.": "з мишею над графіком: алерт на ціні курсора. Алерт спрацьовує один раз, коли угоди доходять до рівня (тінями теж), і лишається «спрацював», доки ви не ввімкнете його знову.",
  "A message when a big trade of at least this strength appears live (the same Low / Medium / Strong as the bubbles)": "Повідомлення, коли з'являється велика угода не слабша за цю (ті самі Слабкі / Середні / Сильні, що й бульбашки)",
  "Alert from": "Алерт від", "off": "вимк.", "Low and up": "Слабкі й більші", "Medium and up": "Середні й більші", "Strong only": "Лише сильні",
  "Low = the day's biggest 0.05% of orders, Medium 0.01%, Strong 0.005%. Trades close together come as one message. Early in the UTC day (few orders yet) the bar is lower, so more of them alert.": "Слабкі = найбільші 0,05% ордерів дня, Середні 0,01%, Сильні 0,005%. Угоди поруч приходять одним повідомленням. На початку доби (UTC) ордерів ще мало, тому поріг нижчий і алертів більше.",
  "Open interest": "Відкритий інтерес",
  "A message when open interest rises or falls this much within the window": "Повідомлення, коли відкритий інтерес зростає чи падає настільки за цей час",
  "Alert": "Алерт", "Change": "Зміна", "% in": "% за", "1 min": "1 хв", "5 min": "5 хв", "15 min": "15 хв",
  "Direction": "Напрямок", "rise or fall": "ріст або падіння", "rise (new positions)": "ріст (нові позиції)", "fall (closing, liquidations)": "падіння (закриття, ліквідації)",
  "How alerts reach you": "Як приходять алерти", "A short chime, made by this page": "Короткий сигнал від цієї сторінки",
  "Sound": "Звук", "Test sound": "Перевірити звук", "Telegram": "Telegram", "Send alerts": "Надсилати алерти",
  "The long line @BotFather gives you, like 123456789:AAH...": "Довгий рядок, який дає @BotFather, на кшталт 123456789:AAH...",
  "Bot token": "Токен бота", "Chat id": "Chat id", "press Find": "натисніть Знайти",
  "Finds your chat from the last message you sent to the bot": "Знаходить ваш чат за останнім повідомленням боту",
  "Find": "Знайти", "Send test": "Надіслати тест", "Setup, once: in Telegram open": "Налаштування, один раз: у Telegram відкрийте",
  ", send": ", надішліть", ", pick a name, and paste the token it gives you above. Then open your new bot, press": ", оберіть назву й вставте вище токен, який він дасть. Потім відкрийте свого бота, натисніть",
  "Start": "Start", ", and press": ", і натисніть", "here.": "тут.",
  "Order book ladder (DOM), live mode only": "Стакан (DOM), лише наживо", "DOM": "Стакан",
  "Liquidity heatmap (beta), live mode only": "Теплова карта ліквідності (бета), лише наживо", "Heatmap": "Теплова карта", "(beta)": "(бета)",
  "Heatmap settings": "Налаштування теплової карти", "Liquidity heatmap (beta)": "Теплова карта ліквідності (бета)",
  "How bright smaller resting orders are. Higher shows more of the book.": "Наскільки яскраві менші лімітки. Більше значення показує більше стакану.",
  "Liquidity contrast": "Контраст ліквідності",
  "How soon the biggest resting orders reach full brightness. Higher makes more levels stand out as walls.": "Як швидко найбільші лімітки стають максимально яскравими. Більше значення — більше рівнів виглядають як стінки.",
  "Top contrast": "Контраст вершин",
  "Settings": "Налаштування", "Text size": "Розмір тексту",
  "Size of all text in the app (saved in this browser)": "Розмір усього тексту (зберігається в цьому браузері)",
  "Time zone": "Часовий пояс",
  "The time zone the chart shows times in (saved in this browser). Days, daily VWAP and daily profiles still start at 00:00 UTC.": "Часовий пояс графіка (зберігається в цьому браузері). Дні, денний VWAP і денні профілі все одно починаються о 00:00 UTC.",
  "Saved in this browser.": "Зберігається в цьому браузері.",
  "Show or hide timeframes, features and panes": "Показати чи сховати таймфрейми, функції й панелі",
  "Connecting": "Підключення",
  "Time from Binance sending a trade until it reached this computer": "Час від відправки угоди Binance до цього комп'ютера",
  "Binance's clock, in the time zone chosen in the settings": "Час Binance у часовому поясі з налаштувань",
  "How many days before today to show (they load from the archives)": "Скільки днів до сьогодні показати (завантажуються з архівів)",
  "Days back": "Днів назад", "today only": "лише сьогодні",
  "How far back footprints, big trades and profiles are filled in trade by trade. Older time shows 1-minute candles only.": "На скільки назад футпринти, великі угоди й профілі заповнюються угода за угодою. Раніше — лише 1-хвилинні свічки.",
  "Fill last": "Заповнити останні", "1 hour": "1 година", "2 hours": "2 години", "4 hours": "4 години", "8 hours": "8 годин", "12 hours": "12 годин", "24 hours": "24 години",
  "whole gap": "весь проміжок",
  "Filling footprints, big trades and profiles from Binance": "Заповнюю футпринти, великі угоди й профілі з Binance",
  "Striped on the chart: only 1-minute candles so far. Footprints, big trades, profiles, VWAP bands and CVD wicks are incomplete there until it is filled in. Newest hours come first.": "Заштриховане на графіку: поки лише 1-хвилинні свічки. Футпринти, великі угоди, профілі, смуги VWAP і тіні CVD там неповні, доки не заповниться. Спершу найновіші години.",
  "All data loaded": "Усі дані завантажено",
  "All data loaded: every trade since the newest archive is here, so footprints, big trades, profiles and VWAP are complete.": "Усі дані завантажено: тут кожна угода від найновішого архіву, тож футпринти, великі угоди, профілі й VWAP повні.",
  "Exit live": "Вийти з живого", "Back to the start point": "Назад до точки старту", "Play / pause (Space)": "Пуск / пауза (Пробіл)",
  "▶︎ Play": "▶︎ Пуск", "One candle forward (Right arrow)": "Одна свічка вперед (стрілка вправо)", "⏭︎ Candle": "⏭︎ Свічка",
  "Times real time; can be changed while it plays": "У скільки разів швидше реального часу; можна міняти під час відтворення", "Speed": "Швидкість",
  "Replay start, for example 10 Oct 2025 21:00:00 (in the time zone chosen in the settings)": "Початок реплею, наприклад 10 Oct 2025 21:00:00 (у часовому поясі з налаштувань)",
  "Start (UTC)": "Початок (UTC)", "Start here": "Почати тут",
  "Then click a candle: the replay starts at its open": "Потім клацніть свічку: реплей почнеться з її відкриття", "Pick a candle": "Обрати свічку",
  "The replay has reached the present: continue live": "Реплей дійшов до теперішнього: продовжити наживо", "● Go live": "● Наживо", "Exit replay": "Вийти з реплею",
  "Drawing tools": "Інструменти малювання",
  "Pointer: select, move and reshape drawings (Esc)": "Вказівник: вибрати, рухати й змінювати малюнки (Esc)",
  "Trend line: two clicks, or drag": "Лінія тренду: два кліки або протягнути",
  "Horizontal line: one click": "Горизонтальна лінія: один клік",
  "Horizontal ray: one click (runs to the right)": "Горизонтальний промінь: один клік (іде вправо)",
  "Rectangle: two clicks, or drag": "Прямокутник: два кліки або протягнути",
  "Measure: two clicks, or drag. Price, %, ticks, candles, time, volume and delta between two points": "Лінійка: два кліки або протягнути. Ціна, %, тіки, свічки, час, обсяг і дельта між двома точками",
  "Long position: click at the entry, then drag the target, stop and right edge": "Лонг: клік на вході, потім тягніть тейк, стоп і правий край",
  "Short position: click at the entry, then drag the target, stop and right edge": "Шорт: клік на вході, потім тягніть тейк, стоп і правий край",
  "Text note: click, type, Enter": "Текст: клік, пишіть, Enter",
  "Magnet: snap to candle open, high, low and close": "Магніт: прилипати до відкриття, максимуму, мінімуму й закриття свічки",
  "Clear all drawings of this symbol": "Видалити всі малюнки цієї монети", "Bring the cleared drawings back": "Повернути видалені малюнки", "Undo": "Повернути",
  "Back to the newest candle": "До найновішої свічки", "Latest ⇥": "Остання ⇥", "Loading...": "Завантаження...", "Cancel": "Скасувати",
  "Order book": "Стакан", "Price grouping: one row per this much price": "Групування ціни: один рядок на такий крок",
  "Sells / Buys: traded at market at each price during the last...": "Продажі / покупки ринком на кожній ціні за останні...",
  "Centre on the price again (C)": "Знову по центру ціни (C)", "Centre": "Центр", "Hide the ladder": "Сховати стакан",
  "Local data": "Локальні дані", "Close": "Закрити",
  "Historical · Binance USDT-M futures (data.binance.vision)": "Історія · ф'ючерси Binance USDT-M (data.binance.vision)",
  "Times in UTC": "Час в UTC", "How to use TonyFlowCharts (opens the README)": "Як користуватися TonyFlowCharts (відкриває README)", "Help": "Довідка",
  "TonyFlow on YouTube": "TonyFlow на YouTube", "Order flow, calculators and reviews": "Ордер-флоу, калькулятори та огляди",
  "TonyFlowCharts is built on StrixCharts by Strix Systems": "TonyFlowCharts побудований на StrixCharts від Strix Systems",
  "based on StrixCharts": "на основі StrixCharts",

  // ---------------------------------------------------------------- CVD window
  "CVD by exchange · TonyFlowCharts": "CVD бірж · TonyFlowCharts",
  "Follow the symbol chosen in the main window": "Переходити на монету, обрану в головному вікні",
  "follow chart": "за графіком", "Reset": "Обнулення",
  "Where the cumulative delta starts from zero": "Звідки кумулятивна дельта починається з нуля",
  "daily (00:00 UTC)": "щодня (00:00 UTC)", "never": "ніколи",
  "Big orders and walls": "Великі ордери і стінки", "Tape": "Стрічка", "Exchanges ▾": "Біржі ▾",
  "Big orders": "Великі ордери",
  "Which orders are shown: by size in dollars, or against each exchange's own orders": "Які ордери показувати: за розміром у доларах або відносно звичних ордерів кожної біржі",
  "spot": "спот", "futures": "ф'ючерси", "labels on whales": "підписи на китах",
  "A minute of unusual net market buying or selling on one exchange, even when made of many small orders": "Хвилина незвично сильних чистих ринкових покупок чи продажів на одній біржі, навіть із багатьох дрібних ордерів",
  "streaks (many small orders, one direction)": "серії (багато дрібних ордерів в один бік)",
  "Filled circle = spot (S), ring = futures (F). Green = bought, purple = sold. Every order from $100K (and the top 1% of each exchange) is kept, so a new filter applies to the whole history at once.": "Заповнений кружок = спот (S), кільце = ф'ючерси (F). Зелений = купили, фіолетовий = продали. Кожен ордер від $100K (і топ 1% кожної біржі) зберігається, тож новий фільтр одразу діє на всю історію.",
  "Walls (big limit orders)": "Стінки (великі лімітки)",
  "show ended walls (✕ pulled, ● eaten, → moved)": "показувати завершені стінки (✕ зняли, ● з'їли, → переставили)",
  "Line = a big limit order, thicker = bigger, green = bid, purple = ask. \"held\" = it took market orders and stayed. ◆ = absorption, with what the open interest did. The Walls tab lists the standing ones and how each exchange's walls usually end.": "Лінія = велика лімітка, товща = більша, зелена = бід, фіолетова = аск. «втрималась» = прийняла ринкові ордери і стоїть. ◆ = поглинання, з тим, що зробив відкритий інтерес. Вкладка «Стінки» показує лімітки, що стоять, і як зазвичай закінчуються стінки кожної біржі.",
  "Keep in this browser": "Зберігати в браузері",
  "Binance comes with about two days of history. The other exchanges count while this window is open, and everything is kept in this browser for the days chosen above. Sizes are in the coin (for 1000PEPE in lots of 1000 PEPE), so the panes compare directly.": "Binance приходить з історією приблизно за дві доби. Інші біржі рахуються, поки вікно відкрите, і все зберігається в браузері на обрану кількість днів. Обсяги в монетах (для 1000PEPE — лотами по 1000 PEPE), тож панелі можна порівнювати напряму.",
  "Price · Binance futures": "Ціна · Binance ф'ючерси",
  "Binance futures": "Binance ф'ючерси", "Binance spot": "Binance спот", "Bybit futures": "Bybit ф'ючерси", "Bybit spot": "Bybit спот",
  "OKX futures": "OKX ф'ючерси", "OKX spot": "OKX спот", "Coinbase spot": "Coinbase спот", "Hyperliquid": "Hyperliquid",
  "All spot": "Весь спот", "All futures": "Усі ф'ючерси", "OI all futures": "OI усі ф'ючерси",
  "Cumulative delta": "Кумулятивна дельта",
  "connecting…": "підключення…", "live": "наживо", "not listed": "немає на біржі", "reconnecting…": "перепідключення…",
  "{n} exchanges live": "бірж наживо: {n}", "bar": "свічка",
  "from $100K": "від $100K", "from $250K": "від $250K", "from $500K": "від $500K", "from $1M": "від $1M", "from $5M": "від $5M",
  "top 1% of each exchange": "топ 1% кожної біржі", "top 0.5% of each exchange": "топ 0,5% кожної біржі", "top 0.2% of each exchange": "топ 0,2% кожної біржі",
  "auto (4x the book around)": "авто (у 4 рази більше за стакан навколо)",
  "Big from: {th}": "Великі від: {th}",
  "Each exchange's level is learnt from its first few hundred orders…": "Поріг кожної біржі визначається за її першими кількома сотнями ордерів…",
  "Big orders are switched off (Exchanges menu).": "Великі ордери вимкнені (меню Біржі).",
  "No orders of this size yet. Lower the filter in Exchanges → Big orders.": "Ордерів такого розміру ще не було. Зменште фільтр у Біржі → Великі ордери.",
  "BUY streak": "серія покупок", "SELL streak": "серія продажів",
  "net market buying in one minute · {s} s · {n} trades": "чисті ринкові покупки за хвилину · {s} с · {n} угод",
  "net market selling in one minute · {s} s · {n} trades": "чисті ринкові продажі за хвилину · {s} с · {n} угод",
  "opened {side}": "відкрив {side}", "added to {side} (was {was})": "додав до {side} (було {was})", "cut {side} (was {was})": "скоротив {side} (було {was})",
  "closed {side} of {was}": "закрив {side} на {was}", "flipped {from} {was} → {to}": "перевернувся: {from} {was} → {to}", "no position": "без позиції",
  "now {side} {size}": "тепер {side} {size}", "entry": "вхід", "liq.": "ліквід.", "cross": "крос", "isolated": "ізольована",
  "long": "лонг", "short": "шорт",
  "Big orders appear here. Each exchange first needs a few hundred orders to know what \"big\" means for it.": "Тут з'являються великі ордери. Кожній біржі спершу потрібно кілька сотень ордерів, щоб зрозуміти, що для неї «великий».",
  "took {q}": "взяла {q}", "iceberg": "айсберг", "held": "втрималась", "new": "нова", "{m} min": "{m} хв",
  "No big asks within 1.5%.": "Великих асків у межах 1,5% немає.", "No big bids within 1.5%.": "Великих бідів у межах 1,5% немає.",
  "Absorption": "Поглинання", "How walls end when the price comes": "Чим закінчуються стінки, коли приходить ціна",
  "A wall that takes a big hit and stays shows here, with what the open interest did.": "Тут з'являється стінка, яка прийняла великий удар і стоїть, разом з тим, що зробив відкритий інтерес.",
  "Counted while this window is open: a few touches per exchange are needed.": "Рахується, поки вікно відкрите: потрібно кілька дотиків на кожній біржі.",
  "bid absorbed": "бід поглинув", "ask absorbed": "аск поглинув",
  "OI +{x}%: new positions against it": "OI +{x}%: проти неї відкривали нові позиції", "OI {x}%: positions closing (take-profits)": "OI {x}%: позиції закриваються (тейк-профіти)", "OI flat": "OI без змін",
  "bids": "біди", "asks": "аски", "held {p}%": "втрималися {p}%", "eaten {p}%": "з'їли {p}%", "pulled {p}%": "зняли {p}%",
  "Legend": "Легенда",
  "After your winning exits, the price went on this far your way within 2 hours (on average)": "Після ваших прибуткових виходів ціна в середньому йшла ще стільки у ваш бік протягом 2 годин",
  "Left after the exit": "Недобрано після виходу", "best in the trade {r}": "максимум в угоді {r}", "after the exit {r} more": "після виходу ще {r}", "Levels": "Рівні", "D open": "відкр. дня", "W open": "відкр. тижня",
  "Levels of the last day, week, month and US session, named on the chart": "Рівні минулого дня, тижня, місяця й американської сесії, підписані на графіку",
  "Zero prints": "Zero принти", "Show zero prints": "Показувати zero принти", "How many": "Скільки", "Few, big ones": "Мало, лише великі", "Many": "Багато",
  "Prices inside a candle where one side did not trade at all: green = nobody sold, purple = nobody bought. A zone ends when the price comes back to it. Works on plain candles too.": "Ціни всередині свічки, де одна сторона взагалі не торгувала: зелене — ніхто не продавав, фіолетове — ніхто не купував. Зона закінчується, коли ціна до неї повертається. Працює і на звичайних свічках.",
  "How big a hole must be to be shown": "Наскільки великою має бути діра, щоб її показати",
  "Also those the price came back to": "І ті, до яких ціна вже повернулась",
  "Waiting for trades (live or replay).": "Чекаю на угоди (live або повтор).",
  "{n} zones in {c} candles, price came back to {b}. Row {r}.": "{n} зон у {c} свічках, ціна повернулась до {b}. Рядок {r}.",
  "History on this computer": "Історія на цьому комп'ютері", "Keep trades": "Зберігати угоди", "do not keep": "не зберігати",
  "today and 1 day": "сьогодні й 1 день", "today and 3 days": "сьогодні й 3 дні", "today and 5 days": "сьогодні й 5 днів",
  "Downloaded trades are kept in this browser: a reopened or duplicated tab takes them from here instead of downloading them again": "Завантажені угоди лишаються в цьому браузері: нова чи дубльована вкладка бере їх звідси, а не качає знову",
  "Delete kept trades": "Видалити збережені угоди", "Delete all kept trades of all symbols. Open interest stays.": "Видалити збережені угоди всіх монет. Відкритий інтерес лишиться.",
  "New trades are added only while a tab of the chart is open. Time when it was closed is shown from 1-minute candles until you fill it.": "Нові угоди додаються, лише поки відкрита вкладка графіка. Час, коли вона була закрита, видно з 1-хвилинних свічок, доки його не довантажити.",
  "This browser does not let the site keep data, or there is no room left.": "Браузер не дає сайту зберігати дані або бракує місця.",
  "Nothing kept yet.": "Поки нічого не збережено.", "Delete all kept trades? The chart will download them again.": "Видалити всі збережені угоди? Графік завантажить їх знову.",
  "saved only": "лише збережене", "saved trades only": "лише збережені угоди", "4 days": "4 дні",
  "Signals": "Сигнали", "Absorption signals": "Сигнали поглинання", "Absorption signals on several coins at once, also to Telegram": "Сигнали поглинання одразу по кількох монетах, також у Telegram",
  "Watch and send alerts": "Стежити й надсилати сповіщення", "1 candle": "1 свічка", "2 in a row": "2 підряд", "3 in a row": "3 підряд",
  "usual": "звичайні", "strong": "сильні", "very strong": "дуже сильні", 
  "How many absorbed candles in a row": "Скільки поглинутих свічок підряд",
  "How strong each candle must be: volume against the usual one, one-sided delta, change of open interest": "Наскільки сильною має бути кожна свічка: об'єм проти звичайного, перекіс дельти, зміна відкритого інтересу",
  "rises: new positions absorbed": "росте: поглинають нові позиції", "falls: closing, liquidations": "падає: закриття, ліквідації", "both": "обидва",
  "long and short": "лонг і шорт", "long only": "лише лонг", "short only": "лише шорт",
  "Only after the 12-hour high or low was taken": "Лише після зняття хаю чи лоу 12 годин",
  "Only when in the last 3 hours the price went beyond the low (for shorts: the high) of the 12 hours before, and came back": "Лише якщо за останні 3 години ціна сходила за лоу (для шорта: хай) попередніх 12 годин і повернулась",
  "What happened after them": "Що було після них", "Clear the list": "Очистити список",
  "Works while a tab of the chart is open; 1-minute signals start about 5 minutes after it opens. Sound and Telegram are set in Alerts.": "Працює, поки відкрита вкладка графіка; хвилинні сигнали починаються приблизно через 5 хвилин після відкриття. Звук і Telegram налаштовуються в «Алертах».",
  "new shorts absorbed": "поглинають нові шорти", "new longs absorbed": "поглинають нові лонги",
  "selling absorbed, positions closing": "поглинають продажі, позиції закриваються", "buying absorbed, positions closing": "поглинають покупки, позиції закриваються",
  "{n} candles in a row": "{n} свічки підряд", "delta": "дельта", "volume": "об'єм",
  "low of the first candle": "лоу першої свічки", "high of the first candle": "хай першої свічки",
  "After the 12-hour low was taken": "Після зняття лоу 12 годин", "After the 12-hour high was taken": "Після зняття хаю 12 годин",
  "Off.": "Вимкнено.", "Another tab is watching.": "Стежить інша вкладка.", "Watching {c} coins.": "Стежу, монет: {c}.", "Connecting...": "З'єднуюсь...",
  "About {n} signals a day with these settings": "Приблизно {n} сигналів на день із цими налаштуваннями", " (fewer: only after a sweep)": " (менше: лише після зняття)",
  "Delete the list of signals and its score?": "Видалити список сигналів і статистику?", "All": "Усі", "Taken by you": "Взяті тобою", "took it": "взяв",
  "Open this coin": "Відкрити цю монету", "Best move before the stop, in stops. ✕ = the stop was reached, … = still running": "Найкращий рух до стопа, у стопах. ✕ — стоп зачепило, … — ще триває",
  "Which levels to show": "Які рівні показувати",
  "Day: high, low, open": "День: хай, лоу, відкриття", "Week: high, low, open": "Тиждень: хай, лоу, відкриття", "Month: high, low": "Місяць: хай, лоу",
  "US session: high, low, POC": "Сесія США: хай, лоу, POC", "US session: VAH, VAL": "Сесія США: VAH, VAL", "Night: high, low": "Ніч: хай, лоу", "Asia and London: high, low": "Азія й Лондон: хай, лоу",
  "PDH, PDL: high and low of the last finished day, and today's open": "PDH, PDL: хай і лоу останнього завершеного дня та відкриття поточного",
  "PWH, PWL: high and low of last week, and this week's open": "PWH, PWL: хай і лоу минулого тижня та відкриття поточного",
  "PMH, PML: high and low of last month": "PMH, PML: хай і лоу минулого місяця",
  "The last finished US cash session, 9:30-16:00 New York time": "Остання завершена американська сесія, 9:30–16:00 за Нью-Йорком",
  "Value area (70% of the volume) of the same US session": "Зона вартості (70% обсягу) тієї ж американської сесії",
  "ONH, ONL: from 18:00 to 9:30 New York time": "ONH, ONL: з 18:00 до 9:30 за Нью-Йорком",
  "Asia 18:00-3:00, London 3:00-9:30 New York time": "Азія 18:00–3:00, Лондон 3:00–9:30 за Нью-Йорком",
  "In NQ prices": "У цінах NQ", "NQ now": "NQ зараз", "Set": "Задати", "On the chart now": "Зараз на графіку",
  "Set {h} h ago. Set it again once a day and when the contract rolls.": "Задано {h} год тому. Оновлюйте раз на день і після зміни контракту.",
  "Type the NQ price you see now: every level then also shows its NQ price.": "Введіть ціну NQ, яку бачите зараз: кожен рівень покаже й ціну в NQ.",
  "This does not look like an NQ price. Check the number.": "Це не схоже на ціну NQ. Перевірте число.",
  "No answer from Binance. Try again.": "Binance не відповідає. Спробуйте ще раз.",
  "✓ price moved away": "✓ ціна відійшла від рівня", "✗ price went through": "✗ ціна пройшла крізь", "✗ no reaction in 15 min": "✗ без реакції 15 хв",
  "waiting for a reaction…": "чекаю реакцію…", "after the price reacts (✓)": "коли ціна відреагує (✓)", "at once": "одразу",
  "Journal": "Журнал", "Trade journal: each trade with a picture of the chart, R and how you felt": "Журнал угод: кожна угода зі скріном графіка, R і станом",
  "Trade journal": "Журнал угод", "Record a trade": "Записати угоду", "Export CSV": "Експорт CSV", "Trades": "Угоди", "Win rate": "Виграшні",
  "Average": "Середнє", "Total": "Разом", "By setup": "За сетапом", "By how you felt": "За станом", "State": "Стан",
  "No trades yet. Record one right after you enter: the chart is saved with it.": "Угод ще немає. Записуйте одразу після входу: графік збережеться разом з угодою.",
  "Trade": "Угода", "Save": "Зберегти", "Side": "Напрямок", "Entry": "Вхід", "Stop": "Стоп", "Target": "Ціль", "Exit": "Вихід", "later": "пізніше",
  "Result, R": "Результат, R", "from the exit": "з виходу", "Setup": "Сетап", "How you felt": "Стан",
  "Note: why you entered, what you saw, what you would do differently": "Нотатка: чому зайшов, що бачив, що зробив би інакше",
  "No picture": "Без скріна", "Take the chart again": "Зробити скрін ще раз", "Add a picture": "Додати картинку",
  "or paste one (Ctrl+V), for example from DeepCharts": "або вставте (Ctrl+V), наприклад з DeepCharts", "Back": "Назад", "Delete": "Видалити",
  "OI flush": "змив OI", "level retest": "ретест рівня", "breakout": "пробій", "trapped traders": "пастка", "other": "інше",
  "calm": "спокійний", "confident": "впевнений", "rushed": "поспіх", "fear of missing out": "страх пропустити", "after a loss": "після збитку", "tired": "втомлений", "Ended walls": "Завершені стінки", "only the ones that held": "лише ті, що втримались", "held and eaten": "втримались і з'їдені",
  "all (✕ pulled, ● eaten, → moved)": "усі (✕ зняли, ● з'їли, → переставили)", "none": "жодних",
  "Hide the walls that ended until now (the ones that held stay)": "Прибрати з графіка стінки, що вже завершились (ті, що втримались, лишаються)",
  "Clear the chart": "Прибрати з графіка", "Show the tour again": "Показати підказки ще раз", "Stream": "Стрім", "Bigger text and marks for streaming": "Крупніший текст і позначки для стріму", "Alerts": "Алерти", "Coinbase premium": "Премія Coinbase", "Coinbase minus Binance spot": "Coinbase мінус Binance спот",
  "Sound, volume and Telegram are the ones set in the main window's Alerts.": "Звук, гучність і Telegram — ті, що налаштовані в алертах головного вікна.",
  "streaks from": "серії від", "spot only": "лише спот", "absorption": "поглинання", "any OI": "будь-який OI", "only OI+ (trapped)": "лише OI+ (пастка)",
  "wall pulled near the price, from": "зняли стінку біля ціни, від", "Hyperliquid whale from": "кит Hyperliquid від",
  "{coin} · {what} on {ex}: {usd} in a minute, price {p}": "{coin} · {what} на {ex}: {usd} за хвилину, ціна {p}",
  "{coin} · absorption: {side} on {ex} took {q} ({usd}) at {p}": "{coin} · поглинання: {side} на {ex} взяв {q} ({usd}) на {p}",
  "{coin} · wall pulled: {side} {usd} on {ex} at {p}, price {mid}": "{coin} · стінку зняли: {side} {usd} на {ex} на {p}, ціна {mid}",
  "{coin} · Hyperliquid whale: {side} {usd} at {p} · {what}": "{coin} · кит Hyperliquid: {side} {usd} на {p} · {what}",
  "bid": "бід", "ask": "аск", "Hyperliquid F (near the price)": "Hyperliquid F (біля ціни)",
};

/** Swap the texts of a page (and what scripts add later) when the language is Ukrainian. */
export function translatePage(root: ParentNode = document) {
  if (lang !== "uk") return;
  document.documentElement.lang = "uk";
  const ATTRS = ["title", "placeholder", "aria-label"];
  const one = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const raw = n.nodeValue ?? "";
      const key = raw.replace(/\s+/g, " ").trim();
      const tr = key && UK[key];
      if (tr) n.nodeValue = raw.replace(raw.trim(), tr);
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as Element;
    if (el.tagName === "SCRIPT" || el.tagName === "STYLE") return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v) { const tr = UK[v.replace(/\s+/g, " ").trim()]; if (tr && tr !== v) el.setAttribute(a, tr); }
    }
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let x = w.nextNode();
    while (x) {
      if (x.nodeType === Node.TEXT_NODE) one(x);
      else for (const a of ATTRS) { const e = x as Element; const v = e.getAttribute(a); if (v) { const tr = UK[v.replace(/\s+/g, " ").trim()]; if (tr && tr !== v) e.setAttribute(a, tr); } }
      x = w.nextNode();
    }
  };
  if (root === document) { if (document.title && UK[document.title]) document.title = UK[document.title]; one(document.body); }
  else one(root as Node);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "attributes") { const el = m.target as Element; const v = el.getAttribute(m.attributeName!); const tr = v && UK[v.replace(/\s+/g, " ").trim()]; if (tr && tr !== v) el.setAttribute(m.attributeName!, tr); }
      else m.addedNodes.forEach(one);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ATTRS });
}

/** A small EN / UA switch. */
export function langSwitch(): HTMLElement {
  const b = document.createElement("button");
  b.className = "btn lang-switch";
  b.textContent = lang === "uk" ? "UA" : "EN";
  b.title = lang === "uk" ? "Switch to English" : "Перейти на українську";
  b.onclick = () => setLang(lang === "uk" ? "en" : "uk");
  return b;
}
