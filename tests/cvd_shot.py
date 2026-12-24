import sys, time, json, asyncio, websockets, threading
from urllib.parse import urlparse, parse_qs
base = sys.argv[1]
async def live():
    u = "wss://fstream.binance.com/market/ws/" + "/".join(f"{s}@kline_1m" for s in ("btcusdt", "solusdt", "zecusdt", "hypeusdt"))
    seen = {}
    async with websockets.connect(u) as w:
        end = time.time() + 75
        while time.time() < end:
            m = json.loads(await asyncio.wait_for(w.recv(), 20)); k = m.get("k", {})
            if k.get("x"): seen[k["s"]] = {q: k[q] for q in "tohlcvVx"} | {"late ms": m["E"] - k["T"]}
    print("LIVE closed candles", seen)
asyncio.run(live())
from playwright.sync_api import sync_playwright
M = 60000; T0 = int(time.time() * 1000) // M * M
SY = {"BTCUSDT": (47000, 1), "SOLUSDT": (120, 2), "ZECUSDT": (400, 2), "HYPEUSDT": (25, 3)}
reads = {}; tg = []; socks = []; pages = []; REQ = []
def bar(s, t):
    p, dp = SY.get(s, (100, 2)); i = (t - T0) // M
    if s in ("HYPEUSDT", "ZECUSDT") and i >= 1 and i <= 2:            # two candles: up for HYPE, down for ZEC
        d = 1 if s == "HYPEUSDT" else -1; o = p * (1 + d * .002 * (i - 1)); c = p * (1 + d * .002 * i)
        return dict(o=o, c=c, h=max(o, c) * 1.0003, l=min(o, c) * .9997, v=2000.0, V=700.0 if d > 0 else 1300.0)
    if s == "HYPEUSDT" and i > 2: o = p * (1.004 + .006 * (i - 3)); return dict(o=o, c=o * 1.006, h=o * 1.0062, l=o * .9999, v=1500.0, V=1000.0)
    if s == "ZECUSDT" and i > 2: return dict(o=p * .996, c=p * 1.002, h=p * 1.003, l=p * .996, v=1500.0, V=1000.0)
    return dict(o=p, c=p * (1.0001 if i % 2 else .9999), h=p * 1.0003, l=p * .9997, v=1000.0, V=500.0)
