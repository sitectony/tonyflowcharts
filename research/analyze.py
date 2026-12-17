"""Event study: what happens after BTC touches the value area edges (VAL / VAH) of the previous profile,
and do an open-interest flush and absorption at the level improve the odds?

Usage: python analyze.py data_dir out_dir

Rules are fixed in advance (see RULES); nothing is tuned on the results.
"""
import glob, json, os, sys
import numpy as np, pandas as pd

BIN = 10.0
RULES = dict(
    value_area=0.70,          # value area = 70% of the profile volume, grown from the POC
    arm=0.003,                # a level is "armed" once a 1m close is 0.3% away on the approach side
    max_events_per_level=3,
    hold_tolerance=0.001,     # "held": no 1m close more than 0.1% beyond the level in the 3 minutes after the touch
    absorb_zone_in=0.0005,    # absorption zone: from 0.05% before the level ...
    absorb_zone_out=0.0015,   # ... to 0.15% beyond it
    absorb_ratio=3.0,         # absorption: aggressive volume against us in the zone over the 3 minutes
                              #   >= 3x the median 3-minute aggressive volume of that side over the past 24 h
    oi_window_min=15,         # OI change over the 15 minutes up to the entry
    oi_flush_q=0.10,          # flush: that change is in the lowest 10% of 15-minute changes of the past 7 days
    stop=0.003, target=0.006, # main bracket: stop 0.3%, target 0.6% (1:2), from the entry price
    max_hold_h=4,
    fees=0.001,               # 0.1% round trip (taker both ways, assumption)
    random_every_min=61,
)
GRID = [(0.002, 0.002), (0.002, 0.004), (0.003, 0.003), (0.003, 0.006), (0.005, 0.005), (0.005, 0.010)]


def load(data):
    def cat(name):
        fs = sorted(glob.glob(f"{data}/**/{name}-*.pkl.gz", recursive=True))
        df = pd.concat([pd.read_pickle(f) for f in fs], ignore_index=True)
        keys = ["t", "bin"] if name == "fp" else ["t"]
        return df.drop_duplicates(keys).sort_values(keys).reset_index(drop=True)
    return cat("sec5"), cat("min1"), cat("fp"), cat("oi")


def value_area(fp_part):
    v = fp_part.groupby("bin")[["buy", "sell"]].sum().sum(axis=1)
    if v.empty:
        return None
    full = np.arange(v.index.min(), v.index.max() + BIN / 2, BIN)
    v = v.reindex(full, fill_value=0.0)
    bins, vol = v.index.to_numpy(), v.to_numpy(float)
    i = int(vol.argmax()); lo = hi = i; acc = vol[i]; tot = vol.sum()
    while acc < RULES["value_area"] * tot:
        up = vol[hi + 1] if hi + 1 < len(vol) else -1
        dn = vol[lo - 1] if lo > 0 else -1
        if up >= dn:
            hi += 1; acc += up
        else:
            lo -= 1; acc += dn
    return dict(poc=bins[i] + BIN / 2, val=bins[lo], vah=bins[hi] + BIN)


def profiles(fp):
    """Level sets: (family, valid_from_ms, valid_to_ms, levels)."""
    out = []
    day = fp["t"] // 86_400_000
    for d, part in fp.groupby(day):
        va = value_area(part)
        if va:
            out.append(("day", (d + 1) * 86_400_000, (d + 2) * 86_400_000, va))
    # US cash session 9:30-16:00 New York, Mon-Fri
    first = pd.Timestamp(fp["t"].iloc[0], unit="ms", tz="UTC").tz_convert("America/New_York").normalize()
    last = pd.Timestamp(fp["t"].iloc[-1], unit="ms", tz="UTC").tz_convert("America/New_York").normalize()
    sessions = []
    for d in pd.date_range(first.tz_localize(None), last.tz_localize(None), freq="D"):
        if d.weekday() >= 5:
            continue
        a = pd.Timestamp(d.strftime("%Y-%m-%d") + " 09:30", tz="America/New_York").tz_convert("UTC").value // 10**6
        b = pd.Timestamp(d.strftime("%Y-%m-%d") + " 16:00", tz="America/New_York").tz_convert("UTC").value // 10**6
        sessions.append((a, b))
    t = fp["t"].to_numpy()
    for k in range(len(sessions) - 1):
        a, b = sessions[k]
        i, j = np.searchsorted(t, a), np.searchsorted(t, b)
        if j - i < 1000:
            continue
        va = value_area(fp.iloc[i:j])
        if va:
            out.append(("us", b, sessions[k + 1][1], va))  # valid from this close to the next close
    return out


