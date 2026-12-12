"""Open interest from Binance USDT-M futures (added in TonyFlowCharts).

History: /futures/data/openInterestHist (Binance keeps only the last ~30 days, at 5m and longer periods).
Live: /fapi/v1/openInterest, polled every few seconds for symbols the browser asked about in the last two minutes.
Samples polled live are kept in memory only (they are gone after a restart; the 5-minute history still covers them).

Also: tick sizes of Binance symbols marked "tick_from_exchange" are read from exchangeInfo at start.
"""
from __future__ import annotations

import asyncio
import ssl
import time
from decimal import Decimal

import httpx
import truststore

from .config import BINANCE_REST, SYMBOLS

HIST_DAYS = 29                      # Binance answers only for about the last 30 days
LIVE_POLL_S = 5                     # seconds between live open interest samples
LIVE_KEEP_S = 2 * 86400             # live samples kept in memory
ACTIVE_S = 120                      # a symbol is polled while the browser asked about it this recently
PERIODS = [(300, "5m"), (900, "15m"), (1800, "30m"), (3600, "1h"), (7200, "2h"), (14400, "4h"),
           (21600, "6h"), (43200, "12h"), (86400, "1d")]

_client: httpx.AsyncClient | None = None
_hist: dict[tuple[str, str, int], tuple[float, list[tuple[int, float]]]] = {}  # (symbol, period, chunk) -> (fetched, rows)
_live: dict[str, list[tuple[int, float]]] = {}       # symbol -> [(ms, oi)]
_active: dict[str, float] = {}                        # symbol -> last time the browser asked
_poller: asyncio.Task | None = None
_blocked: str | None = None


def _ssl() -> ssl.SSLContext:
    return truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)


def _http() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(base_url=BINANCE_REST, timeout=httpx.Timeout(15.0), verify=_ssl(),
                                    headers={"User-Agent": "orderflow-app"})
    return _client


def period_for(tf: int) -> tuple[int, str]:
    """The longest Binance period that is not longer than the candles (at least 5 minutes)."""
    best = PERIODS[0]
    for p in PERIODS:
        if p[0] <= tf:
            best = p
    return best


async def _hist_chunk(symbol: str, period_s: int, period: str, chunk: int) -> list[tuple[int, float]]:
    """One block of up to 500 history points (chunk = block number on a fixed grid, so blocks can be cached)."""
    global _blocked
    key = (symbol, period, chunk)
    span = 500 * period_s * 1000
    t0, t1 = chunk * span, (chunk + 1) * span - 1
    now = time.time() * 1000
    hit = _hist.get(key)
    if hit and (t1 < hit[0] - period_s * 1000 or time.time() * 1000 - hit[0] < 60_000):
        return hit[1]  # a finished block, or one fetched less than a minute ago
    start = max(t0, int(now) - HIST_DAYS * 86400_000)
    if start >= min(t1, int(now)):
        return []
    r = await _http().get("/futures/data/openInterestHist", params={
        "symbol": symbol, "period": period, "startTime": start, "endTime": min(t1, int(now)), "limit": 500})
    if r.status_code in (418, 451, 403):
        _blocked = f"Binance answered {r.status_code}"
        return []
    if r.status_code == 400:  # (a range Binance does not keep any more)
        return []
    r.raise_for_status()
    rows = [(int(x["timestamp"]), float(x["sumOpenInterest"])) for x in r.json()]
    _hist[key] = (now, rows)
    return rows


async def history(symbol: str, t_from: int, t_to: int, tf: int) -> list[tuple[int, float]]:
    period_s, period = period_for(tf)
    span = 500 * period_s * 1000
    now = int(time.time() * 1000)
    lo = max(t_from * 1000 - period_s * 1000, now - HIST_DAYS * 86400_000)
    hi = min(t_to * 1000 + period_s * 1000, now)
    if hi <= lo:
        return []
    out: list[tuple[int, float]] = []
    for chunk in range(lo // span, hi // span + 1):
        out += await _hist_chunk(symbol, period_s, period, chunk)
    return out


async def _poll_loop() -> None:
    while True:
        now = time.time()
        for sym in [s for s, t in _active.items() if now - t < ACTIVE_S]:
            try:
                r = await _http().get("/fapi/v1/openInterest", params={"symbol": sym})
                if r.status_code == 200:
                    x = r.json()
                    rows = _live.setdefault(sym, [])
                    rows.append((int(x["time"]), float(x["openInterest"])))
                    cut = int(now * 1000) - LIVE_KEEP_S * 1000
                    while rows and rows[0][0] < cut:
                        rows.pop(0)
            except (httpx.HTTPError, ValueError, KeyError):
                pass
        await asyncio.sleep(LIVE_POLL_S)


def _watch(symbol: str) -> None:
    global _poller
    _active[symbol] = time.time()
    if _poller is None or _poller.done():
        _poller = asyncio.get_running_loop().create_task(_poll_loop())


async def series(symbol: str, t_from: int, t_to: int, tf: int) -> dict:
    """Open interest points (UTC seconds, contracts / coins) for a time range, history + live samples merged."""
    if SYMBOLS.get(symbol, {}).get("source") != "binance":
        return {"t": [], "oi": [], "note": "Open interest exists only for Binance symbols"}
    now = time.time()
    if t_to > now - 600:
        _watch(symbol)
    note = None
    try:
        pts = await history(symbol, t_from, t_to, tf)
    except httpx.HTTPError as e:
        pts, note = [], f"Open interest history not available ({type(e).__name__})"
    if t_from < now - HIST_DAYS * 86400:
        note = note or "Binance keeps open interest history only for the last 30 days"
    if _blocked and not pts:
        note = f"Binance refuses open interest data from this location ({_blocked})"
    lo, hi = (t_from - 3600) * 1000, (t_to + 3600) * 1000
    merged = {ms: v for ms, v in pts if lo <= ms <= hi}
    last_hist = max(merged) if merged else 0
    for ms, v in _live.get(symbol, []):
        if lo <= ms <= hi and ms > last_hist:
            merged[ms] = v
    keys = sorted(merged)
    return {"t": [k / 1000 for k in keys], "oi": [merged[k] for k in keys], "period": period_for(tf)[1], "note": note}


def refresh_ticks(timeout: float = 6.0) -> None:
    """Read tick sizes from Binance for the symbols marked "tick_from_exchange" (the values in config.py are only
    used when Binance cannot be reached)."""
    want = [s for s, i in SYMBOLS.items() if i.get("tick_from_exchange")]
    if not want:
        return
    try:
        with httpx.Client(base_url=BINANCE_REST, timeout=timeout, verify=_ssl()) as c:
            r = c.get("/fapi/v1/exchangeInfo")
            r.raise_for_status()
            info = r.json()
    except (httpx.HTTPError, ValueError) as e:
        print(f"  Could not read tick sizes from Binance ({type(e).__name__}); using the built-in ones.")
        return
    found = {s["symbol"]: s for s in info.get("symbols", [])}
    for sym in want:
        s = found.get(sym)
        if not s:
            print(f"  {sym} is not on Binance USDT-M futures (any more?); it stays in the list but may not load.")
            continue
        f = {x["filterType"]: x for x in s["filters"]}
        d = Decimal(f["PRICE_FILTER"]["tickSize"]).normalize()
        SYMBOLS[sym]["tick"] = float(d)
        SYMBOLS[sym]["precision"] = max(0, -d.as_tuple().exponent)
