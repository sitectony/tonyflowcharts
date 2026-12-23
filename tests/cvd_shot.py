import sys, time, json, io, zipfile, urllib.request, datetime as D
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright
base = sys.argv[1]
now = int(time.time() * 1000)
rows = {}
today = D.date.today()
for sym in ("QQQUSDT", "BTCUSDT"):
    r = {}
    for i in range(1, 64):
        d = today - D.timedelta(days=i)
        u = f"https://data.binance.vision/data/futures/um/daily/klines/{sym}/1m/{sym}-1m-{d}.zip"
        try: z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(u, timeout=30).read()))
        except Exception as e:
            print(sym, d, e); continue
        for l in z.read(z.namelist()[0]).decode().splitlines():
            c = l.split(",")
            if c[0].isdigit(): r[int(c[0])] = [float(x) for x in c[1:6]]
    rows[sym] = r
    print(sym, len(r), "minutes, last", D.datetime.utcfromtimestamp(max(r)/1000), r[max(r)], "vol/day", sum(v[4] for v in r.values())/len(r)*1440)
# the archive ends last midnight: carry the last price on to now, so the chart has no hole
for r in rows.values():
    t = max(r) + 60000; c = r[max(r)][3]
    while t <= now: r[t] = r[t - 86400000]; t += 60000
from zoneinfo import ZoneInfo
NY = ZoneInfo("America/New_York")
def rng(name, a, b):
    a, b = (int(D.datetime.strptime(x, "%Y-%m-%d %H:%M").replace(tzinfo=NY).timestamp()*1000) for x in (a, b))
    v = [x for t, x in rows["QQQUSDT"].items() if a <= t < b]
    print("CHECK", name, "H", max(x[1] for x in v), "L", min(x[2] for x in v), "open", rows["QQQUSDT"][a][0])
rng("PD", "2026-12-21 18:00", "2026-12-22 17:00"); rng("PW", "2026-12-13 18:00", "2026-12-18 17:00")
rng("PM", "2026-11-01 18:00", "2026-11-30 17:00"); rng("US", "2026-12-22 09:30", "2026-12-22 16:00")
rng("today", "2026-12-22 18:00", "2026-12-23 09:30"); rng("week", "2026-12-20 18:00", "2026-12-21 17:00")
def bucket(t, iv):
    if iv == "1w": return (t - 4*86400000) // (7*86400000) * (7*86400000) + 4*86400000
    if iv == "1M":
        x = D.datetime.utcfromtimestamp(t/1000); return int(D.datetime(x.year, x.month, 1, tzinfo=D.timezone.utc).timestamp()*1000)
    s = {"1m":60,"5m":300,"15m":900,"30m":1800,"1h":3600,"4h":14400,"1d":86400}[iv]*1000
    return t // s * s
cache = {}
def agg(sym, iv):
    if (sym, iv) not in cache:
        o = {}
        for t in sorted(rows[sym]):
            v = rows[sym][t]; b = bucket(t, iv)
            if b in o: q = o[b]; q[1] = max(q[1], v[1]); q[2] = min(q[2], v[2]); q[3] = v[3]; q[4] += v[4]
            else: o[b] = list(v)
        cache[(sym, iv)] = [[t, *map(str, v), t + 1, str(v[4]*v[3]), 10, str(v[4]/2), str(v[4]*v[3]/2), "0"] for t, v in o.items()]
    return cache[(sym, iv)]