class Market:
    def __init__(self, sec5, min1, fp, oi):
        self.s_t = sec5["t"].to_numpy(); self.s_h = sec5["h"].to_numpy(float)
        self.s_l = sec5["l"].to_numpy(float); self.s_c = sec5["c"].to_numpy(float)
        self.m_t = min1["t"].to_numpy(); self.m_o = min1["o"].to_numpy(float)
        self.m_h = min1["h"].to_numpy(float); self.m_l = min1["l"].to_numpy(float); self.m_c = min1["c"].to_numpy(float)
        self.m_buy = min1["buy"].to_numpy(float); self.m_sell = min1["sell"].to_numpy(float)
        self.fp = fp
        self.fp_t = fp["t"].to_numpy()
        # median 3-minute aggressive volume per side over the previous 24 h (causal)
        b3 = pd.Series(self.m_buy).rolling(3).sum(); s3 = pd.Series(self.m_sell).rolling(3).sum()
        self.med_buy3 = b3.rolling(1440, min_periods=600).median().shift(1).to_numpy()
        self.med_sell3 = s3.rolling(1440, min_periods=600).median().shift(1).to_numpy()
        # OI: 15-minute change and its rolling 7-day 10% quantile (causal)
        self.oi_t = oi["t"].to_numpy(); oiv = oi["oi"].to_numpy(float)
        steps = RULES["oi_window_min"] // 5
        ch = np.full(len(oiv), np.nan)
        ch[steps:] = oiv[steps:] / oiv[:-steps] - 1
        # only where the stamps really are 15 minutes apart
        gap = np.full(len(oiv), -1); gap[steps:] = self.oi_t[steps:] - self.oi_t[:-steps]
        ch[gap != RULES["oi_window_min"] * 60_000] = np.nan
        self.oi_ch = ch
        self.oi_q = pd.Series(ch).rolling(7 * 288, min_periods=288).quantile(RULES["oi_flush_q"]).shift(1).to_numpy()

    def oi_at(self, t_ms):
        k = np.searchsorted(self.oi_t, t_ms, side="right") - 1
        if k < 0 or t_ms - self.oi_t[k] > 10 * 60_000:
            return np.nan, np.nan
        return self.oi_ch[k], self.oi_q[k]

    def bracket(self, j0, entry, d, stop, target, first_bar_stop_only=False):
        """Walk 5-second bars from index j0. Returns (R, minutes held, mfe%, mae% over 60 min)."""
        j1 = np.searchsorted(self.s_t, self.s_t[j0] + RULES["max_hold_h"] * 3_600_000)
        h, l = self.s_h[j0:j1], self.s_l[j0:j1]
        sp = entry * (1 - d * stop); tp = entry * (1 + d * target)
        hs = (l <= sp) if d > 0 else (h >= sp)
        ht = (h >= tp) if d > 0 else (l <= tp)
        if first_bar_stop_only and len(ht):
            ht = ht.copy(); ht[0] = False
        fs = int(hs.argmax()) if hs.any() else 10**9
        ft = int(ht.argmax()) if ht.any() else 10**9
        if fs <= ft and fs < 10**9:
            r, k = -1.0, fs
        elif ft < 10**9:
            r, k = target / stop, ft
        else:
            k = len(h) - 1
            r = d * (self.s_c[j0 + k] - entry) / entry / stop if k >= 0 else 0.0
        j60 = np.searchsorted(self.s_t, self.s_t[j0] + 3_600_000)
        hh, ll = self.s_h[j0:j60], self.s_l[j0:j60]
        if d > 0:
            mfe, mae = hh.max() / entry - 1, 1 - ll.min() / entry
        else:
            mfe, mae = 1 - ll.min() / entry, hh.max() / entry - 1
        return r, (self.s_t[j0 + max(k, 0)] - self.s_t[j0]) / 60_000, mfe * 100, mae * 100

    def zone_volume(self, i0, L, d):
        """Aggressive volume against the trade inside the absorption zone during minutes i0..i0+2."""
        a, b = np.searchsorted(self.fp_t, self.m_t[i0]), np.searchsorted(self.fp_t, self.m_t[i0 + 2], side="right")
        part = self.fp.iloc[a:b]
        lo_in, lo_out = RULES["absorb_zone_in"], RULES["absorb_zone_out"]
        if d > 0:   # long at VAL: sellers hitting into the level
            m = (part["bin"] + BIN > L * (1 - lo_out)) & (part["bin"] < L * (1 + lo_in))
            return float(part.loc[m, "sell"].sum())
        m = (part["bin"] + BIN > L * (1 - lo_in)) & (part["bin"] < L * (1 + lo_out))
        return float(part.loc[m, "buy"].sum())


