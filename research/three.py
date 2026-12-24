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

def paths(H, L, C, i, sd, e, risk):
    h, l = H[i:i+MAXM], L[i:i+MAXM]; up = (h - e) / risk if sd > 0 else (e - l) / risk; dn = (e - l) / risk if sd > 0 else (h - e) / risk
    end = sd * (C[min(i + MAXM, len(C)) - 1] - e) / risk; f = lambda m, d=10**6: int(np.argmax(m)) if m.any() else d
    s = f(dn >= 1); o = {}
    for K in (3, 5, 10, 20): j = f(up >= K); o[f"1:{K}"] = K if j < s else -1 if s < 10**6 else end
    for B in (1, 2, 3):   # stop to the entry after +B, target 10
        a = f(up >= B)
        if a >= s: o[f"be{B}"] = -1 if s < 10**6 else end; continue
        z = a + 1 + f(dn[a+1:] >= 0); j = f(up >= 10); o[f"be{B}"] = 10 if j < min(z, 10**6) else 0 if z < 10**6 else end
    # a third at 2R, a third at 5R, the rest up to 20R; stop to the entry after 2R
    a = f(up >= 2)
    if a >= s: o["scale"] = -1 if s < 10**6 else end
    else:
        z = a + 1 + f(dn[a+1:] >= 0); r = 2 / 3
        for K in (5, 20): j = f(up >= K); r += (K if j < min(z, 10**6) else 0 if z < 10**6 else end) / 3
        o["scale"] = r
    o["mfe"] = float(up[:s+1].max()) if s < 10**6 else float(up.max()); o["stopped"] = s if s < 10**6 else -1
    return o
def show(name, rows, base, nd):
    X, Y = pd.DataFrame(rows), pd.DataFrame(base)
    if len(X) < 30: print("OUT", name, "n", len(X)); return
    ks = ["1:3", "1:5", "1:10", "1:20", "be1", "be2", "be3", "scale", "re"]
    print("OUT", f"{name:44s} n {len(X):5d} {len(X)/nd:5.2f}/day stop {X.risk.median():.2f}% " + " ".join(f"{k} {X[k].mean():+.2f}±{1.96*X[k].std()/len(X)**.5:.2f}({Y[k].mean():+.2f})" if k in Y else f"{k} {X[k].mean():+.2f}±{1.96*X[k].std()/len(X)**.5:.2f}" for k in ks) + " reach3/5/10R " + "/".join(f"{(X.mfe>=q).mean():.0%}" for q in (3, 5, 10)) + " random " + "/".join(f"{(Y.mfe>=q).mean():.0%}" for q in (3, 5, 10)), flush=True)
for sym in ("BTCUSDT", "ETHUSDT", "SOLUSDT", "HYPEUSDT", "ZECUSDT"):
    k, oi = load(sym); T = k.index.values; O, H, L, C = (k[x].values for x in "ohlc"); nd = len(T) / 1440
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
        PR = {"usual": (1, .05, .05), "strong": (1.5, .05, .1), "very": (3, .1, .2)}
        for (pn, (vol, shr, oig)), N, od in [(p, N, od) for od in (1, -1) for p in PR.items() for N in (1, 2, 3)]:
            if od < 0 and N == 3: continue
            if not ((tf, N) in ((1, 1), (1, 2), (1, 3), (5, 1), (5, 2), (15, 1), (15, 2)) and (od > 0 or N == 1)):
                S = sig(N, vol, shr, oig, od); print("OUT", f"FREQ {sym} {tf}m N{N} {pn} {od} {len(S)/(nd*(0.2 if tf==1 else 1)):.2f}"); continue
            rows, base, busy = [], [], {1: 0, -1: 0}; S = sig(N, vol, shr, oig, od); print("OUT", f"FREQ {sym} {tf}m N{N} {pn} {od} {len(S)/(nd*(0.2 if tf==1 else 1)):.2f}")
            for i, sd in S:
                m = int((end[i] - T[0]) // 60000)
                if m < 1000 or m >= len(T) - MAXM or m < busy[sd]: continue
                e = c[i]; stop = (l[i-N+1] if sd > 0 else h[i-N+1]) - sd * e * 1e-4; risk = (e - stop) * sd
                if risk / e < 5e-4 or risk / e > .03: continue
                x = paths(H, L, C, m, sd, e, risk); x["risk"] = risk / e * 100
                # stopped within an hour: once more, when a candle closes back beyond the entry within the next 30 minutes; stop at the new extreme
                x["re"] = x["1:5"]
                if 0 <= x["stopped"] <= 60:
                    a = m + x["stopped"]; w = C[a+1:a+31]; j = np.flatnonzero((w - e) * sd > 0)
                    if len(j):
                        z = a + 1 + int(j[0]); ext = L[a:z+1].min() if sd > 0 else H[a:z+1].max(); e2 = C[z]; r2 = (e2 - ext) * sd + e * 1e-4
                        if z + 1 < len(T) - MAXM and r2 / e2 < .03: x["re"] += paths(H, L, C, z + 1, sd, e2, r2)["1:5"]
                rows.append(x); busy[sd] = m + 30
                for _ in range(2 if len(rows) > 1500 else 5):
                    z = int(np.clip(m + rng.integers(-7 * 1440, 7 * 1440), 1000, len(T) - MAXM - 1)); base.append(paths(H, L, C, z, sd, C[z-1], risk / e * C[z-1]))
            show(f"{sym} {tf}m N{N} {pn} x oi{'+' if od > 0 else '-'}", rows, base, nd * (0.2 if tf == 1 else 1))
