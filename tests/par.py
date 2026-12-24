# "Three absorbed candles": three candles in a row that close green and each higher, while market sellers prevail in each
# (delta < 0) and open interest rises: new shorts are being absorbed. Entry at the close of the third, stop under the low
# of the first. (Shorts: the mirror image.) Compared with entries at random moments with the same stop and direction.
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
A, Z = D.date.today() - D.timedelta(days=16), D.date.today() - D.timedelta(days=1)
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

for sym in ("BTCUSDT", "HYPEUSDT"):
    k, oi = load(sym); T = k.index.values; O, H, L, C = (k[x].values for x in "ohlc"); nd = len(T) / 1440
    out = {"mins": [[int(a), *map(float, b)] for a, b in zip(T, k[["o","h","l","c","v","b"]].values)], "oi": [[int(a), float(b)] for a, b in oi.items()], "sig": {}}
    for tf in (1, 5, 15):
        g = T // (tf * 60000); q = k.assign(g=g).groupby("g"); X = pd.DataFrame({"o": q.o.first(), "h": q.h.max(), "l": q.l.min(), "c": q.c.last(), "v": q.v.sum(), "b": q.b.sum()})
        t = X.index.values * tf * 60000; o, h, l, c, v = (X[x].values for x in "ohlcv"); dl = 2 * X.b.values - v; end = t + tf * 60000; n = len(c)
        med = np.nan_to_num(pd.Series(v).rolling(1440 // tf, min_periods=50).median().shift(1).values, nan=1e18); share = np.abs(dl) / np.maximum(v, 1e-9)
        E1 = oi.reindex(end).values
        def sig(N, vol, shr, oig, od=1):
            S = []
            for sd in (1, -1):
                g1 = ((c - o) * sd > 0) & (dl * sd < 0) & (v >= vol * med) & (share >= shr)
                w = max(1, 5 // tf) if tf == 1 else N      # OI over the whole run (1m: over the 5 minutes ending with it)
                ref = np.roll(E1, w); d = (E1 - ref) / ref * 100; a = g1.copy()
                for j in range(1, N): a &= np.r_[np.zeros(j, bool), g1[:-j]]
                for j in range(N - 1): st = np.r_[False, (c[1:] - c[:-1]) * sd > 0]; a &= np.r_[np.zeros(j, bool), st[:n-j]] if j else st
                a &= np.nan_to_num(d) * od > oig
                S += [(i, sd) for i in np.flatnonzero(a & ~np.r_[False, a[:-1]]) if i > N + 60]
            return sorted(S)
        one = {s: 1 for s in sig(1, 1, 0, 0)} if tf > 1 else None
        for nm, N, vol, shr, oig, od in (("usual", 2, 1, .05, .05, 1), ("usual", 1, 1, .05, .05, 1), ("very", 1, 3, .1, .2, 1), ("strong", 1, 1.5, .05, .1, -1)):
            L = []
            for i, sd in sig(N, vol, shr, oig, od):
                stop = (l[i-N+1] if sd > 0 else h[i-N+1]) - sd * c[i] * 1e-4; r = (c[i] - stop) * sd / c[i]
                if 5e-4 <= r <= .03: L.append([int(end[i]), int(sd)])
            out["sig"][f"{tf}|{N}|{nm}|{od}"] = L
    import json; json.dump(out, open(f"/tmp/{sym}.json", "w"))
