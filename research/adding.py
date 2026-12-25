# Adding on a repeated signal: while a position from "2 absorbed candles in a row" (1 minute, open interest up) is in profit,
# a new absorbed candle in the same direction appears. Is that second signal better, and does adding there help?
import io, zipfile, urllib.request, urllib.error, time, datetime as D, numpy as np, pandas as pd
from concurrent.futures import ThreadPoolExecutor
B = "https://data.binance.vision/data/futures/um/"
def csv(u, cols):
    for k in range(6):
        try: z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(u, timeout=60).read())); break
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            time.sleep(3)
        except Exception: time.sleep(3)
    else: return None
    raw = z.read(z.namelist()[0]); head = not raw[:1].isdigit()
    x = pd.read_csv(io.BytesIO(raw), header=0 if head else None); x = x.iloc[:, cols]; return x
A, Z = D.date(2025, 12, 1), D.date.today() - D.timedelta(days=1)
days = [A + D.timedelta(days=i) for i in range((Z - A).days + 1)]
rng = np.random.default_rng(5); MAXM = 1440
def load(sym):
    with ThreadPoolExecutor(24) as ex:
        k = list(ex.map(lambda d: csv(f"{B}daily/klines/{sym}/1m/{sym}-1m-{d}.zip", [0, 1, 2, 3, 4, 5, 9]), days))
        m = list(ex.map(lambda d: csv(f"{B}daily/metrics/{sym}/{sym}-metrics-{d}.zip", [0, 2]), days))
    def clean(L, n): 
        L = [x.set_axis(n, axis=1) for x in L if x is not None]; return pd.concat(L)
    k = clean(k, list("tohlcv") + ["b"]).drop_duplicates("t").sort_values("t"); k["t"] = k.t.astype("int64")
    m = clean(m, ["t", "oi"]); m["t"] = pd.to_datetime(m.t, utc=True).dt.as_unit("ms").astype("int64"); m = m.drop_duplicates("t").sort_values("t")
    t0, t1 = int(k.t.min()), int(k.t.max()); idx = np.arange(t0, t1 + 1, 60000)
    k = k.set_index("t").astype(float).reindex(idx); k["c"] = k.c.ffill()
    for c in "ohl": k[c] = k[c].fillna(k.c)
    k[["v", "b"]] = k[["v", "b"]].fillna(0)
    m["t"] = (m.t / 300000).round().astype("int64") * 300000
    return k, m.drop_duplicates("t").set_index("t").oi


HOR = 1440
def bracket(H, L, C, i, sd, e, risk, K):
    h, l = H[i:i+HOR], L[i:i+HOR]; up = (h - e) * sd if sd > 0 else (e - l); dn = (e - l) if sd > 0 else (h - e)
    f = lambda m: int(np.argmax(m)) if m.any() else 10**6
    j, s = f(up >= K * risk), f(dn >= risk)
    return K if j < s else -1 if s < 10**6 else sd * (C[min(i + HOR, len(C)) - 1] - e) / risk
def manage(H, L, C, i, sd, e, risk, again, tp, add, trail, maxadd=2):
    """R of the first risk. tp: [(target R, share)], the rest runs to 10R. again: minute -> stop of a repeated signal (entry at that minute's open = last close).
    add = 1: buy one more unit there; trail: the stop of everything goes under it. Targets of an added unit: 10R of the first risk from the first entry, like the rest."""
    units = [[e, 1.0]]; stop = e - sd * risk; got = 0.0; todo = list(tp); n = 0; worst = 0
    for m in range(i, min(i + HOR, len(C))):
        a = again.get((m, sd))
        if a is not None and m > i and n < maxadd and (C[m-1] - e) * sd >= risk and (a - stop) * sd > 0:
            n += 1
            if add: units.append([C[m-1], 1.0])
            if trail: stop = a
        lo, hi = (L[m], H[m]) if sd > 0 else (H[m], L[m])
        if (lo - stop) * sd <= 0:
            return got + sum(q * (stop - p) * sd / risk for p, q in units), n
        while todo and (hi - e) * sd >= todo[0][0] * risk:
            K, share = todo.pop(0); got += share * K; units[0][1] -= share
        if (hi - e) * sd >= 10 * risk: return got + sum(q * (e + sd * 10 * risk - p) * sd / risk for p, q in units), n
    x = C[min(i + HOR, len(C)) - 1]; return got + sum(q * (x - p) * sd / risk for p, q in units), n
ALL = {}
def st(name, x, w=None):
    x = np.array(x, float); print("OUT", f"{name:52s} n {len(x):5d} mean {x.mean():+.3f} ± {1.96*x.std()/max(1,len(x))**.5:.3f}  win {(x>0).mean():.0%}  worst {x.min():.1f} best {x.max():.1f} median {np.median(x):+.2f}" if len(x) else f"{name} none", flush=True)
