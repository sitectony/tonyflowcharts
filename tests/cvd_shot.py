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
        pages[-1].wait_for_timeout(200)
pages = []
import math
def oi(t): return round(80000 + 500 * math.sin(t / 3.6e6) + 40 * math.sin(t / 2e4), 3)
unk = set(); REQ = {}
def api(route):
    u = urlparse(route.request.url); REQ[u.path] = REQ.get(u.path, 0) + 1; q = {k: v[0] for k, v in parse_qs(u.query).items()}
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
    if u.path.endswith("/openInterest"):
        t = int(time.time()*1000) // 5000 * 5000; return ok({"symbol": q["symbol"], "openInterest": str(oi(t)), "time": t})
    if u.path.endswith("/openInterestHist"):
        t = int(q["startTime"]) // 300000 * 300000 + 300000; o = []
        while t <= min(int(q["endTime"]), time.time()*1000) and len(o) < 500: o.append({"timestamp": t, "sumOpenInterest": str(oi(t))}); t += 300000
        return ok(o)
    if u.path.endswith("/time"): return ok({"serverTime": int(time.time()*1000)})
    if u.path.endswith("/exchangeInfo"):
        return ok({"rateLimits": [{"rateLimitType": "REQUEST_WEIGHT", "interval": "MINUTE", "intervalNum": 1, "limit": 200000}], "symbols": [{"symbol": s, "status": "TRADING", "filters": [{"filterType": "PRICE_FILTER", "tickSize": tk}, {"filterType": "LOT_SIZE", "stepSize": "0.001"}]} for s, tk in (("BTCUSDT", "0.10"), ("QQQUSDT", "0.01"))]})
    unk.add(u.path); route.fulfill(status=500, body="{}")

AG = "/fapi/v1/aggTrades"
SUM = """([a, b]) => { const e = orderflow.replay?.engine; if (!e) return null; const f = e.feedView(a, b).feed;
  let n = 0, bv = 0, sv = 0, fl = 0, c = 0; for (let i = 0; i < f.ts.length; i++) { n += f.n[i]; bv += f.bv[i]; sv += f.sv[i]; fl += f.flag[i] ? 1 : 0; }
  let hash = 7; const mix = (x) => { hash = (Math.imul(hash, 31) + (Math.round(x * 100) | 0)) | 0; };
  for (const col of [f.ts, f.o, f.h, f.l, f.c, f.dhi, f.dlo, f.cells, f.cp, f.cb, f.cs, f.bigMs, f.bigQ, f.bigN]) for (let i = 0; i < col.length; i++) mix(col[i]);
  return { n, bv, sv, minutesOnly: fl, orders: f.bigMs.length, hash }; }"""
def truth(sym, a, b):
    i, j = bisect.bisect_left(TT[sym], a * 1000), bisect.bisect_left(TT[sym], b * 1000)
    return {"n": j - i, "bv": round(sum(float(x[2]) for x in TR[sym][i:j] if not x[4]) * 1000), "sv": round(sum(float(x[2]) for x in TR[sym][i:j] if x[4]) * 1000)}
logs = []
def newpage(ctx, name, url):
    pg = ctx.new_page(); pages.append(pg)
    pg.on("pageerror", lambda e: logs.append(f"{name}: {e}"))
    pg.on("console", lambda m: logs.append(f"{name} console: {m.text}") if m.type == "error" else None)
    pg.on("dialog", lambda d: d.accept())
    pg.t0 = time.time(); pg.goto(url); return pg
STATE = "() => { const r = window.orderflow?.replay; return r ? { left: r.status?.fill.left, striped: r.minutesOnly().map(([a, b]) => [a % 86400 / 3600, b % 86400 / 3600]), notice: r.status?.notice } : null }"
def ready(pg, name, limit=400, whole=True):
    first = None
    while time.time() - pg.t0 < limit:
        pump(0.6); st = pg.evaluate(STATE)
        if st and first is None: first = time.time() - pg.t0; print(f"  {name}: chart after {first:.1f} s, striped {[[round(x, 2) for x in y] for y in st['striped']][:4]}, requests {REQ.get(AG, 0)}", flush=True)
        if st and not whole: return
        if st and st["left"] == 0 and not st["striped"]: print(f"  {name}: complete after {time.time()-pg.t0:.1f} s, requests {REQ.get(AG, 0)}", flush=True); return
    print(f"  {name}: NOT COMPLETE {st}", flush=True)
