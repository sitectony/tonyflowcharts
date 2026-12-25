# Does the place and the time matter? The signal "2 absorbed candles in a row, 1 minute, open interest up" split by context that was
# written down before looking: the US cash session, liquidity taken first (a level pierced in the last hour and won back), a flush of the
# other side before. 2024-01..2025-11 was never used in the earlier tests; 2025-12.. was. Control: the same minute of the day, other days.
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
A, Z = D.date(2024, 1, 1), D.date.today() - D.timedelta(days=1)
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

def manage_(H, L, C, i, sd, e, risk):
    """thirds at 2R and 5R, the rest to 10R, the stop stays"""
    h, l = H[i:i+HOR], L[i:i+HOR]; up = (h - e) if sd > 0 else (e - l); dn = (e - l) if sd > 0 else (h - e)
    f = lambda m: int(np.argmax(m)) if m.any() else 10**6
    s = f(dn >= risk); r = 0; x = sd * (C[min(i + HOR, len(C)) - 1] - e) / risk
    for K in (2, 5, 10): j = f(up >= K * risk); r += (K if j < s else -1 if s < 10**6 else x) / 3
    return r
ROWS = []
for sym in ("BTCUSDT", "ETHUSDT", "SOLUSDT", "HYPEUSDT", "ZECUSDT"):
    k, oi = load(sym); T = k.index.values; o, h, l, c, v, b = (k[x].values for x in "ohlcvb"); n = len(T); end = T + 60000; dl = 2 * b - v
    med = np.nan_to_num(pd.Series(v).rolling(1440, min_periods=50).median().shift(1).values, nan=1e18); share = np.abs(dl) / np.maximum(v, 1e-9)
    st5 = end // 300000 * 300000; A = oi.reindex(st5).values; doi = np.nan_to_num((A - oi.reindex(st5 - 300000).values) / A * 100)
    hour = oi.reindex(st5 - 300000).values; peak = pd.Series(hour).rolling(60, min_periods=20).max().values; drop = np.nan_to_num((hour - peak) / peak * 100)
    et = pd.to_datetime(T, unit="ms", utc=True).tz_convert("America/New_York"); mod = np.asarray(et.hour * 60 + et.minute); wd = np.asarray(et.dayofweek); us = (mod >= 570) & (mod < 960) & (wd < 5)
    day = T // 86400000; eday = np.asarray((et.tz_localize(None) - pd.Timestamp("1970-01-01")).days)
    S = pd.DataFrame({"d": day, "h": h, "l": l}); g = S.groupby("d"); H1, L1 = g.h.max(), g.l.min(); allw = np.arange(day.min(), day.max() + 1)
    PDH, PDL = H1.reindex(day - 1).values, L1.reindex(day - 1).values
    U = pd.DataFrame({"d": eday[us], "h": h[us], "l": l[us]}).groupby("d"); uh, ul = U.h.max(), U.l.min(); rg = np.arange(eday.min(), eday.max() + 2)
    uh, ul = uh.reindex(rg).ffill(), ul.reindex(rg).ffill(); USH, USL = uh.reindex(eday - 1).values, ul.reindex(eday - 1).values
    wk = (day + 3) // 7; g = pd.DataFrame({"d": wk, "h": h, "l": l}).groupby("d"); PWH, PWL = g.h.max().reindex(wk - 1).values, g.l.min().reindex(wk - 1).values
    lo60, hi60 = pd.Series(l).rolling(60).min().values, pd.Series(h).rolling(60).max().values
    lo12, hi12 = pd.Series(l).rolling(720).min().shift(60).values, pd.Series(h).rolling(720).max().shift(60).values
    lo4, hi4 = pd.Series(l).rolling(240).min().shift(60).values, pd.Series(h).rolling(240).max().shift(60).values
    last = {1: -99, -1: -99}; q0 = len(ROWS)
    for sd in (1, -1):
        g = ((c - o) * sd > 0) & (dl * sd < 0) & (v >= med) & (share >= .05); s2 = g & np.r_[False, g[:-1]] & np.r_[False, (c[1:] - c[:-1]) * sd > 0] & (doi > .05)
        first = s2 & ~np.r_[False, s2[:-1]]
        for i in np.flatnonzero(first):
            if i < 11000 or i > n - HOR - 2: continue
            e = c[i]; stop = (l[i-1] if sd > 0 else h[i-1]) - sd * e * 1e-4; r = (e - stop) * sd
            if not 5e-4 <= r / e <= .03: continue
            if sd > 0: s12 = lo60[i] < lo12[i] < e; lv = any(lo60[i] < q < e and lo4[i] > q for q in (PDL[i], USL[i], PWL[i]))
            else: s12 = hi60[i] > hi12[i] > e; lv = any(hi60[i] > q > e and hi4[i] < q for q in (PDH[i], USH[i], PWH[i]))
            row = dict(sym=sym, t=int(end[i]), sd=sd, stop=r / e * 100, us=bool(us[min(i+1, n-1)]), us2=bool(us[min(i+1, n-1)] and mod[i+1] < 690), wk=bool(wd[i] < 5), s12=bool(s12), lv=bool(lv), flush=bool(drop[i] < -.5))
            for K in (3, 5, 10): row[K] = bracket(h, l, c, i + 1, sd, e, r, K)
            row["m"] = manage_(h, l, c, i + 1, sd, e, r)
            zz = []
            while len(zz) < 3:
                j = i + 1 + 1440 * int(rng.integers(-30, 31))
                if j == i + 1 or j < 1500 or j > n - HOR - 1: continue
                if us[i] != us[j-1]: continue
                zz.append((bracket(h, l, c, j, sd, c[j-1], r / e * c[j-1], 3), bracket(h, l, c, j, sd, c[j-1], r / e * c[j-1], 10), manage_(h, l, c, j, sd, c[j-1], r / e * c[j-1])))
            row["z3"], row["z10"], row["zm"] = np.mean(zz, axis=0); ROWS.append(row)
    print("OUT", sym, len(ROWS) - q0, pd.to_datetime(T[0], unit="ms").date(), flush=True)
