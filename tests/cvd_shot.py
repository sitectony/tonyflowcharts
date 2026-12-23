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
import bisect, csv
# yesterday's real trades, a day later
TT, TR = {}, {}
for sym in ("QQQUSDT", "BTCUSDT"):
    u = f"https://data.binance.vision/data/futures/um/daily/aggTrades/{sym}/{sym}-aggTrades-{today - D.timedelta(days=1)}.zip"
    z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(u, timeout=120).read()))
    L = [l for l in csv.reader(io.TextIOWrapper(z.open(z.namelist()[0]))) if l[0].isdigit()]
    TR[sym] = [(1000 + k, l[1], l[2], int(l[5]) + 86400000, l[6].lower() == "true") for k, l in enumerate(L)]
    TT[sym] = [x[3] for x in TR[sym]]; print(sym, "trades", len(L))
def tr(sym, i):
    a, p, q, t, m = TR[sym][i]; return {"a": a, "p": p, "q": q, "nq": q, "f": 0, "l": 0, "T": t, "m": m}
def ws(s):
    st = s.url.split("/")[-1]; sym = st.split("@")[0].upper()
    if "@aggTrade" not in st or sym not in rows: return
    last = [bisect.bisect_right(TT[sym], int(time.time()*1000)) - 1]
    socks.append((s, sym, last))
socks = []
def pump(sec):
    end = time.time() + sec
    while time.time() < end:
        for s, sym, last in socks:
            n = bisect.bisect_right(TT[sym], int(time.time()*1000)) - 1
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
        S = q["symbol"]; n = int(q.get("limit", 500))
        i = max(0, int(q["fromId"]) - 1000) if "fromId" in q else bisect.bisect_left(TT[S], int(q["startTime"]))
        e = bisect.bisect_right(TT[S], min(int(time.time()*1000), int(q.get("endTime", 9e15))))
        return ok([tr(S, k) for k in range(i, min(e, i + n))])
    if u.path.endswith("/time"): return ok({"serverTime": int(time.time()*1000)})
    if u.path.endswith("/exchangeInfo"):
        return ok({"rateLimits": [{"rateLimitType": "REQUEST_WEIGHT", "interval": "MINUTE", "intervalNum": 1, "limit": 200000}], "symbols": [{"symbol": s, "status": "TRADING", "filters": [{"filterType": "PRICE_FILTER", "tickSize": tk}, {"filterType": "LOT_SIZE", "stepSize": "0.001"}]} for s, tk in (("BTCUSDT", "0.10"), ("QQQUSDT", "0.01"))]})
    unk.add(u.path); route.fulfill(status=500, body="{}")
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1300, "height": 900}); logs = []
    ctx.route("https://fapi.binance.com/**", api); ctx.route_web_socket("**/ws/**", ws)
    pg = ctx.new_page(); pages.append(pg); pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(base + "/index.html?s=QQQUSDT"); pg.evaluate("localStorage.setItem('tfc-lang','uk')"); pg.reload(); pump(10)
    pg.select_option("#symbol", "QQQUSDT"); pump(12)
    pg.click("[data-pop=fp-pop]"); pg.check("#zero-on"); pump(60)
    print("INFO", pg.inner_text("#zero-info")); pg.screenshot(path="shots/menu.png"); pg.click("[data-pop=fp-pop]"); pump(1); pg.screenshot(path="shots/m1.png")
    pg.mouse.move(700, 500)
    for _ in range(3): pg.mouse.wheel(0, -400); pump(1)
    pg.click("#fp-toggle"); pump(5); pg.screenshot(path="shots/fp.png")
    pg.click("text=5m"); pump(8); pg.screenshot(path="shots/m5.png"); print("5m", pg.evaluate("document.getElementById('zero-info').textContent"))
    for v in ("few", "many"):
        pg.evaluate("v=>{const e=document.getElementById('zero-amount');e.value=v;e.dispatchEvent(new Event('change'))}", v); pump(2); print(v, pg.evaluate("document.getElementById('zero-info').textContent"))
    print("other paths", unk); print("\n".join(logs[:20]) or "no page errors"); b.close()
