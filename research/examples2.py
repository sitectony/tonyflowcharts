"""Blind test 2 (the trader's own timeframe): setup on a 5-minute candle, shown on 1-minute candles.

Setup (long; short is the mirror): 5-minute delta among the 5% most negative of the past day, open interest fell
during the candle, candle closed green. Entry at its close. Stop just beyond the signal candle's low (+0.05%),
between 0.1% and 1% from the entry. Results in R of that stop.

Usage: python examples2.py data_dir out_dir [count]
"""
import json, os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(__file__))
import analyze2
from analyze import Market, load, profiles
from analyze3 import manage
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

BG, FG, GREEN, PURPLE, GOLD, TEAL = "#141414", "#d7dbe0", "#66e466", "#a07bc1", "#d9a441", "#4fc3c7"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "axes.edgecolor": "#3a3a3a", "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": "#9aa0a6", "ytick.color": "#9aa0a6", "font.size": 11})
BEFORE, AFTER = 180, 120          # 1-minute candles before the entry / after it
HOLD_MS = 24 * 3_600_000
VARIANTS = {"1:2": dict(T=2), "1:5": dict(T=5), "1:10": dict(T=10), "b/e at 2R, 1:10": dict(trig=2, s2=0, T=10)}


def rpath(mk, j, entry, d, stop):
    j1 = np.searchsorted(mk.s_t, mk.s_t[j] + HOLD_MS)
    h, l, c = mk.s_h[j:j1], mk.s_l[j:j1], mk.s_c[j:j1]
    if d > 0:
        return (h / entry - 1) / stop, (l / entry - 1) / stop, (c / entry - 1) / stop
    return (1 - l / entry) / stop, (1 - h / entry) / stop, (1 - c / entry) / stop


def draw(mk, k_end, oi, lv, d, entry, stop, blind, fname, title):
    """k_end: index of the first 1-minute bar after the signal candle (entry at its open)."""
    a = max(0, k_end - BEFORE)
    b = k_end if blind else min(len(mk.m_t), k_end + AFTER)
    x = np.arange(a, b) - k_end
    o, h, l, c = mk.m_o[a:b], mk.m_h[a:b], mk.m_l[a:b], mk.m_c[a:b]
    fig, (ax, axd, axo) = plt.subplots(3, 1, figsize=(12, 7.2), sharex=True,
                                       gridspec_kw=dict(height_ratios=[3.2, 1, 1], hspace=0.06))
    col = np.where(c >= o, GREEN, PURPLE)
    ax.vlines(x, l, h, color=col, lw=0.8)
    ax.vlines(x, np.minimum(o, c), np.maximum(o, c), color=col, lw=2.6)
    ax.axvspan(-5.5, -0.5, color=GOLD, alpha=0.13)                      # the 5-minute signal candle
    ax.plot([0], [entry], marker=">" if d > 0 else "<", color=GOLD, ms=10)
    lo, hi = l.min(), h.max()
    if not blind:
        for kk, colr, lab in ((-1, PURPLE, "stop"), (2, GREEN, "1:2"), (5, GREEN, "1:5"), (10, GREEN, "1:10")):
            y = entry * (1 + d * kk * stop)
            ax.axhline(y, color=colr, lw=0.8, ls=":", alpha=0.9)
            ax.text(AFTER - 1, y, lab, color=colr, fontsize=9, va="bottom", ha="right", clip_on=True)
        ax.axvline(-0.5, color="#555", lw=0.8)
        lo, hi = min(lo, entry * (1 - stop * 1.4)) if d > 0 else lo, max(hi, entry * (1 + stop * 1.4)) if d < 0 else hi
    pad = (hi - lo) * 0.06
    ax.set_ylim(lo - pad, hi + pad)
    if lv is not None:
        for nm, st in (("vah", "--"), ("poc", "-."), ("val", "--")):
            y = lv[nm]
            if lo - pad < y < hi + pad:
                ax.axhline(y, color=TEAL, lw=0.9, ls=st, alpha=0.8)
                ax.text(-BEFORE, y, f" {nm.upper()} вчора", color=TEAL, fontsize=9, va="bottom", clip_on=True)
    ax.set_xlim(-BEFORE - 1, AFTER + 1)
    ax.set_title(title, loc="left", fontsize=13)
    dl = mk.m_buy[a:b] - mk.m_sell[a:b]
    axd.bar(x, dl, color=np.where(dl >= 0, GREEN, PURPLE), width=0.8)
    axd.axvspan(-5.5, -0.5, color=GOLD, alpha=0.13)
    axd.axhline(0, color="#444", lw=0.7)
    axd.set_ylabel("дельта 1хв", fontsize=10)
    t0, t1 = mk.m_t[a], mk.m_t[b - 1] + 60_000
    oo = oi[(oi.t >= t0) & (oi.t <= t1)]
    axo.plot((oo.t - mk.m_t[k_end]) / 60_000, oo.oi, color=TEAL, lw=1.3, marker=".", ms=3)
    axo.axvspan(-5.5, -0.5, color=GOLD, alpha=0.13)
    axo.set_ylabel("OI", fontsize=10)
    axo.set_xlabel("хвилини від входу")
    for a_ in (ax, axd, axo):
        a_.yaxis.tick_right()
    fig.savefig(fname, dpi=100, bbox_inches="tight")
    plt.close(fig)