def api(route):
    u = urlparse(route.request.url); q = {k: v[0] for k, v in parse_qs(u.query).items()}; now = int(time.time() * 1000)
    ok = lambda x: route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"}, body=json.dumps(x))
    s = q.get("symbol")
    if u.path.endswith("/klines") and q["interval"] == "1m":
        a = max(int(q.get("startTime", now - 1500 * M)), T0 - 1500 * M); a = -(-a // M) * M; o = []
        while a <= min(now, int(q.get("endTime", now))) and len(o) < int(q.get("limit", 500)):
            b = bar(s, a); o.append([a, *(f"{b[k]:.4f}" for k in "ohlcv"), a + M - 1, "1", 10, f"{b['V']:.4f}", "1", "0"]); a += M
        return ok(o)
    if u.path.endswith("/openInterest"): REQ.append(s); return ok({"symbol": s, "openInterest": str(1e6 * (1 + .0004 * (now - T0) / M)), "time": now})
    if u.path.endswith("/openInterestHist"): return ok([{"timestamp": t, "sumOpenInterest": str(1e6 * (1 + .0004 * (t - T0) / M))} for t in range(T0 // 300000 * 300000 - 9 * 300000, now, 300000)])
    if u.path.endswith("/time"): return ok({"serverTime": now})
    if u.path.endswith("/aggTrades"): return ok([])
    if u.path.endswith("/exchangeInfo"): return ok({"rateLimits": [], "symbols": [{"symbol": k, "status": "TRADING", "filters": [{"filterType": "PRICE_FILTER", "tickSize": f"{10**-v[1]:.{v[1]}f}"}, {"filterType": "LOT_SIZE", "stepSize": "0.001"}]} for k, v in SY.items()]})
    route.fulfill(status=500, body="{}")
def ws(s):
    if "kline_1m" in s.url: socks.append((s, [x.split("@")[0].upper() for x in s.url.split("/ws/")[1].split("/")]))
last = [T0 // M]
def pump(sec):
    end = time.time() + sec
    while time.time() < end:
        m = int(time.time() * 1000) // M
        if m > last[0]:
            for s, syms in socks:
                for y in syms:
                    b = bar(y, last[0] * M)
                    try: s.send(json.dumps({"e": "kline", "s": y, "k": {"t": last[0] * M, "s": y, "x": True, **{k: f"{v:.4f}" for k, v in b.items()}}}))
                    except Exception: pass
            last[0] = m
        pages[-1].wait_for_timeout(200)
def tgr(route): tg.append(parse_qs(urlparse(route.request.url).query)["text"][0]); route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"}, body='{"ok":true,"result":{}}')
with sync_playwright() as p:
    b = p.chromium.launch(); logs = []
    c = b.new_context(viewport={"width": 1400, "height": 950}); c.route("https://fapi.binance.com/**", api); c.route("https://api.telegram.org/**", tgr); c.route_web_socket("**/ws/**", ws)
    c.add_init_script("if(!localStorage.getItem('tfc-lang')){localStorage.setItem('tfc-lang','uk');localStorage.setItem('tfc-telegram','{\"token\":\"1:x\",\"chat\":\"5\"}')}")
    def page(n):
        g = c.new_page(); pages.append(g); g.on("pageerror", lambda e: logs.append(f"{n}: {e}")); g.on("dialog", lambda d: d.accept()); g.goto(base + "/index.html"); return g
    one = page("one"); pump(5); print("INFO off", one.evaluate("document.getElementById('sig-info').textContent"))
    one.click("#sig-btn"); pump(1); one.check("#sig-on"); pump(8); print("INFO on:", one.inner_text("#sig-info"), "|", one.inner_text("#sig-rate")); one.screenshot(path="shots/menu.png")
    two = page("two"); pump(6); two.click("#sig-btn"); pump(1); print("INFO two:", two.inner_text("#sig-info"), "on", two.is_checked("#sig-on"))
    pump(max(0, T0 / 1000 + 3 * 60 + 8 - time.time())); print("TG", len(tg)); [print("---\n" + x) for x in tg]
    print("TOAST two:", two.evaluate("document.getElementById('al-toast').textContent")[:60]); two.screenshot(path="shots/two.png")
    pump(62); print("SCORE", two.inner_text("#sig-score"), "| LIST", two.inner_text("#sig-list").replace("\n", " "))
    two.click(".sig-row input"); pump(1); print("SCORE took", one.inner_text("#sig-score") if one.is_visible("#sig-score") else one.evaluate("document.getElementById('sig-score').textContent"))
    two.click(".sig-row >> nth=1 >> button"); pump(8); print("symbol", two.evaluate("document.getElementById('symbol').value")); two.screenshot(path="shots/chart.png")
    n = len(tg); one.close(); pages.remove(one); pump(12); print("INFO two after one closed:", two.evaluate("document.getElementById('sig-info').textContent"), "new messages", len(tg) - n)
    m = b.new_context(viewport={"width": 390, "height": 800}, is_mobile=True, has_touch=True); m.route("https://fapi.binance.com/**", api); m.route_web_socket("**/ws/**", ws); m.add_init_script("localStorage.setItem('tfc-lang','uk')")
    g = m.new_page(); pages.append(g); g.goto(base + "/index.html"); pump(5); print("phone button visible", g.is_visible("#sig-btn")); g.evaluate("document.getElementById('sig-btn').click()"); pump(1); g.screenshot(path="shots/phone.png")
    print("ERR", "\n".join(logs) or "none"); b.close()
