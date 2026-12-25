# Данные тренажёра «Что будет дальше?» (/…/tools/order-flow-trainer/): настоящие моменты поглощения из публичного архива Binance.
# Моменты выбирает генератор случайных чисел с зерном, не человек: по 20 на BTC, ETH и SOL (USDT-фьючерсы), только 2026 год, разные дни.
# После развязки показываем продолжение: не меньше часа после входа.
# Сигнал: две минутные свечи подряд закрылись в одну сторону, рыночные ордера в обеих преобладали в другую, открытый интерес рос.
# Вход — закрытие второй свечи, стоп — за экстремумом первой + 0,01% (берём моменты со стопом от 0,18% до 1%), тейк — 2R; если за 4 часа ни того ни другого — выход по рынку.
# Запуск (нужен доступ к data.binance.vision, numpy, pandas): python3 tools/trainer-data.py public/data
import io, sys, os, json, zipfile, urllib.request, urllib.error, time, datetime as D, numpy as np, pandas as pd
from concurrent.futures import ThreadPoolExecutor
B = "https://data.binance.vision/data/futures/um/daily/"
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
A, Z = D.date(2025, 12, 28), D.date(2026, 12, 22)
days = [A + D.timedelta(days=i) for i in range((Z - A).days + 1)]
rng = np.random.default_rng(2026)
PRE, HOR, PER, TICK = 75, 240, 20, {"BTCUSDT": .1, "ETHUSDT": .01, "SOLUSDT": .01}
def csv(u, cols):
    for k in range(6):
        try: z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(u, timeout=120).read())); break
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            time.sleep(3)
        except Exception: time.sleep(3)
    else: return None
    raw = z.read(z.namelist()[0]); head = not raw[:1].isdigit()
    return pd.read_csv(io.BytesIO(raw), header=0 if head else None).iloc[:, cols]
def load(sym):
    with ThreadPoolExecutor(24) as ex:
        k = list(ex.map(lambda d: csv(f"{B}klines/{sym}/1m/{sym}-1m-{d}.zip", [0, 1, 2, 3, 4, 5, 9]), days))
        m = list(ex.map(lambda d: csv(f"{B}metrics/{sym}/{sym}-metrics-{d}.zip", [0, 2]), days))
    clean = lambda L, n: pd.concat([x.set_axis(n, axis=1) for x in L if x is not None])
    k = clean(k, list("tohlcvb")).drop_duplicates("t").sort_values("t"); k["t"] = k.t.astype("int64")
    m = clean(m, ["t", "oi"]); m["t"] = (pd.to_datetime(m.t, utc=True).dt.as_unit("ms").astype("int64") / 300000).round().astype("int64") * 300000
    idx = np.arange(int(k.t.min()), int(k.t.max()) + 1, 60000); k = k.set_index("t").astype(float).reindex(idx); assert k.c.isna().mean() < .001
    k["c"] = k.c.ffill()
    for c in "ohl": k[c] = k[c].fillna(k.c)
    k[["v", "b"]] = k[["v", "b"]].fillna(0)
    return k, m.drop_duplicates("t").set_index("t").oi
def area(h, l, v):
    """POC, VAH, VAL (70%) of a day from minute candles: the volume of a minute is spread evenly over its range"""
    lo, hi = l.min(), h.max(); n = 200; st = (hi - lo) / n; p = np.zeros(n)
    for a, b, q in zip(((l - lo) / st).astype(int).clip(0, n-1), ((h - lo) / st).astype(int).clip(0, n-1), v): p[a:b+1] += q / (b - a + 1)
    i = j = int(p.argmax()); s = p[i]
    while s < .7 * p.sum():
        u, d = p[j+1] if j < n-1 else -1, p[i-1] if i else -1
        if u >= d: j += 1; s += u
        else: i -= 1; s += d
    m = int(p.argmax()); return lo + (m + .5) * st, lo + (j + 1) * st, lo + i * st
