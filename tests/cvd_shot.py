import json, sys, time
from playwright.sync_api import sync_playwright
base = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1300, "height": 950})
    logs = []
    pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(base + "/cvd.html?s=BTCUSDT")
    pg.evaluate("localStorage.setItem('tfc-cvd-on', JSON.stringify(['bnf','byf','cb','hl','perp'])); localStorage.setItem('tfc-cvd-tf','1')")
    pg.reload()
    for k in range(14):
        time.sleep(60)
        txt = pg.inner_text("#tape-list")
        print(k + 1, "min: streak rows", txt.count("streak"), "orders", txt.count("BUY") + txt.count("SELL") - txt.count("streak"), flush=True)
    print(pg.inner_text("#tape-list")[:1500])
    pg.screenshot(path="shots/streak.png")
    print("\n".join(logs[:20]))
    b.close()