def find_touches(mk, levelsets):
    ev = []
    for fam, a, b, va in levelsets:
        i, j = np.searchsorted(mk.m_t, a), np.searchsorted(mk.m_t, b)
        for name, d in (("VAL", 1), ("VAH", -1)):
            L = va[name.lower()]
            armed, n = False, 0
            for k in range(i, min(j, len(mk.m_t) - 3)):
                if armed and ((d > 0 and mk.m_l[k] <= L) or (d < 0 and mk.m_h[k] >= L)):
                    ev.append(dict(family=fam, level=name, d=d, L=L, i0=k, t=int(mk.m_t[k])))
                    armed, n = False, n + 1
                    if n >= RULES["max_events_per_level"]:
                        break
                elif not armed and d * (mk.m_c[k] - L) >= L * RULES["arm"]:
                    armed = True
    return ev


def evaluate(mk, ev):
    S, T = RULES["stop"], RULES["target"]
    rows = []
    for e in ev:
        i0, L, d = e["i0"], e["L"], e["d"]
        # A: limit order resting at the level; filled in the first 5-second bar that reaches it
        ja, jb = np.searchsorted(mk.s_t, mk.m_t[i0]), np.searchsorted(mk.s_t, mk.m_t[i0] + 60_000)
        seg = mk.s_l[ja:jb] <= L if d > 0 else mk.s_h[ja:jb] >= L
        if not seg.any():
            continue
        jA = ja + int(seg.argmax())
        rA, hA, mfeA, maeA = mk.bracket(jA, L, d, S, T, first_bar_stop_only=True)
        oiA, oiqA = mk.oi_at(mk.m_t[i0])
        # B: wait for the touch minute and the next two to close, enter at the close of the third
        ent = mk.m_c[i0 + 2]; tB = mk.m_t[i0 + 2] + 60_000
        jB = np.searchsorted(mk.s_t, tB)
        if jB >= len(mk.s_t) - 10:
            continue
        rB, hB, mfeB, maeB = mk.bracket(jB, ent, d, S, T)
        worst = min(mk.m_c[i0:i0 + 3]) if d > 0 else max(mk.m_c[i0:i0 + 3])
        held = d * (worst - L) >= -L * RULES["hold_tolerance"]
        zv = mk.zone_volume(i0, L, d)
        med = mk.med_sell3[i0 + 2] if d > 0 else mk.med_buy3[i0 + 2]
        ratio = zv / med if med and med > 0 else np.nan
        oiB, oiqB = mk.oi_at(tB)
        grid = {f"gB_{s}_{t}": mk.bracket(jB, ent, d, s, t)[0] for s, t in GRID}
        grid.update({f"gA_{s}_{t}": mk.bracket(jA, L, d, s, t, first_bar_stop_only=True)[0] for s, t in GRID})
        rows.append(dict(e, entryA=L, rA=rA, holdA=hA, mfeA=mfeA, maeA=maeA, oiA=oiA, flushA=bool(oiA <= oiqA),
                         entryB=ent, tB=int(tB), rB=rB, holdB=hB, mfeB=mfeB, maeB=maeB, held=bool(held),
                         zone_vol=zv, absorb_ratio=ratio, absorb=bool(held and ratio >= RULES["absorb_ratio"]),
                         oiB=oiB, flushB=bool(oiB <= oiqB), **grid))
    return pd.DataFrame(rows)


def random_baseline(mk):
    rows = []
    step = RULES["random_every_min"]
    for k in range(1440, len(mk.m_t) - 300, step):
        t = mk.m_t[k] + 60_000
        j = np.searchsorted(mk.s_t, t)
        if j >= len(mk.s_t) - 10:
            break
        for d in (1, -1):
            r, *_ = mk.bracket(j, mk.m_c[k], d, RULES["stop"], RULES["target"])
            g = {f"g_{s}_{tt}": mk.bracket(j, mk.m_c[k], d, s, tt)[0] for s, tt in GRID}
            rows.append(dict(t=int(mk.m_t[k]), d=d, r=r, **g))
    return pd.DataFrame(rows)


