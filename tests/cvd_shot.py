import sys, time
from playwright.sync_api import sync_playwright
base = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1300, "height": 900})
    logs = []
    pg = ctx.new_page(); pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(base + "/index.html"); pg.evaluate("localStorage.setItem('tfc-lang','uk')"); pg.reload(); time.sleep(5)
    pg.click("#journal-btn"); time.sleep(0.5)
    pg.click("[data-a=new]"); time.sleep(0.5)
    pg.fill("#jr-entry", "46000"); pg.fill("#jr-stop", "45900"); pg.fill("#jr-exit", "46250"); pg.fill("#jr-note", "absorption at VAL, OI fell")
    pg.screenshot(path="shots/journal_form.png")
    pg.click("[data-a=save]"); time.sleep(0.8)
    pg.click("[data-a=new]"); time.sleep(0.3); pg.select_option("#jr-side", "short"); pg.fill("#jr-entry", "46300"); pg.fill("#jr-stop", "46350"); pg.fill("#jr-exit", "46350"); pg.select_option("#jr-mood", "rushed"); pg.click("[data-a=save]"); time.sleep(0.8)
    pg.screenshot(path="shots/journal_list.png")
    print("stats", pg.inner_text(".jr-stats").replace("\n", " | "))
    print("\n".join(logs[:20]) or "no page errors")
    b.close()
