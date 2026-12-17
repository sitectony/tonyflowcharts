"""Setup (delta against + OI falling + close our way) with trade management:
first stop 0.3%; at +2R move the stop to breakeven or +1R; then a far target (5R, 10R) or a trailing stop.
Held up to 24 h. Compared with the same management on random entries.

Usage: python analyze3.py data_dir out_dir SYMBOL
"""
import os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(__file__))
import analyze2
from analyze import Market, load, md, RULES

S = RULES["stop"]
HOLD_MS = 24 * 3_600_000
VARIANTS = {
    "тейк 1:2": dict(T=2),
    "тейк 1:5": dict(T=5),
    "тейк 1:10": dict(T=10),
    "на +2R стоп у б/з, тейк 1:5": dict(trig=2, s2=0, T=5),
    "на +2R стоп у +1R, тейк 1:5": dict(trig=2, s2=1, T=5),
    "на +2R стоп у +1R, тейк 1:10": dict(trig=2, s2=1, T=10),
    "на +2R стоп у +1R, далі трейлінг 2R": dict(trig=2, s2=1, trail=2),
    "половина на +2R, решта б/з, тейк 1:10": dict(trig=2, s2=0, T=10, partial=0.5),
}


def first(mask):
    return int(mask.argmax()) if mask.any() else None


def manage(up, dn, cl, T=None, trig=None, s2=0.0, trail=None, partial=0.0):
    """up/dn/cl: favourable extreme, adverse extreme, close of each 5-second bar, in R from the entry."""
    if trig is None:
        fs, ft = first(dn <= -1), first(up >= T)
        if fs is not None and (ft is None or fs <= ft):
            return -1.0
        return float(T) if ft is not None else float(cl[-1])
    fs, ft = first(dn <= -1), first(up >= trig)
    if fs is not None and (ft is None or fs <= ft):
        return -1.0
    if ft is None:
        return float(cl[-1])
    done, w = partial * trig, 1 - partial
    k = ft + 1
    if k >= len(up):
        return done + w * float(cl[-1])
    u, d = up[k:], dn[k:]
    if trail:
        seen = np.maximum.accumulate(np.r_[up[ft], u[:-1]])
        stop = np.maximum(s2, seen - trail)
    else:
        stop = np.full(len(u), float(s2))
    fs2 = first(d <= stop)
    ft2 = first(u >= T) if T else None
    if fs2 is not None and (ft2 is None or fs2 <= ft2):
        return done + w * float(stop[fs2])
    if ft2 is not None:
        return done + w * float(T)
    return done + w * float(cl[-1])


def path(mk, j, entry, d):
    j1 = np.searchsorted(mk.s_t, mk.s_t[j] + HOLD_MS)
    h, l, c = mk.s_h[j:j1], mk.s_l[j:j1], mk.s_c[j:j1]
    if d > 0:
        return (h / entry - 1) / S, (l / entry - 1) / S, (c / entry - 1) / S
    return (1 - l / entry) / S, (1 - h / entry) / S, (1 - c / entry) / S


def mfe_before_stop(up, dn):
    fs = first(dn <= -1)
    seg = up if fs is None else up[:fs + 1]
    return float(seg.max()) if len(seg) else 0.0


def summarize(rs, ts, mid, rng=np.random.default_rng(3)):
    r = np.asarray(rs, float); t = np.asarray(ts)
    if len(r) == 0:
        return dict(n=0)
    net = r - RULES["fees"] / S
    bs = [rng.choice(r, len(r)).mean() for _ in range(2000)]
    return dict(n=len(r), win=round(100 * (r > 0).mean(), 1), avgR=round(r.mean(), 3), netR=round(net.mean(), 3),
                lo95=round(np.percentile(bs, 2.5), 3), hi95=round(np.percentile(bs, 97.5), 3),
                half1=round(r[t < mid].mean(), 3) if (t < mid).any() else None,
                half2=round(r[t >= mid].mean(), 3) if (t >= mid).any() else None)


def main():
    data, out, sym = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(out, exist_ok=True)
    sec5, min1, fp, oi = load(data)
    mk = Market(sec5, min1, fp, oi)
    analyze2.mk_oi_values = oi.oi.to_numpy(float)
    rows, evrows = [], []
    mid = min1.t.median()
    for minutes in (5, 15):
        c = analyze2.candles(mk, minutes)
        res = {v: [] for v in VARIANTS}; ts = []; mfes = []
        for side in ("long", "short"):
            d = 1 if side == "long" else -1
            for i in analyze2.signals(c, side, ["delta", "close", "oi"], False):
                j = np.searchsorted(mk.s_t, c.end.iat[i])
                if j >= len(mk.s_t) - 10:
                    continue
                up, dn, cl = path(mk, j, c.c.iat[i], d)
                ts.append(c.t.iat[i]); m = mfe_before_stop(up, dn); mfes.append(m)
                rr = {v: manage(up, dn, cl, **kw) for v, kw in VARIANTS.items()}
                for v in VARIANTS:
                    res[v].append(rr[v])
                evrows.append(dict(symbol=sym, tf=minutes, side=side, t=int(c.t.iat[i]), entry=c.c.iat[i], mfe_R=m, **rr))
        mf = np.asarray(mfes)
        for v in VARIANTS:
            rows.append(dict(symbol=sym, tf=f"{minutes}m", entries="СЕТАП", variant=v, **summarize(res[v], ts, mid),
                             reach2=round(100 * (mf >= 2).mean(), 1) if len(mf) else None,
                             reach5=round(100 * (mf >= 5).mean(), 1) if len(mf) else None,
                             reach10=round(100 * (mf >= 10).mean(), 1) if len(mf) else None))
        print(sym, minutes, "signals", len(ts), flush=True)
    # random entries, same management
    res = {v: [] for v in VARIANTS}; ts = []; mfes = []
    for k in range(1440, len(mk.m_t) - 300, 241):
        j = np.searchsorted(mk.s_t, mk.m_t[k] + 60_000)
        for d in (1, -1):
            up, dn, cl = path(mk, j, mk.m_c[k], d)
            ts.append(mk.m_t[k]); mfes.append(mfe_before_stop(up, dn))
            for v, kw in VARIANTS.items():
                res[v].append(manage(up, dn, cl, **kw))
    mf = np.asarray(mfes)
    for v in VARIANTS:
        rows.append(dict(symbol=sym, tf="-", entries="ВИПАДКОВІ", variant=v, **summarize(res[v], ts, mid),
                         reach2=round(100 * (mf >= 2).mean(), 1), reach5=round(100 * (mf >= 5).mean(), 1),
                         reach10=round(100 * (mf >= 10).mean(), 1)))
    tab = pd.DataFrame(rows)
    tab.to_csv(f"{out}/manage_{sym}.csv", index=False)
    pd.DataFrame(evrows).to_csv(f"{out}/manage_events_{sym}.csv", index=False)
    with open(f"{out}/MANAGE_{sym}.md", "w") as f:
        f.write(f"# {sym}: setup with trade management\n\n" + md(tab) + "\n")
    print(tab.to_string(), flush=True)


if __name__ == "__main__":
    main()
