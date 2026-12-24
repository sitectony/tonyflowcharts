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
rng = np.random.default_rng(5); MAXM = 480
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
def sim(H, L, C, i, side, entry, risk):
    """from the 1-minute candle i on: R of fixed targets and of thirds (1R, 2R, rest 5R; stop to entry after 1R)"""
    h, l = H[i:i+MAXM], L[i:i+MAXM]; up = (h - entry) / risk if side > 0 else (entry - l) / risk; dn = (entry - l) / risk if side > 0 else (h - entry) / risk
    n = len(up); f = lambda m: int(np.argmax(m)) if m.any() else 10**6
    end = side * (C[min(i + MAXM, len(C)) - 1] - entry) / risk; s = f(dn >= 1); out = []
    for K in (1, 2, 3, 5): j = f(up >= K); out.append(K if j < s else -1 if s < 10**6 else end)
    a = f(up >= 1)
    if not a < s: r = -1 if s < 10**6 else end
    else:
        be = f(dn[a+1:] >= 0) + a + 1 if a + 1 < n else 10**6; r = 1 / 3
        for K in (2, 5): j = f(up >= K); r += (K if j < be else 0 if be < 10**6 else end) / 3
    out.append(r); out.append(float(up[:s + 1].max()) if s < 10**6 else float(up.max())); return out
def line(name, R, risk, base=None, nd=1):
    R = np.array(R)
    if len(R) < 25: print("OUT", f"{name:58s} n {len(R)} too few"); return
    m, se = R.mean(0), R.std(0) / len(R) ** .5
    s = " ".join(f"{q}:{m[i]:+.2f}±{1.96*se[i]:.2f}" for i, q in enumerate(("1:1", "1:2", "1:3", "1:5", "thirds")))
    w = " ".join(f"{(R[:, i] > 0).mean():.0%}" for i in range(5)); b = " | random " + " ".join(f"{x:+.2f}" for x in np.array(base).mean(0)[:5]) if base else ""
    print("OUT", f"{name:58s} n {len(R)} ({len(R)/nd:.1f}/day) stop {np.median(risk):.2f}% {s} win {w}{b}", flush=True)