for sym in ("BTCUSDT", "ETHUSDT", "SOLUSDT", "HYPEUSDT", "ZECUSDT"):
    k, oi = load(sym); T = k.index.values; o, h, l, c, v, b = (k[x].values for x in "ohlcvb"); n = len(T); end = T + 60000; dl = 2 * b - v
    med = np.nan_to_num(pd.Series(v).rolling(1440, min_periods=50).median().shift(1).values, nan=1e18); share = np.abs(dl) / np.maximum(v, 1e-9)
    st5 = end // 300000 * 300000                # the last open interest value known at the close (up to 4 minutes old), against 5 minutes before it
    A = oi.reindex(st5).values; B0 = oi.reindex(st5 - 300000).values; doi = np.nan_to_num((A - B0) / B0 * 100)
    one, two = {}, {}
    for sd in (1, -1):
        g = ((c - o) * sd > 0) & (dl * sd < 0) & (v >= med) & (share >= .05); s2 = g & np.r_[False, g[:-1]] & np.r_[False, (c[1:] - c[:-1]) * sd > 0] & (doi > .05)
        first = s2 & ~np.r_[False, s2[:-1]]
        for i in np.flatnonzero(first): two[(i + 1, sd)] = (l[i-1] if sd > 0 else h[i-1]) - sd * c[i] * 1e-4
        for i in np.flatnonzero(g & (doi > 0)): one[(i + 1, sd)] = (l[i] if sd > 0 else h[i]) - sd * c[i] * 1e-4
    keys = sorted(q for q in two if 1500 < q[0] < n - HOR - 1); busy = {1: 0, -1: 0}; R = ALL
    def put(name, x): R.setdefault(name, []).append(x)
    for m, sd in keys:
        e = c[m-1]; stop = two[(m, sd)]; r = (e - stop) * sd
        if not 5e-4 <= r / e <= .03: continue
        put("signal, all: 1:3", bracket(h, l, c, m, sd, e, r, 3)); put("signal, all: 1:10", bracket(h, l, c, m, sd, e, r, 10))
        if m < busy[sd]: continue
        busy[sd] = m + 30
        tp = [(2, 1/3), (5, 1/3)]
        a, q = manage(h, l, c, m, sd, e, r, {}, [], 0, 0); put("A one unit to 10R", a)
        put("B thirds at 2R, 5R, rest 10R", manage(h, l, c, m, sd, e, r, {}, tp, 0, 0)[0])
        for nm, again in (("same signal", two), ("any absorbed candle", one)):
            x, q = manage(h, l, c, m, sd, e, r, again, tp, 1, 1); put(f"C thirds + add + stop under it ({nm})", x)
            y, _ = manage(h, l, c, m, sd, e, r, again, tp, 0, 1); z, _ = manage(h, l, c, m, sd, e, r, {}, tp, 0, 0); w, _ = manage(h, l, c, m, sd, e, r, again, [], 1, 1)
            put(f"D thirds, no add, only move the stop ({nm})", y); put(f"E no thirds, add + stop under it ({nm})", w)
            if q: put(f"   trades with an add ({nm}): C", x); put(f"   the same trades without anything (B)", z) if nm == "same signal" else put("   the same trades without anything (B) any", z); put(f"   the same trades, only stop moved ({nm})", y)
        # the repeated signal on its own: the first one that comes while this position is at least 1R in profit and not stopped
        for nm, again in (("same signal", two), ("any absorbed candle", one)):
            for j in range(m + 1, min(m + 480, n - HOR - 1)):
                if (l[j-1] <= stop if sd > 0 else h[j-1] >= stop): break
                s2_ = again.get((j, sd))
                if s2_ is None or (c[j-1] - e) * sd < r: continue
                e2 = c[j-1]; r2 = (e2 - s2_) * sd
                if not 5e-4 <= r2 / e2 <= .03: continue
                for K in (3, 10): put(f"repeat ({nm}) on its own 1:{K}", bracket(h, l, c, j, sd, e2, r2, K))
                for _ in range(3):
                    z = int(np.clip(j + rng.integers(-7 * 1440, 7 * 1440), 1500, n - HOR - 1)); put(f"   random entry like it ({nm}) 1:10", bracket(h, l, c, z, sd, c[z-1], r2 / e2 * c[z-1], 10))
                break
    print("OUT", sym, "done", len(keys), flush=True)
    for q in ("A one unit to 10R", "B thirds at 2R, 5R, rest 10R", "C thirds + add + stop under it (same signal)", "C thirds + add + stop under it (any absorbed candle)", "repeat (same signal) on its own 1:10", "repeat (any absorbed candle) on its own 1:10"):
        x = R[q][ALL.get("#" + q, 0):]; ALL["#" + q] = len(R[q]); st("  " + sym[:4] + " " + q, x)
print("OUT ==== all five")
for q, x in ALL.items():
    if q[0] != "#": st(q, x)
