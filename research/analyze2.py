"""Setup: aggressive delta against us + open interest falling + the candle still closes our way.

Long:  candle delta among the most negative of the past day, OI fell during the candle, candle closes green.
Short: mirror (delta among the most positive, OI fell, candle closes red).
Each piece is also tested alone, so we can see which one carries the result. Anywhere and near VAL/VAH.

Usage: python analyze2.py data_dir out_dir
"""
import os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(__file__))
from analyze import Market, load, profiles, stats, md, RULES, GRID

NEAR = 0.002          # "near a level": candle extreme within 0.2% of VAL (long) / VAH (short)
COOLDOWN_MIN = 30     # one signal per side per 30 minutes


def candles(mk, minutes):
    ms = minutes * 60_000
    k = mk.m_t // ms
    df = pd.DataFrame({"k": k, "o": mk.m_o, "h": mk.m_h, "l": mk.m_l, "c": mk.m_c, "buy": mk.m_buy, "sell": mk.m_sell, "n": 1})
    g = df.groupby("k")
    c = pd.DataFrame({"o": g.o.first(), "h": g.h.max(), "l": g.l.min(), "c": g.c.last(),
                      "delta": g.buy.sum() - g.sell.sum(), "n": g.n.sum()}).reset_index()
    c = c[c.n >= minutes - 1].reset_index(drop=True)          # skip candles with missing minutes
    c["t"] = c.k * ms; c["end"] = c.t + ms
    per_day = 1440 // minutes
    c["dq_lo"] = c.delta.rolling(per_day, min_periods=per_day // 2).quantile(0.05).shift(1)
    c["dq_hi"] = c.delta.rolling(per_day, min_periods=per_day // 2).quantile(0.95).shift(1)
    c["dq10"] = c.delta.rolling(per_day, min_periods=per_day // 2).quantile(0.10).shift(1)
    c["dq90"] = c.delta.rolling(per_day, min_periods=per_day // 2).quantile(0.90).shift(1)
    # OI change from the candle open to its close (5-minute OI stamps)
    oi = pd.Series(mk_oi_values, index=mk.oi_t)
    a = oi.reindex(c.t.values).to_numpy(); b = oi.reindex(c.end.values).to_numpy()
    c["oi_ch"] = b / a - 1
    c.loc[~np.isfinite(c.oi_ch), "oi_ch"] = np.nan
    c["oi_q10"] = c.oi_ch.rolling(7 * per_day, min_periods=per_day).quantile(0.10).shift(1)
    return c


def near_levels(c, levelsets):
    dv = np.full(len(c), np.inf); dh = np.full(len(c), np.inf)
    t = c.t.to_numpy(); lo = c.l.to_numpy(); hi = c.h.to_numpy()
    for fam, a, b, va in levelsets:
        i, j = np.searchsorted(t, a), np.searchsorted(t, b)
        dv[i:j] = np.minimum(dv[i:j], np.abs(lo[i:j] / va["val"] - 1))
        dh[i:j] = np.minimum(dh[i:j], np.abs(hi[i:j] / va["vah"] - 1))
    c["near_val"] = dv <= NEAR; c["near_vah"] = dh <= NEAR
    return c


def signals(c, side, parts, near):
    d = 1 if side == "long" else -1
    m = pd.Series(True, index=c.index)
    if "delta" in parts:
        m &= (c.delta <= c.dq_lo) if d > 0 else (c.delta >= c.dq_hi)
    if "delta10" in parts:
        m &= (c.delta <= c.dq10) if d > 0 else (c.delta >= c.dq90)
    if "close" in parts:
        m &= (c.c > c.o) if d > 0 else (c.c < c.o)
    if "oi" in parts:
        m &= c.oi_ch < 0
    if "oi10" in parts:
        m &= c.oi_ch <= c.oi_q10
    if near:
        m &= c.near_val if d > 0 else c.near_vah
    idx, last = [], -10**18
    for i in np.flatnonzero(m.to_numpy()):
        if c.t.iat[i] - last >= COOLDOWN_MIN * 60_000:
            idx.append(i); last = c.t.iat[i]
    return idx


def run(mk, c, minutes, out_rows, events):
    tests = {
        "1 дельта проти нас (5% найсильніших)": ["delta"],
        "2 свічка закрилась у наш бік": ["close"],
        "3 OI впав": ["oi"],
        "4 дельта + закриття в наш бік": ["delta", "close"],
        "5 дельта + OI впав": ["delta", "oi"],
        "6 СЕТАП: дельта + OI впав + закриття": ["delta", "close", "oi"],
        "7 СЕТАП, OI сильний змив (10%)": ["delta", "close", "oi10"],
        "8 СЕТАП, дельта м'якше (10%)": ["delta10", "close", "oi"],
    }
    mid = c.t.median()
    for near in (False, True):
        for name, parts in tests.items():
            rs = {s: [] for s in ("long", "short")}; ts = {s: [] for s in rs}; gr = {g: [] for g in GRID}
            for side in ("long", "short"):
                d = 1 if side == "long" else -1
                for i in signals(c, side, parts, near):
                    j = np.searchsorted(mk.s_t, c.end.iat[i])
                    if j >= len(mk.s_t) - 10:
                        continue
                    r, hold, mfe, mae = mk.bracket(j, c.c.iat[i], d, RULES["stop"], RULES["target"])
                    rs[side].append(r); ts[side].append(c.t.iat[i])
                    for s, tt in GRID:
                        gr[(s, tt)].append(mk.bracket(j, c.c.iat[i], d, s, tt)[0])
                    if name.startswith("6"):
                        events.append(dict(tf=minutes, near=near, side=side, t=int(c.t.iat[i]), o=c.o.iat[i], c=c.c.iat[i],
                                           delta=c.delta.iat[i], oi_ch=c.oi_ch.iat[i], r=r, mfe=mfe, mae=mae))
            allr = np.r_[rs["long"], rs["short"]]; allt = np.r_[ts["long"], ts["short"]]
            row = dict(tf=f"{minutes}m", where="біля VAL/VAH" if near else "будь-де", test=name, **stats(allr))
            row["long"] = stats(rs["long"]).get("avgR"); row["short"] = stats(rs["short"]).get("avgR")
            row["half1"] = stats(allr[allt < mid]).get("avgR") if len(allr) else None
            row["half2"] = stats(allr[allt >= mid]).get("avgR") if len(allr) else None
            for s, tt in GRID:
                row[f"R {s*100:.1f}/{tt*100:.1f}%"] = stats(gr[(s, tt)], stop=s).get("avgR")
            out_rows.append(row)
            print(row["tf"], row["where"], name, row.get("n"), row.get("avgR"), flush=True)


def main():
    global mk_oi_values
    data, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    sec5, min1, fp, oi = load(data)
    mk = Market(sec5, min1, fp, oi)
    mk_oi_values = oi.oi.to_numpy(float)
    ls = profiles(fp)
    rows, events = [], []
    for minutes in (5, 15):
        c = near_levels(candles(mk, minutes), ls)
        run(mk, c, minutes, rows, events)
    # random baseline, same brackets
    rb = []
    for k in range(1440, len(mk.m_t) - 300, 61):
        j = np.searchsorted(mk.s_t, mk.m_t[k] + 60_000)
        for d in (1, -1):
            rb.append(mk.bracket(j, mk.m_c[k], d, RULES["stop"], RULES["target"])[0])
    rows.append(dict(tf="-", where="-", test="0 ВИПАДКОВІ входи", **stats(rb)))
    tab = pd.DataFrame(rows)
    tab.to_csv(f"{out}/setup_summary.csv", index=False)
    pd.DataFrame(events).to_csv(f"{out}/setup_events.csv", index=False)
    with open(f"{out}/SETUP.md", "w") as f:
        f.write("# Delta against + OI falling + close our way\n\n" + md(tab) + "\n")
    print(tab.to_string(), flush=True)


if __name__ == "__main__":
    main()