X = pd.DataFrame(ROWS); cut = int(pd.Timestamp("2025-12-01", tz="UTC").timestamp() * 1000); X["new"] = X.t < cut
def f(x): return f"{x.mean():+.2f}±{1.96*x.std()/max(1,len(x))**.5:.2f}"
def show(nm, m):
    for per, q in (("all", X[m]), ("24-01..25-11", X[m & X.new]), ("25-12..", X[m & ~X.new])):
        if len(q) < 25: print("OUT", f"{nm:44s} {per:13s} n {len(q)}"); continue
        cost = (.02 / q.stop).mean()
        print("OUT", f"{nm:44s} {per:13s} n {len(q):6d} stop {q.stop.median():.2f}% cost .02%={cost:.2f}R | 1:3 {f(q[3])} ({q.z3.mean():+.2f}) 1:5 {f(q[5])} 1:10 {f(q[10])} ({q.z10.mean():+.2f}) thirds {f(q.m)} ({q.zm.mean():+.2f}) win {(q.m>0).mean():.0%} reach10 {(q[10]>=10).mean():.0%}", flush=True)
a = pd.Series(True, index=X.index); liq = X.s12 | X.lv
for nm, m in (("all signals", a), ("US session", X.us), ("US first 2 hours", X.us2), ("not US, weekday", ~X.us & X.wk), ("weekend", ~X.wk), ("12h extreme taken and won back", X.s12), ("day/US/week level taken and won back", X.lv), ("either (liquidity)", liq), ("flush before", X.flush), ("liquidity + flush", liq & X.flush),
              ("US + liquidity", X.us & liq), ("US + liquidity + flush", X.us & liq & X.flush), ("US first 2h + liquidity", X.us2 & liq), ("US, no liquidity", X.us & ~liq), ("not US + liquidity", ~X.us & liq)): show(nm, m)
for s_ in X.sym.unique(): show("US + liquidity " + s_[:4], X.us & liq & (X.sym == s_)); show("liquidity " + s_[:4], liq & (X.sym == s_))
