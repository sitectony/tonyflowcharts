"""Draw setup examples (BTC, 15-minute candles): a blind chart up to the entry and the same chart with what happened.

Usage: python examples.py data_dir out_dir
"""
import json, os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(__file__))
import analyze2
from analyze import Market, load, profiles
from analyze3 import path, manage, VARIANTS, S
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

BG, FG, GREEN, PURPLE, GOLD, TEAL = "#141414", "#d7dbe0", "#66e466", "#a07bc1", "#d9a441", "#4fc3c7"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "axes.edgecolor": "#3a3a3a", "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": "#9aa0a6", "ytick.color": "#9aa0a6", "font.size": 11})
BEFORE, AFTER = 64, 32   # candles: 16 h before the signal, 8 h after


def draw(c, i, oi, lv, d, blind, fname, title):
    a, b = max(0, i - BEFORE), min(len(c), i + 1 + AFTER)
    last = i + 1 if blind else b
    x = np.arange(a, last) - i
    part = c.iloc[a:last]
    fig, (ax, axd, axo) = plt.subplots(3, 1, figsize=(12, 7.2), sharex=True,
                                       gridspec_kw=dict(height_ratios=[3.2, 1, 1], hspace=0.06))
    up = part.c.to_numpy() >= part.o.to_numpy()
    col = np.where(up, GREEN, PURPLE)
    ax.vlines(x, part.l, part.h, color=col, lw=1)
    ax.vlines(x, np.minimum(part.o, part.c), np.maximum(part.o, part.c), color=col, lw=5)
    ax.vlines([0], c.l.iat[i], c.h.iat[i], color=GOLD, lw=9, alpha=0.25)
    levels = [] if lv is None else [(lv[nm], st, nm) for nm, st in (("vah", "--"), ("poc", "-."), ("val", "--"))]
    entry = c.c.iat[i]
    ax.plot([0.5], [entry], marker=">" if d > 0 else "<", color=GOLD, ms=11)
    if not blind:
        for k, colr, lab in ((-1, PURPLE, "стоп 0,3%"), (2, GREEN, "1:2"), (5, GREEN, "1:5"), (10, GREEN, "1:10")):
            ax.axhline(entry * (1 + d * k * S), color=colr, lw=0.8, ls=":", alpha=0.9)
            ax.text(AFTER + 1.5, entry * (1 + d * k * S), lab, color=colr, fontsize=9, va="bottom", ha="right", clip_on=True)
        ax.axvline(0.5, color="#555", lw=0.8)
    # the blind chart must not hint at the future through its price scale
    full = part if blind else c.iloc[a:b]
    lo, hi = full.l.min(), full.h.max()
    if not blind:
        lo, hi = min(lo, entry * (1 - S * 1.3) if d > 0 else lo), max(hi, entry * (1 + S * 1.3) if d < 0 else hi)
    pad = (hi - lo) * 0.06
    ax.set_ylim(lo - pad, hi + pad)
    for y, st, nm in levels:
        if lo - pad < y < hi + pad:
            ax.axhline(y, color=TEAL, lw=0.9, ls=st, alpha=0.8)
            ax.text(-BEFORE - 0.5, y, f" {nm.upper()} вчора", color=TEAL, fontsize=9, va="bottom", clip_on=True)
    ax.set_xlim(-BEFORE - 1, AFTER + 2)
    ax.set_title(title, loc="left", fontsize=13)
    dl = part.delta.to_numpy()
    axd.bar(x, dl, color=np.where(dl >= 0, GREEN, PURPLE), width=0.8)
    axd.bar([0], [c.delta.iat[i]], color=GOLD, width=0.8)
    axd.axhline(0, color="#444", lw=0.7)
    axd.set_ylabel("дельта", fontsize=10)
    t0, t1 = part.t.iat[0], part.end.iat[-1]
    o = oi[(oi.t >= t0) & (oi.t <= t1)]
    axo.plot((o.t - c.t.iat[i]) / 900_000, o.oi, color=TEAL, lw=1.3)
    axo.axvspan(-0.5, 0.5, color=GOLD, alpha=0.15)
    axo.set_ylabel("OI", fontsize=10)
    axo.set_xlabel("свічки по 15 хв від сигналу")
    for a_ in (ax, axd, axo):
        a_.yaxis.tick_right()
    fig.savefig(fname, dpi=100, bbox_inches="tight")
    plt.close(fig)


def main():
    data, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    sec5, min1, fp, oi = load(data)
    mk = Market(sec5, min1, fp, oi)
    analyze2.mk_oi_values = oi.oi.to_numpy(float)
    ls = [x for x in profiles(fp) if x[0] == "day"]
    c = analyze2.candles(mk, 15)
    picks = []
    for side in ("long", "short"):
        for i in analyze2.signals(c, side, ["delta", "close", "oi"], False):
            picks.append((side, i))
    rng = np.random.default_rng(2026)
    longs = [p for p in picks if p[0] == "long"]; shorts = [p for p in picks if p[0] == "short"]
    sel = [longs[k] for k in rng.choice(len(longs), 10, replace=False)] + [shorts[k] for k in rng.choice(len(shorts), 10, replace=False)]
    sel = [sel[k] for k in rng.permutation(len(sel))]
    key = []
    for n, (side, i) in enumerate(sel, 1):
        d = 1 if side == "long" else -1
        lv = next((v for f, a, b, v in ls if a <= c.t.iat[i] < b), None)
        j = np.searchsorted(mk.s_t, c.end.iat[i])
        up, dn, cl = path(mk, j, c.c.iat[i], d)
        res = {v: round(manage(up, dn, cl, **kw), 2) for v, kw in VARIANTS.items()}
        fs = np.flatnonzero(dn <= -1)
        mfe = float(up[: fs[0] + 1].max()) if len(fs) else float(up.max())
        word = "ЛОНГ" if d > 0 else "ШОРТ"
        draw(c, i, oi, lv, d, True, f"{out}/blind{n:02d}.png", f"#{n}   сигнал у {word}: брав би?")
        when = pd.Timestamp(c.t.iat[i], unit="ms").strftime("%d.%m.%Y %H:%M UTC")
        draw(c, i, oi, lv, d, False, f"{out}/full{n:02d}.png",
             f"#{n}   {word}, {when}   ·   1:2 → {res['тейк 1:2']:+.0f}R   ·   макс. хід до стопу {mfe:.1f}R")
        key.append(dict(n=n, side=side, time=when, entry=float(c.c.iat[i]), delta=float(c.delta.iat[i]),
                        oi_change_pct=round(float(c.oi_ch.iat[i]) * 100, 3), mfe_R=round(mfe, 2), **res))
        print(n, side, when, res["тейк 1:2"], flush=True)
    json.dump(key, open(f"{out}/key.json", "w"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