items = []
for sym in TICK:
    k, oi = load(sym); T = k.index.values; o, h, l, c, v, b = (k[x].values for x in "ohlcvb"); n = len(T); end = T + 60000; dl = 2 * b - v
    med = np.nan_to_num(pd.Series(v).rolling(1440, min_periods=50).median().shift(1).values, nan=1e18); share = np.abs(dl) / np.maximum(v, 1e-9)
    st5 = end // 300000 * 300000; ov = oi.reindex(st5).values; doi = np.nan_to_num((ov - oi.reindex(st5 - 300000).values) / ov * 100)
    et = pd.to_datetime(T, unit="ms", utc=True).tz_convert("America/New_York"); mod = np.asarray(et.hour * 60 + et.minute); wd = np.asarray(et.dayofweek)
    cand = []
    for sd in (1, -1):
        g = ((c - o) * sd > 0) & (dl * sd < 0) & (v >= med) & (share >= .05); s2 = g & np.r_[False, g[:-1]] & np.r_[False, (c[1:] - c[:-1]) * sd > 0] & (doi > .05)
        for i in np.flatnonzero(s2 & ~np.r_[False, s2[:-1]]):
            if i < 4320 or i > n - HOR - 30: continue
            stop = (l[i-1] if sd > 0 else h[i-1]) - sd * c[i] * 1e-4; r = (c[i] - stop) * sd
            if .0018 <= r / c[i] <= .01: cand.append((i, sd, stop, r))
    used, got = set(), {1: 0, -1: 0}
    for q in rng.permutation(len(cand)):
        i, sd, stop, r = cand[q]; d = int(T[i] // 86400000)
        if d in used or got[sd] >= PER // 2: continue
        used.add(d); got[sd] += 1; e = c[i]
        up = (h[i+1:i+1+HOR] - e) * sd if sd > 0 else e - l[i+1:i+1+HOR]; dn = (e - l[i+1:i+1+HOR]) if sd > 0 else h[i+1:i+1+HOR] - e
        f = lambda m: int(np.argmax(m)) if m.any() else 10**6
        j, s = f(up >= 2 * r), f(dn >= r); hit = min(j, s); R = 2. if j < s else -1. if s < 10**6 else float((c[i+HOR] - e) * sd / r)
        m = min(max(hit + 16, 60), HOR + 15); tk = TICK[sym]; I = lambda x: [int(round((y - e) / tk)) for y in x]; V = lambda x: [float(f"{y:.3g}") for y in x]
        a, z = i - PRE + 1, i + 1
        today = T[i] // 86400000 * 86400000; y0 = int((today - T[0]) // 60000); pd_ = slice(y0 - 1440, y0); poc, vah, val = area(h[pd_], l[pd_], v[pd_])
        lo12, hi12 = l[i-779:i-59].min(), h[i-779:i-59].max(); lo1, hi1 = l[i-59:i+1].min(), h[i-59:i+1].max()
        sw = 1 if (sd > 0 and lo1 < lo12 < e) or (sd < 0 and hi1 > hi12 > e) else 0
        items.append(dict(s=sym[:-4], d=sd, t=int(end[i]), tk=tk, e=round(float(e), 6), st=I([stop])[0], n=z - a, o=I(o[a:z+m]), h=I(h[a:z+m]), l=I(l[a:z+m]), c=I(c[a:z+m]), v=V(v[a:z+m]), q=V(dl[a:z+m]),
            oi=[round(float(x / ov[a] * 100 - 100), 3) for x in ov[a:z+m][4::5]], r=round(R, 2), k=hit + 1 if hit < 10**6 else HOR, mx=round(float(up[:min(s, HOR - 1) + 1].max() / r), 1),
            lv={"pdh": I([h[pd_].max()])[0], "pdl": I([l[pd_].min()])[0], "poc": I([poc])[0], "vah": I([vah])[0], "val": I([val])[0], "h12": I([hi12])[0], "l12": I([lo12])[0]},
            sw=sw, us=int(570 <= mod[i] < 960 and wd[i] < 5), wd=int(wd[i]), _i=i, _sym=sym))
    print("OUT", sym, len(cand), got, flush=True)
def fp(x):
    """footprint of the last 5 minutes before the entry: sells and buys by price"""
    sym, t = x["_sym"], x["t"]; t0 = t - 300000; F = []
    for d in {D.datetime.fromtimestamp(q / 1000, D.timezone.utc).date() for q in (t0, t - 1)}: F.append(csv(f"{B}aggTrades/{sym}/{sym}-aggTrades-{d}.zip", [1, 2, 5, 6]).set_axis(["p", "q", "t", "m"], axis=1))
    a = pd.concat(F); a = a[(a.t >= t0) & (a.t < t)]; sell = a.m.astype(str).str.lower().eq("true"); rng_ = a.p.max() - a.p.min(); tk = x["tk"]
    step = next(s * tk for s in (1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000) if rng_ / (s * tk) <= 15)
    row = np.floor(a.p / step + 1e-9).astype(int); col = ((a.t - t0) // 60000).astype(int); g = pd.DataFrame({"c": col, "r": row, "s": np.where(sell, a.q, 0), "b": np.where(sell, 0, a.q)}).groupby(["c", "r"]).sum()
    cols = [[] for _ in range(5)]
    for (cc, rr), q in g.iterrows(): cols[cc].append([int(rr), float(f"{q.s:.3g}"), float(f"{q.b:.3g}")])
    dv = [float(sum(q[2] - q[1] for q in cc)) for cc in cols]; x["fp"] = {"step": round(step, 6), "cols": cols}; return max(abs(y - z) / max(1, w) for y, z, w in zip(dv, x["q"][x["n"]-5:x["n"]], x["v"][x["n"]-5:x["n"]]))
with ThreadPoolExecutor(4) as ex: err = list(ex.map(fp, items))
print("OUT footprint against the candles, worst difference of delta in shares of volume", round(max(err), 4))
order = rng.permutation(len(items)); sets = [[items[q] for q in order[z::6]] for z in range(6)]; size = 0
for z, S in enumerate(sets):
    for q, x in enumerate(S): x["id"] = z * 10 + q + 1; x.pop("_i"); x.pop("_sym")
    s = json.dumps(S, separators=(",", ":"), default=lambda q: q.item()); size += len(s); open(f"{OUT}/trainer-{z+1}.json", "w").write(s)
r = np.array([x["r"] for x in items]); print("OUT total", len(items), "bytes", size, "wins", int((r == 2).sum()), "losses", int((r == -1).sum()), "mean", round(r.mean(), 3), "us", sum(x["us"] for x in items), "swept", sum(x["sw"] for x in items), "k med", np.median([x["k"] for x in items]))
