"""Download one month of BTCUSDT futures data from data.binance.vision and squeeze it into small tables.

Usage: python prep.py 2026-06 out_dir

Per day it keeps (raw trades are thrown away after use):
  sec5  - 5-second bars (o, h, l, c, v, buy volume)   -> exact order of moves after an entry
  min1  - 1-minute bars (o, h, l, c, v, buy, sell)    -> finding touches of levels
  fp    - footprint per minute and $10 price row (buy, sell aggressive volume) -> profiles, absorption
  oi    - open interest every 5 minutes (metrics files)
"""
import calendar, io, os, sys, time, zipfile
import numpy as np, pandas as pd, requests

SYMBOL = os.environ.get("SYMBOL", "BTCUSDT")
BIN = {"BTCUSDT": 10.0, "ETHUSDT": 1.0, "SOLUSDT": 0.05}.get(SYMBOL, 10.0)
BASE = "https://data.binance.vision/data/futures/um/daily"
COLS = ["agg_trade_id", "price", "quantity", "first_trade_id", "last_trade_id", "transact_time", "is_buyer_maker"]


def get(url):
    for attempt in range(8):
        try:
            r = requests.get(url, timeout=120)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            return r.content
        except requests.RequestException as e:
            print("  retry", attempt + 1, url, e, flush=True)
            time.sleep(5 * (attempt + 1))
    raise SystemExit("download failed: " + url)


def read_zip_csv(blob, names=None):
    z = zipfile.ZipFile(io.BytesIO(blob))
    raw = z.read(z.namelist()[0])
    header = not raw[:1].isdigit()
    kw = dict(header=0 if header else None)
    if names:
        kw["names"] = names
    try:
        import pyarrow  # noqa: F401
        kw["engine"] = "pyarrow"
    except ImportError:
        pass
    return pd.read_csv(io.BytesIO(raw), **kw)


def trades_tables(df):
    t = df["transact_time"].to_numpy(np.int64)
    if t.max() > 10**14:  # microseconds in some archives
        t = t // 1000
    p = df["price"].to_numpy(float)
    q = df["quantity"].to_numpy(float)
    bm = df["is_buyer_maker"].astype(str).str.lower().to_numpy() == "true"
    buy = np.where(bm, 0.0, q)  # buyer is the taker -> aggressive buy
    d = pd.DataFrame({"t": t, "p": p, "q": q, "buy": buy})
    d["sell"] = d["q"] - d["buy"]

    d["s5"] = d["t"] // 5000 * 5000
    g = d.groupby("s5", sort=True)
    sec5 = pd.DataFrame({"o": g["p"].first(), "h": g["p"].max(), "l": g["p"].min(), "c": g["p"].last(),
                         "v": g["q"].sum(), "buy": g["buy"].sum()}).reset_index().rename(columns={"s5": "t"})

    d["m"] = d["t"] // 60000 * 60000
    g = d.groupby("m", sort=True)
    min1 = pd.DataFrame({"o": g["p"].first(), "h": g["p"].max(), "l": g["p"].min(), "c": g["p"].last(),
                         "v": g["q"].sum(), "buy": g["buy"].sum(), "sell": g["sell"].sum()}).reset_index().rename(columns={"m": "t"})

    d["bin"] = np.floor(d["p"] / BIN) * BIN
    fp = d.groupby(["m", "bin"], sort=True)[["buy", "sell"]].sum().reset_index().rename(columns={"m": "t"})
    for x in (sec5, min1, fp):
        for c in x.columns:
            if x[c].dtype == np.float64 and c not in ("t",):
                x[c] = x[c].astype(np.float32) if c in ("v", "buy", "sell") else x[c]
    return sec5, min1, fp


def oi_table(df):
    ct = df["create_time"]
    if pd.api.types.is_numeric_dtype(ct):
        t = ct.astype("int64").to_numpy()
        t = np.where(t > 10**14, t // 1000, np.where(t < 10**11, t * 1000, t))
    else:
        t = pd.to_datetime(ct.astype(str), utc=True).dt.as_unit("ms").astype("int64").to_numpy()
    out = pd.DataFrame({"t": t.astype(np.int64), "oi": df["sum_open_interest"].astype(float).to_numpy()})
    return out


def main():
    month, out = sys.argv[1], sys.argv[2]
    last_day = sys.argv[3] if len(sys.argv) > 3 else None
    y, m = map(int, month.split("-"))
    os.makedirs(out, exist_ok=True)
    days = [f"{y:04d}-{m:02d}-{d:02d}" for d in range(1, calendar.monthrange(y, m)[1] + 1)]
    if last_day:
        days = [d for d in days if d <= last_day]
    parts = {"sec5": [], "min1": [], "fp": [], "oi": []}
    for day in days:
        t0 = time.time()
        blob = get(f"{BASE}/aggTrades/{SYMBOL}/{SYMBOL}-aggTrades-{day}.zip")
        if blob is None:
            print(day, "no trades file, skipped", flush=True)
            continue
        df = read_zip_csv(blob, COLS)
        del blob
        sec5, min1, fp = trades_tables(df)
        n = len(df)
        del df
        parts["sec5"].append(sec5); parts["min1"].append(min1); parts["fp"].append(fp)
        mb = get(f"{BASE}/metrics/{SYMBOL}/{SYMBOL}-metrics-{day}.zip")
        if mb is not None:
            o = oi_table(read_zip_csv(mb))
            if day.endswith("-01"):
                print("  oi sample", o.head(2).to_dict("records"), len(o), flush=True)
            parts["oi"].append(o)
        print(day, f"{n:,} trades", f"{time.time() - t0:.0f}s", flush=True)
    for k, v in parts.items():
        if v:
            pd.concat(v, ignore_index=True).to_pickle(f"{out}/{k}-{month}.pkl.gz")


if __name__ == "__main__":
    main()
