"""Record Coinbase BTC-USD matches for a few minutes and see how they group into orders."""
import asyncio, json, time, collections
import websockets

async def main(secs=300):
    rows = []
    async with websockets.connect("wss://ws-feed.exchange.coinbase.com", max_size=None) as ws:
        await ws.send(json.dumps({"type": "subscribe", "product_ids": ["BTC-USD"], "channels": ["matches"]}))
        end = time.time() + secs
        while time.time() < end:
            m = json.loads(await asyncio.wait_for(ws.recv(), 30))
            if m.get("type") == "match":
                rows.append(m)
    print("matches", len(rows))
    print("sample", json.dumps(rows[0])[:400])
    # taker side: Coinbase gives the maker's side
    def t(m):
        from datetime import datetime
        return datetime.fromisoformat(m["time"].replace("Z", "+00:00")).timestamp() * 1000
    buy = sum(float(m["size"]) for m in rows if m["side"] == "sell")
    sell = sum(float(m["size"]) for m in rows if m["side"] == "buy")
    print(f"delta {buy - sell:.3f} BTC  (bought {buy:.2f}, sold {sell:.2f})")
    # 1) by taker order id (exact)
    by_id = collections.defaultdict(float)
    for m in rows:
        by_id[(m["taker_order_id"], m["side"])] += float(m["size"]) * float(m["price"])
    # 2) our rule: same side within 30 ms of the group's first fill
    groups, g = [], None
    for m in rows:
        tt, side, usd = t(m), m["side"], float(m["size"]) * float(m["price"])
        if g and g[1] == side and tt - g[0] <= 30: g[2] += usd
        else:
            if g: groups.append(g[2])
            g = [tt, side, usd]
    if g: groups.append(g[2])
    for name, vals in (("by taker order id", list(by_id.values())), ("30 ms rule", groups)):
        v = sorted(vals)
        n = len(v)
        print(f"{name}: orders {n}, >=100K {sum(x >= 1e5 for x in v)}, >=50K {sum(x >= 5e4 for x in v)}, >=25K {sum(x >= 2.5e4 for x in v)}, "
              f"p99 {v[int(.99*n)]:.0f}, p99.9 {v[min(n-1,int(.999*n))]:.0f}, top {[round(x) for x in v[-8:]]}")
    # do big takers arrive as many orders in a row? per-second net taker volume
    sec = collections.defaultdict(float)
    for m in rows:
        sec[int(t(m) // 1000)] += (1 if m["side"] == "sell" else -1) * float(m["size"]) * float(m["price"])
    top = sorted(sec.items(), key=lambda x: -abs(x[1]))[:8]
    print("biggest seconds (net $):", [round(v) for _, v in top])
    ids = collections.Counter(m["taker_order_id"] for m in rows)
    print("orders filled in many pieces:", ids.most_common(3))

asyncio.run(main())