def stats(r, stop=None, rng=np.random.default_rng(7)):
    r = np.asarray(r, float); r = r[~np.isnan(r)]
    stop = stop or RULES["stop"]
    if len(r) == 0:
        return dict(n=0)
    net = r - RULES["fees"] / stop
    bs = [rng.choice(net, len(net)).mean() for _ in range(2000)] if len(net) > 1 else [net.mean()]
    return dict(n=len(r), win=round(100 * (r > 0).mean(), 1), avgR=round(r.mean(), 3),
                netR=round(net.mean(), 3), lo95=round(np.percentile(bs, 2.5), 3), hi95=round(np.percentile(bs, 97.5), 3))


def md(df):
    try:
        return df.to_markdown(index=False)
    except ImportError:
        return df.to_string(index=False)


def main():
    data, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    sec5, min1, fp, oi = load(data)
    print("bars", len(min1), "from", pd.Timestamp(min1.t.iloc[0], unit="ms"), "to", pd.Timestamp(min1.t.iloc[-1], unit="ms"), flush=True)
    mk = Market(sec5, min1, fp, oi)
    ls = profiles(fp)
    ev = find_touches(mk, ls)
    print("touches", len(ev), flush=True)
    df = evaluate(mk, ev)
    rb = random_baseline(mk)
    df.to_csv(f"{out}/events.csv", index=False)
    rb.to_csv(f"{out}/random.csv", index=False)
    pd.DataFrame([dict(family=f, start=a, end=b, **v) for f, a, b, v in ls]).to_csv(f"{out}/levels.csv", index=False)
    mid = df["t"].median() if len(df) else 0
    groups = {
        "A  limit at level, every touch": ("rA", pd.Series(True, index=df.index)),
        "A+ limit at level, OI flush before touch": ("rA", df["flushA"]),
        "B0 enter after 3 min, every touch": ("rB", pd.Series(True, index=df.index)),
        "B1 level held 3 min": ("rB", df["held"]),
        "B2 held + absorption": ("rB", df["absorb"]),
        "B3 held + OI flush": ("rB", df["held"] & df["flushB"]),
        "B4 held + absorption + OI flush": ("rB", df["absorb"] & df["flushB"]),
    }
    table = []
    for fam in ("day", "us", "all"):
        for side in ("VAL", "VAH", "both"):
            sub = df if fam == "all" else df[df.family == fam]
            sub = sub if side == "both" else sub[sub.level == side]
            for g, (col, mask) in groups.items():
                s = sub[mask.reindex(sub.index, fill_value=False)]
                row = dict(family=fam, side=side, group=g, **stats(s[col]))
                row["half1"] = stats(s[s.t < mid][col]).get("netR"); row["half2"] = stats(s[s.t >= mid][col]).get("netR")
                table.append(row)
    for d, name in ((1, "RANDOM long"), (-1, "RANDOM short"), (0, "RANDOM both")):
        s = rb if d == 0 else rb[rb.d == d]
        table.append(dict(family="random", side=name, group="every ~hour, same bracket", **stats(s["r"])))
    tab = pd.DataFrame(table)
    tab.to_csv(f"{out}/summary.csv", index=False)
    # robustness: other brackets, all families, both sides
    grid = []
    for s, t in GRID:
        for g, (col, mask) in groups.items():
            c = ("gA_" if col == "rA" else "gB_") + f"{s}_{t}"
            grid.append(dict(stop=s, target=t, group=g, **stats(df[mask][c], stop=s)))
        grid.append(dict(stop=s, target=t, group="RANDOM", **stats(rb[f"g_{s}_{t}"], stop=s)))
    pd.DataFrame(grid).to_csv(f"{out}/grid.csv", index=False)
    # buckets: does more OI flush / more absorption mean better outcome? (B entries, held only)
    h = df[df.held].copy()
    bk = []
    for col, label in (("oiB", "OI change 15m"), ("absorb_ratio", "absorption ratio")):
        x = h.dropna(subset=[col])
        if len(x) >= 25:
            x["q"] = pd.qcut(x[col], 5, labels=False, duplicates="drop")
            for q, part in x.groupby("q"):
                bk.append(dict(factor=label, bucket=int(q) + 1, lo=part[col].min(), hi=part[col].max(), **stats(part["rB"])))
    pd.DataFrame(bk).to_csv(f"{out}/buckets.csv", index=False)
    info = dict(rules=RULES, grid=GRID, period=[str(pd.Timestamp(min1.t.iloc[0], unit="ms")), str(pd.Timestamp(min1.t.iloc[-1], unit="ms"))],
                minutes=len(min1), touches=len(ev), evaluated=len(df), oi_points=len(oi),
                oi_flush_share=float(np.nanmean(mk.oi_ch <= mk.oi_q)))
    json.dump(info, open(f"{out}/info.json", "w"), indent=1, default=str)
    charts(mk, df, tab, out)
    with open(f"{out}/REPORT.md", "w") as f:
        f.write("# VAL/VAH event study, BTCUSDT\n\n```\n" + json.dumps(info, indent=1, default=str) + "\n```\n\n")
        f.write("## Summary (R per trade, net of fees; lo95/hi95 = bootstrap 95% range of netR)\n\n" + md(tab) + "\n\n")
        f.write("## Other brackets\n\n" + md(pd.read_csv(f"{out}/grid.csv")) + "\n\n")
        f.write("## Buckets\n\n" + md(pd.read_csv(f"{out}/buckets.csv")) + "\n")
    print(tab[tab.family.isin(["all", "random"])].to_string(), flush=True)