for sym in ("BTCUSDT", "ETHUSDT", "SOLUSDT"):
    k, oi = load(sym); T = k.index.values; O, H, L, C = (k[x].values for x in "ohlc"); nd = len(T) / 1440
    # is the 5-minute OI value the one at its time stamp? its change should go with the volume before the stamp
    v5 = k.v.groupby(T // 300000 * 300000).sum(); d = oi.diff().abs().dropna(); print("OUT", sym, "days", round(nd), "OI points", len(oi), "| |dOI| vs volume of the 5 min before the stamp", round(np.corrcoef(d.values, v5.reindex(d.index - 300000).fillna(0))[0, 1], 2), "after", round(np.corrcoef(d.values, v5.reindex(d.index).fillna(0))[0, 1], 2), "one earlier", round(np.corrcoef(d.values, v5.reindex(d.index - 600000).fillna(0))[0, 1], 2))
    lo12 = pd.Series(L).rolling(720).min().shift(180).values; hi12 = pd.Series(H).rolling(720).max().shift(180).values # the 12 hours before the last 3
    lo3 = pd.Series(L).rolling(180).min().values; hi3 = pd.Series(H).rolling(180).max().values
    for tf in (1, 5, 15):
        g = T // (tf * 60000); q = k.assign(g=g).groupby("g"); X = pd.DataFrame({"o": q.o.first(), "h": q.h.max(), "l": q.l.min(), "c": q.c.last(), "v": q.v.sum(), "b": q.b.sum()})
        t = X.index.values * tf * 60000; o, h, l, c, v = (X[x].values for x in "ohlcv"); dl = 2 * X.b.values - v; end = t + tf * 60000
        med = pd.Series(v).rolling(1440 // tf, min_periods=50).median().shift(1).values
        if tf == 1: # OI over the 5 minutes that end with the signal candle (only such candles can be judged)
            doi = oi.reindex(end).values - oi.reindex(end - 300000).values; ok1 = True
        else: doi = oi.reindex(end).values - oi.reindex(t).values
        def signals(N, delta, oidir, vol):
            S = []
            for sd in (1, -1):
                g1 = ((c - o) * sd > 0) & (dl * sd * delta > 0) & (v >= vol * np.nan_to_num(med, nan=1e18))
                if tf != 1 and oidir: g1 &= np.nan_to_num(doi) * oidir > 0
                a = g1.copy()
                for j in range(1, N):
                    a[j:] &= g1[:-j]; a[:j] = False
                    u = np.zeros(len(c), bool); u[j:] = (c[j:] - c[:-j]) * sd > 0 if j == 1 else True
                    if j == 1: st = u
                if N > 1:
                    for j in range(N - 1): x = np.ones(len(c), bool); x[j:] = st[:len(c) - j]; a &= x
                if tf == 1 and oidir: a &= np.nan_to_num(doi) * oidir > 0
                b = a.copy(); b[1:] &= ~a[:-1]   # (the first time the run is complete)
                S += [(i, sd) for i in np.flatnonzero(b) if i >= N + 60]
            return sorted(S)
        def run(S, N, name, cond=None, base=True, half=False):
            R, K, W, BL = [], [], [], []; busy = {1: 0, -1: 0}
            for i, sd in S:
                m = int((end[i] - T[0]) // 60000)
                if m < 1000 or m >= len(T) - MAXM or m < busy[sd]: continue
                e = c[i]; stop = l[i-N+1] if sd > 0 else h[i-N+1]; stop -= sd * e * 1e-4; risk = (e - stop) * sd
                if risk / e < 5e-4 or risk / e > .02: continue
                if cond and not cond(m - 1, sd, e): continue
                r = sim(H, L, C, m, sd, e, risk); R.append(r); K.append(risk / e * 100); W.append(m)
                busy[sd] = m + 30
                if base:
                    for _ in range(6):
                        z = int(np.clip(m + rng.integers(-7 * 1440, 7 * 1440), 1000, len(T) - MAXM - 1)); BL.append(sim(H, L, C, z, sd, C[z-1], risk / e * C[z-1]))
            line(f"{sym} {tf}m {name}", R, K, BL if base else None, nd)
            if half and len(R) > 60:
                mid = len(T) // 2; w = np.array(W); r = np.array(R); print("OUT", "     halves (1:2, 1:3, thirds)", [[round(x, 2) for x in r[s][:, [1, 2, 4]].mean(0)] + [int(s.sum())] for s in (w < mid, w >= mid)], "slip 0.02%:", [round(x, 2) for x in (r[:, [1, 2, 4]] - (.02 / np.array(K))[:, None]).mean(0)], "best move before the stop, median R", round(float(np.median(r[:, 5])), 2))
            return R
        swept = lambda m, sd, e: (lo3[m] < lo12[m] < e) if sd > 0 else (hi3[m] > hi12[m] > e)
        S3 = signals(3, -1, 1, 0); V3 = signals(3, -1, 1, .8)
        run(S3, 3, "3 absorbed, OI up", half=True); run(V3, 3, "3 absorbed, OI up, volume >= 0.8 median", half=True)
        run(S3, 3, "3 absorbed, OI up, after a sweep", swept, half=True); run(S3, 3, "3 absorbed, OI up, no sweep", lambda *a: not swept(*a))
        run(signals(3, -1, -1, 0), 3, "3 absorbed, OI DOWN"); run(signals(3, 1, 1, 0), 3, "3 with delta WITH the move, OI up")
        run(signals(2, -1, 1, 0), 2, "2 absorbed, OI up"); run(signals(1, -1, 1, 0), 1, "1 absorbed, OI up"); run(signals(1, -1, -1, 1.5), 1, "1 absorbed, OI down, volume 1.5x")
