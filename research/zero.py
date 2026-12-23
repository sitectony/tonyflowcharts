# Zero prints: do prices come back to them more often, and react there more often, than to other places of the same kind of candle?
import io, zipfile, urllib.request, datetime as D, numpy as np, pandas as pd
rng = np.random.default_rng(1)
def day(sym, d):
    u = f"https://data.binance.vision/data/futures/um/daily/aggTrades/{sym}/{sym}-aggTrades-{d}.zip"
    z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(u, timeout=120).read()))
    raw = z.open(z.namelist()[0]); head = raw.peek(20)[:3]
    x = pd.read_csv(raw, header=0 if not head[:1].isdigit() else None, usecols=[1, 2, 5, 6]); x.columns = ["p", "q", "t", "m"]
    if x.m.dtype != bool: x["m"] = x.m.astype(str).str.lower() == "true"
    return x
def runs(mask):
    d = np.diff(np.concatenate([[0], mask.astype(int), [0]])); return list(zip(np.where(d == 1)[0], np.where(d == -1)[0]))
for sym, nd, tick, rows in (("QQQUSDT", 12, .01, (1, 2, 5, 10)), ("BTCUSDT", 8, .1, (10, 25, 50, 100))):
    t0 = D.date.today() - D.timedelta(days=1); xs = []
    for i in range(nd):
        try: xs.append(day(sym, t0 - D.timedelta(days=i)))
        except Exception as e: print(sym, i, e)
    x = pd.concat(xs).sort_values("t", kind="stable"); x["b"] = x.t // 60000; x["k"] = np.rint(x.p / tick).astype(np.int64)
    g = x.groupby("b").k; C = pd.DataFrame({"o": g.first(), "h": g.max(), "l": g.min(), "c": g.last()})
    b0 = C.index[0]; C = C.reindex(range(b0, C.index[-1] + 1)); C["c"] = C.c.ffill()
    for q in "ohl": C[q] = C[q].fillna(C.c)
    o, h, l, c = (C[q].values.astype(float) for q in "ohlc"); n = len(c)
    med = pd.Series(h - l).rolling(120, min_periods=30).median().shift(1).values
    print("OUT", sym, "minutes", n, "median 1m range", np.nanmedian(h - l) * tick)
    for row in rows:
        x["r"] = x.k // row
        s = x.groupby(["b", "r", "m"]).q.sum().unstack(fill_value=0).reindex(columns=[False, True], fill_value=0)
        bs = s.index.get_level_values(0).values; rs = s.index.get_level_values(1).values; B = s[False].values; S = s[True].values
        cut = np.flatnonzero(np.diff(bs)) + 1; st = np.concatenate([[0], cut]); en = np.concatenate([cut, [len(bs)]])
        for mn in (2, 3, 5):
            Z = []
            for a, z in zip(st, en):
                r0, r1 = rs[a], rs[z - 1]
                if r1 - r0 + 1 < mn + 2: continue
                bb = np.zeros(r1 - r0 + 1); ss = bb.copy(); bb[rs[a:z] - r0] = B[a:z]; ss[rs[a:z] - r0] = S[a:z]
                i = bs[a] - b0
                for side, v in ((1, ss), (-1, bb)):       # up candle: nobody sold there; down candle: nobody bought
                    if (c[i] - o[i]) * side <= 0: continue
                    for u, w in runs(v[1:-1] == 0):       # (the outermost rows are one-sided in every candle)
                        if w - u >= mn: Z.append((i, side, (r0 + 1 + u) * row, (r0 + 1 + w) * row))
            Z = [z for z in Z if med[z[0]] > 0 and ((c[z[0]] - z[3]) if z[1] > 0 else (z[2] - c[z[0]])) >= 0.3 * med[z[0]]]
            if len(Z) < 60: print("OUT", sym, "row", row * tick, "min", mn, "n", len(Z)); continue
            has = {}
            for z in Z: has.setdefault((z[0], z[1]), []).append(z)
            # same direction and candle size, zone at the same share of the candle, but traded both ways there
            idx = {sd: np.array([i for i in range(n) if med[i] > 0 and (c[i] - o[i]) * sd > 0]) for sd in (1, -1)}
            rel = {sd: (h[idx[sd]] - l[idx[sd]]) / med[idx[sd]] for sd in idx}
            F = []
            for i, sd, lo, hi in Z:
                R = (h[i] - l[i]) / med[i]; cand = idx[sd][np.abs(np.log(rel[sd] / R)) < .15]
                for _ in range(8):
                    if not len(cand): break
                    j = rng.choice(cand)
                    if j == i: continue
                    near = (c[i] - hi if sd > 0 else lo - c[i]) / med[i] * med[j]; w = (hi - lo) / med[i] * med[j]
                    a, bz = (c[j] - near - w, c[j] - near) if sd > 0 else (c[j] + near, c[j] + near + w)
                    if a < l[j] or bz > h[j] or any(q[2] < bz and q[3] > a for q in has.get((j, sd), [])): continue
                    F.append((j, sd, a, bz)); break
            def ev(L):
                t = {30: 0, 120: 0}; win = los = 0; fvg = 0; m = 0
                for i, sd, lo, hi in L:
                    if i + 241 > n: continue
                    m += 1
                    if i > 0 and (h[i-1] < hi and l[i+1] > lo and l[i+1] > h[i-1] if sd > 0 else l[i-1] > lo and h[i+1] < hi and h[i+1] < l[i-1]): fvg += 1
                    e = hi if sd > 0 else lo; hit = np.flatnonzero(l[i+1:i+121] <= e if sd > 0 else h[i+1:i+121] >= e)
                    if not len(hit): continue
                    k = hit[0]; t[120] += 1; t[30] += k < 30; j = i + 1 + k; d = max(med[i] * 1.5, (hi - lo) * 1.2)
                    H, Lw = h[j:j+120], l[j:j+120]                       # from the edge of the zone: d away before d through
                    up = np.flatnonzero(H >= e + d); dn = np.flatnonzero(Lw <= e - d)
                    u = up[0] if len(up) else 999; v = dn[0] if len(dn) else 999
                    if u == v: continue
                    good = u < v if sd > 0 else v < u; win += good; los += not good
                q = win / max(1, win + los)
                return f"n {m} back30 {t[30]/m:.1%} back120 {t[120]/m:.1%} bounce {q:.1%}±{1.96*(q*(1-q)/max(1,win+los))**.5:.1%} fvg {fvg/m:.0%}"
            print("OUT", sym, "row", round(row * tick, 3), "min", mn, "per day", round(len(Z) / nd), "| ZERO", ev(Z), "| CONTROL", ev(F))