def main():
    data, out = sys.argv[1], sys.argv[2]
    count = int(sys.argv[3]) if len(sys.argv) > 3 else 40
    os.makedirs(out, exist_ok=True)
    sec5, min1, fp, oi = load(data)
    mk = Market(sec5, min1, fp, oi)
    analyze2.mk_oi_values = oi.oi.to_numpy(float)
    ls = [x for x in profiles(fp) if x[0] == "day"]
    c = analyze2.candles(mk, 5)
    longs = [("long", i) for i in analyze2.signals(c, "long", ["delta", "close", "oi"], False)]
    shorts = [("short", i) for i in analyze2.signals(c, "short", ["delta", "close", "oi"], False)]
    rng = np.random.default_rng(777)
    half = count // 2
    sel = [longs[k] for k in rng.choice(len(longs), half, replace=False)] + [shorts[k] for k in rng.choice(len(shorts), half, replace=False)]
    sel = [sel[k] for k in rng.permutation(len(sel))]
    key = []
    for n, (side, i) in enumerate(sel, 1):
        d = 1 if side == "long" else -1
        entry = float(c.c.iat[i])
        ext = c.l.iat[i] if d > 0 else c.h.iat[i]
        stop = float(np.clip(abs(entry - ext) / entry + 0.0005, 0.001, 0.01))
        k_end = int(np.searchsorted(mk.m_t, c.end.iat[i]))
        j = np.searchsorted(mk.s_t, c.end.iat[i])
        up, dn, cl = rpath(mk, j, entry, d, stop)
        res = {v: round(manage(up, dn, cl, **kw), 2) for v, kw in VARIANTS.items()}
        fs = np.flatnonzero(dn <= -1)
        mfe = float(up[: fs[0] + 1].max()) if len(fs) else float(up.max())
        lv = next((v for f, a, b, v in ls if a <= c.t.iat[i] < b), None)
        word = "ЛОНГ" if d > 0 else "ШОРТ"
        draw(mk, k_end, oi, lv, d, entry, stop, True, f"{out}/blind{n:02d}.png", f"#{n}   сигнал у {word} (5-хв свічка підсвічена): брав би?")
        when = pd.Timestamp(c.t.iat[i], unit="ms").strftime("%d.%m.%Y %H:%M UTC")
        draw(mk, k_end, oi, lv, d, entry, stop, False, f"{out}/full{n:02d}.png",
             f"#{n}   {word}, {when}   ·   стоп {stop * 100:.2f}%   ·   найбільший хід до стопу {mfe:.1f}R")
        key.append(dict(n=n, side=side, time=when, entry=entry, stop_pct=round(stop * 100, 3), mfe_R=round(mfe, 2), **res))
        print(n, side, when, f"stop {stop*100:.2f}%", res, round(mfe, 1), flush=True)
    json.dump(key, open(f"{out}/key.json", "w"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