def check(pg, sym, name, a=None):
    m = int(time.time()) // 60 * 60 - 60; a = a or m // 86400 * 86400
    g, t = pg.evaluate(SUM, [a, m]), truth(sym, a, m)
    ok = g and all(abs(g[k] - t[k]) < 1 for k in ("n", "bv", "sv")) and not g["minutesOnly"]
    print("OK  " if ok else "FAIL", name, g, t, flush=True); return m, g
with sync_playwright() as p:
    b = p.chromium.launch()
    def context():
        c = b.new_context(viewport={"width": 1300, "height": 900}); c.route("https://fapi.binance.com/**", api); c.route_web_socket("**/ws/**", ws)
        c.add_init_script("localStorage.setItem('tfc-lang','uk')"); return c
    ctx = context(); U = base + "/index.html?live=1&s=%s&tf=%s&ld=0&lfh=%s&panes=vol,oi"
    U = base + "/index.html"
    one = newpage(ctx, "first", U); pump(3); print("url", one.url)
    import urllib.parse as up
    def url(sym, tf, ld=0, lfh="all"):
        q = {k: v[0] for k, v in parse_qs(urlparse(one.url).query).items()}; q.update(symbol=sym, tf=tf, ld=str(ld), lfh=str(lfh)); return U + "?" + up.urlencode(q)
    for sym in ("QQQUSDT", "BTCUSDT"):
        print("==", sym, flush=True); REQ.clear(); one.t0 = time.time(); one.goto(url(sym, "1m")); ready(one, "first tab")
        pump(17); REQ.clear()
        two = newpage(ctx, "second", url(sym, "5m")); ready(two, "second tab"); check(two, sym, "second tab")
        m, g = check(one, sym, "first tab")
        # both downloading nothing while they run; the first one closes, the second takes over the writing
        if sym == "BTCUSDT":
            one.click("text=Відкритий інтерес"); pump(20)
        one.close(); pages.remove(one); pump(35); REQ.clear()
        two.t0 = time.time(); two.reload(); ready(two, "reloaded"); check(two, sym, "reloaded")
        two.screenshot(path=f"shots/{sym}.png")
        two.click("[data-pop=settings-pop]"); pump(2); two.screenshot(path=f"shots/{sym}_settings.png"); print("LIST", two.inner_text("#store-list").replace("\n", " "))
        # everything closed for a while, then opened with "saved only"
        q = two.url; two.close(); pages.remove(two)
        blank = newpage(ctx, "blank", base + "/cvd.html?s=ETHUSDT"); pump(100); REQ.clear()
        one = newpage(ctx, "after a break", url(sym, "1m", 0, 0)); ready(one, "after a break, saved only", whole=False); pump(6); print("  state", one.evaluate(STATE), "requests", REQ.get(AG, 0))
        one.t0 = time.time(); one.goto(url(sym, "1m")); ready(one, "after a break, fill all"); m, g = check(one, sym, "after a break")
        blank.close(); pages.remove(blank)
        # a browser that has kept nothing gives the very same data
        c2 = context(); c2.add_init_script("localStorage.setItem('tfc-keep-days','0')"); fresh = newpage(c2, "fresh", url(sym, "1m")); ready(fresh, "nothing kept")
        a = m // 86400 * 86400; x, y = one.evaluate(SUM, [a, m]), fresh.evaluate(SUM, [a, m]); print("OK  " if x == y else "FAIL", "kept = downloaded", x, y, flush=True)
        c2.close(); pages.remove(fresh)
    print("OI rows", one.evaluate("""async () => { const db = await new Promise(r => { const q = indexedDB.open('tonyflowcharts-trades'); q.onsuccess = () => r(q.result); });
      const g = await new Promise(r => { const q = db.transaction('oi').objectStore('oi').getAll(); q.onsuccess = () => r(q.result); }); return [g.length, g.flat().length]; }"""))
    # delete
    one.click("[data-pop=settings-pop]"); one.click("#store-clear"); pump(4); print("cleared:", one.evaluate("async () => { const db = await new Promise(r => { const q = indexedDB.open('tonyflowcharts-trades'); q.onsuccess = () => r(q.result); }); return await new Promise(r => { const q = db.transaction('blocks').objectStore('blocks').count(); q.onsuccess = () => r(q.result); }); }"))
    print("other paths", unk); print("\n".join(dict.fromkeys(logs)) or "no page errors"); b.close()
