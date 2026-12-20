import sys, time
from playwright.sync_api import sync_playwright
base = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1300, "height": 900})
    logs = []
    main = ctx.new_page(); main.on("pageerror", lambda e: logs.append(f"main pageerror: {e}"))
    main.goto(base + "/index.html")
    time.sleep(3)
    cvd = ctx.new_page(); cvd.on("pageerror", lambda e: logs.append(f"cvd pageerror: {e}"))
    cvd.goto(base + "/cvd.html?s=BTCUSDT")
    time.sleep(5)
    main.click("#walls-toggle")
    time.sleep(90)
    print("walls button:", main.get_attribute("#walls-toggle", "class"), main.get_attribute("#walls-toggle", "title"))
    main.screenshot(path="shots/main.png")
    print("\n".join(logs[:20]) or "no page errors")
    b.close()