STEP = 2000
def tr(sym, i):
    t = i * STEP; m = rows[sym].get(t // 60000 * 60000) or rows[sym][max(rows[sym])]
    o, h, l, c, v = m; k = (t % 60000) // STEP; w = [o, h, l, c][min(3, k // 8)]
    return {"a": i, "p": f"{w:.2f}", "q": f"{max(0.001, v/30):.3f}", "f": 0, "l": 0, "T": t, "m": bool(i % 3 == 0)}
def ws(s):
    st = s.url.split("/")[-1]; sym = st.split("@")[0].upper()
    if "@aggTrade" not in st or sym not in rows: return
    last = [int(time.time()*1000) // STEP]
    socks.append((s, sym, last))
socks = []
def pump(sec):
    end = time.time() + sec
    while time.time() < end:
        for s, sym, last in socks:
            n = int(time.time()*1000) // STEP
            while last[0] < n:
                last[0] += 1; x = tr(sym, last[0]); x.update(e="aggTrade", E=x["T"], s=sym)
                try: s.send(json.dumps(x))
                except Exception: pass
        pages[0].wait_for_timeout(300)
pages = []
unk = set()
def api(route):
    u = urlparse(route.request.url); q = {k: v[0] for k, v in parse_qs(u.query).items()}
    def ok(x): route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"}, body=json.dumps(x))
    if u.path.endswith("/klines") and q.get("symbol") in rows:
        a = agg(q["symbol"], q["interval"]); n = int(q.get("limit", 500))
        if "startTime" in q: a = [x for x in a if x[0] >= int(q["startTime"])]
        if "endTime" in q: a = [x for x in a if x[0] <= int(q["endTime"])]
        return ok(a[:n] if "startTime" in q else a[-n:])
    if u.path.endswith("/aggTrades") and q.get("symbol") in rows:
        n = int(q.get("limit", 500)); i = int(q["fromId"]) if "fromId" in q else -(-int(q["startTime"]) // STEP)
        e = min(int(time.time()*1000), int(q.get("endTime", 9e15))) // STEP
        return ok([tr(q["symbol"], k) for k in range(i, min(e + 1, i + n))])
    if u.path.endswith("/time"): return ok({"serverTime": int(time.time()*1000)})
    if u.path.endswith("/exchangeInfo"):
        return ok({"rateLimits": [], "symbols": [{"symbol": s, "status": "TRADING", "filters": [{"filterType": "PRICE_FILTER", "tickSize": tk}, {"filterType": "LOT_SIZE", "stepSize": "0.001"}]} for s, tk in (("BTCUSDT", "0.10"), ("QQQUSDT", "0.01"))]})
    unk.add(u.path); route.fulfill(status=500, body="{}")
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1300, "height": 900}); logs = []
    ctx.route("https://fapi.binance.com/**", api); ctx.route_web_socket("**/ws/**", ws)
    pg = ctx.new_page(); pages.append(pg); pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(base + "/index.html"); pg.evaluate("localStorage.setItem('tfc-lang','uk')"); pg.reload(); pump(12)
    print("options", pg.evaluate("[...document.querySelectorAll('#symbol option')].map(o=>o.value+'|'+o.text)"))
    pg.click("[data-pop=levels-pop]"); pump(1); pg.screenshot(path="shots/btc.png")
    print("BTC", pg.inner_text("#levels-list").replace("\n", " | "))
    pg.click("[data-pop=levels-pop]")
    pg.select_option("#symbol", "QQQUSDT"); pump(12); pg.screenshot(path="shots/qqq.png")
    pg.click("[data-pop=levels-pop]")
    for g in ("va", "night", "asia"): pg.check(f"input[data-g={g}]")
    c = rows["QQQUSDT"][max(rows["QQQUSDT"])][3]
    pg.fill("#levels-nq-price", "123"); pg.click("#levels-nq-set"); pump(1); print("bad:", pg.inner_text("#levels-nq-info"))
    pg.fill("#levels-nq-price", f"{c*41.4:.2f}"); pg.click("#levels-nq-set"); pump(1); pg.screenshot(path="shots/qqq_menu.png")
    print("QQQ", pg.inner_text("#levels-list").replace("\n", " | "))
    pg.uncheck("input[data-g=va]"); pg.uncheck("input[data-g=night]"); pg.uncheck("input[data-g=asia]"); pg.click("[data-pop=levels-pop]")
    pg.click("text=15m"); pump(8); pg.mouse.move(600, 500)
    for _ in range(3): pg.mouse.wheel(0, 200); pump(1)
    pg.screenshot(path="shots/chart.png")
    ph = b.new_context(viewport={"width": 390, "height": 800}, is_mobile=True, has_touch=True); ph.route("https://fapi.binance.com/**", api); ph.route_web_socket("**/ws/**", ws)
    m = ph.new_page(); m.on("pageerror", lambda e: logs.append(f"phone: {e}")); m.goto(base + "/index.html"); m.evaluate("localStorage.setItem('tfc-lang','uk')"); m.reload(); pump(10)
    m.select_option("#symbol", "QQQUSDT"); pump(8); m.click("[data-pop=levels-pop]"); pump(1); m.screenshot(path="shots/phone.png"); m.click("[data-pop=levels-pop]"); pump(1); m.screenshot(path="shots/phone2.png")
    pg2 = ctx.new_page(); pg2.on("pageerror", lambda e: logs.append(f"cvd: {e}")); pg2.goto(base + "/cvd.html?s=QQQUSDT"); pump(5)
    print("cvd symbols", pg2.evaluate("[...document.querySelectorAll('select option')].map(o=>o.value)"))
    print("other paths", unk); print("\n".join(logs[:20]) or "no page errors"); b.close()
