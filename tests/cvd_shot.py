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
    while t <= now: r[t] = [c, c, c, c, 0.0]; t += 60000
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
unk = set()
def api(route):
    u = urlparse(route.request.url); q = {k: v[0] for k, v in parse_qs(u.query).items()}
    def ok(x): route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"}, body=json.dumps(x))
    if u.path.endswith("/klines") and q.get("symbol") in rows:
        a = agg(q["symbol"], q["interval"]); n = int(q.get("limit", 500))
        if "startTime" in q: a = [x for x in a if x[0] >= int(q["startTime"])]
        if "endTime" in q: a = [x for x in a if x[0] <= int(q["endTime"])]
        return ok(a[:n] if "startTime" in q else a[-n:])
    if u.path.endswith("/time"): return ok({"serverTime": int(time.time()*1000)})
    if u.path.endswith("/exchangeInfo"):
        return ok({"rateLimits": [], "symbols": [{"symbol": s, "status": "TRADING", "filters": [{"filterType": "PRICE_FILTER", "tickSize": tk}, {"filterType": "LOT_SIZE", "stepSize": "0.001"}]} for s, tk in (("BTCUSDT", "0.10"), ("QQQUSDT", "0.01"))]})
    unk.add(u.path); route.fulfill(status=500, body="{}")
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1300, "height": 900}); logs = []
    ctx.route("https://fapi.binance.com/**", api)
    pg = ctx.new_page(); pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(base + "/index.html"); pg.evaluate("localStorage.setItem('tfc-lang','uk')"); pg.reload(); time.sleep(12)
    print("options", pg.evaluate("[...document.querySelectorAll('#symbol option')].map(o=>o.value+'|'+o.text)"))
    pg.click("[data-pop=levels-pop]"); time.sleep(1); pg.screenshot(path="shots/btc.png")
    print("BTC", pg.inner_text("#levels-list").replace("\n", " | "))
    pg.keyboard.press("Escape"); pg.mouse.click(600, 600)
    pg.select_option("#symbol", "QQQUSDT"); time.sleep(12); pg.screenshot(path="shots/qqq.png")
    pg.click("[data-pop=levels-pop]")
    for g in ("va", "night", "asia"): pg.check(f"input[data-g={g}]")
    c = rows["QQQUSDT"][max(rows["QQQUSDT"])][3]
    pg.fill("#levels-nq-price", "123"); pg.click("#levels-nq-set"); time.sleep(1); print("bad:", pg.inner_text("#levels-nq-info"))
    pg.fill("#levels-nq-price", f"{c*41.4:.2f}"); pg.click("#levels-nq-set"); time.sleep(1); pg.screenshot(path="shots/qqq_menu.png")
    print("QQQ", pg.inner_text("#levels-list").replace("\n", " | "))
    ph = b.new_context(viewport={"width": 390, "height": 800}, is_mobile=True, has_touch=True); ph.route("https://fapi.binance.com/**", api)
    m = ph.new_page(); m.on("pageerror", lambda e: logs.append(f"phone: {e}")); m.goto(base + "/index.html"); m.evaluate("localStorage.setItem('tfc-lang','uk')"); m.reload(); time.sleep(10)
    m.select_option("#symbol", "QQQUSDT"); time.sleep(8); m.click("[data-pop=levels-pop]"); time.sleep(1); m.screenshot(path="shots/phone.png")
    pg2 = ctx.new_page(); pg2.on("pageerror", lambda e: logs.append(f"cvd: {e}")); pg2.goto(base + "/cvd.html?s=QQQUSDT"); time.sleep(5)
    print("cvd symbols", pg2.evaluate("[...document.querySelectorAll('select option')].map(o=>o.value)"))
    print("other paths", unk); print("\n".join(logs[:20]) or "no page errors"); b.close()