def charts(mk, df, tab, out):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    bg, fg, green, purple, gold = "#141414", "#d7dbe0", "#66e466", "#a07bc1", "#d9a441"
    plt.rcParams.update({"figure.facecolor": bg, "axes.facecolor": bg, "axes.edgecolor": "#444", "text.color": fg,
                         "axes.labelcolor": fg, "xtick.color": fg, "ytick.color": fg, "font.size": 11})
    t = tab[(tab.family == "all") & (tab.side == "both")]
    rnd = tab[(tab.family == "random") & (tab.side == "RANDOM both")]
    t = pd.concat([t, rnd])
    fig, ax = plt.subplots(figsize=(11, 5.5))
    y = np.arange(len(t))[::-1]
    labels = [f"{g}  (n={n})" if fam != "random" else f"RANDOM entries  (n={n})" for g, n, fam in zip(t.group, t.n, t.family)]
    cols = [green if v > 0 else purple for v in t.netR.fillna(0)]
    ax.barh(y, t.netR.fillna(0), color=cols, alpha=0.85)
    ax.errorbar(t.netR.fillna(0), y, xerr=[t.netR.fillna(0) - t.lo95.fillna(0), t.hi95.fillna(0) - t.netR.fillna(0)],
                fmt="none", ecolor=fg, capsize=3, lw=1)
    ax.axvline(0, color=gold, lw=1)
    ax.set_yticks(y); ax.set_yticklabels(labels)
    ax.set_xlabel("average result per trade, R, after fees (stop 0.3%, target 0.6%)")
    ax.set_title("BTCUSDT: trades at the edges of the previous value area")
    fig.tight_layout(); fig.savefig(f"{out}/summary.png", dpi=130); plt.close(fig)
    # examples
    ex = df[df.absorb].sample(min(6, int(df.absorb.sum())), random_state=1) if df.absorb.any() else df.head(0)
    for n, (_, e) in enumerate(ex.iterrows(), 1):
        i0 = int(e.i0); a, b = max(0, i0 - 60), min(len(mk.m_t), i0 + 120)
        fig, ax = plt.subplots(figsize=(11, 5))
        x = np.arange(a, b) - i0
        up = mk.m_c[a:b] >= mk.m_o[a:b]
        ax.vlines(x, mk.m_l[a:b], mk.m_h[a:b], color=np.where(up, green, purple), lw=1)
        ax.vlines(x, np.minimum(mk.m_o[a:b], mk.m_c[a:b]), np.maximum(mk.m_o[a:b], mk.m_c[a:b]),
                  color=np.where(up, green, purple), lw=4)
        ax.axhline(e.L, color=gold, lw=1, ls="--", label=f"{e.family} {e.level} {e.L:.0f}")
        d, ent = int(e.d), e.entryB
        ax.axhline(ent * (1 - d * RULES["stop"]), color=purple, lw=0.8, ls=":", label="stop")
        ax.axhline(ent * (1 + d * RULES["target"]), color=green, lw=0.8, ls=":", label="target")
        ax.plot([3], [ent], marker="o", color=gold, ms=8)
        ax.set_title(f"{pd.Timestamp(e.t, unit='ms'):%Y-%m-%d %H:%M} UTC  {'long' if d > 0 else 'short'} at {e.level}, "
                     f"absorption x{e.absorb_ratio:.1f}, OI 15m {e.oiB * 100:+.2f}%, result {e.rB:+.2f}R")
        ax.set_xlabel("minutes from the touch"); ax.legend(loc="upper left", facecolor=bg)
        fig.tight_layout(); fig.savefig(f"{out}/example{n}.png", dpi=110); plt.close(fig)


if __name__ == "__main__":
    main()
