import json, sys, time
from playwright.sync_api import sync_playwright
base = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1400, "height": 950})
    logs = []
    pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(base + "/cvd.html?s=BTCUSDT")
    pg.evaluate("localStorage.setItem('tfc-cvd-on', JSON.stringify(['bnf','byf','perp'])); localStorage.setItem('tfc-cvd-tf','1'); localStorage.setItem('tfc-cvd-tab', JSON.stringify('walls')); localStorage.setItem('tfc-cvd-tape','true')")
    pg.reload()
    for k in range(4):
        time.sleep(60)
        txt = pg.inner_text("#walls-list")
        print(k + 1, "min:", txt.replace("\n", " | ")[:700], flush=True)
        pg.screenshot(path=f"shots/walls{k+1}.png")
    print(pg.evaluate("() => performance.now()"))
    print("\n".join(logs[:20]))
    b.close()
