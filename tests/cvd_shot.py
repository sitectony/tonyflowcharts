import sys, time
from playwright.sync_api import sync_playwright
base = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1400, "height": 900})
    logs = []
    pg = ctx.new_page(); pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(base + "/index.html"); pg.evaluate("localStorage.setItem('tfc-lang','uk')"); pg.reload(); time.sleep(6)
    pg.screenshot(path="shots/main_uk.png")
    c = ctx.new_page(); c.on("pageerror", lambda e: logs.append(f"cvd pageerror: {e}"))
    c.goto(base + "/cvd.html?s=BTCUSDT"); time.sleep(60)
    c.screenshot(path="shots/cvd_uk.png")
    c.click("#ex-btn"); time.sleep(0.5); c.screenshot(path="shots/cvd_menu_uk.png"); c.keyboard.press("Escape"); c.click("body", position={"x": 5, "y": 300})
    c.click("#legend-btn"); time.sleep(0.5); c.screenshot(path="shots/legend_uk.png")
    print("\n".join(logs[:20]) or "no page errors")
    b.close()
