import sys, time, json
from playwright.sync_api import sync_playwright
base = sys.argv[1]
now = int(time.time() * 1000)
def kl(route):
    u = route.request.url
    if "interval=1m" in u:
        rows = [[now - 600000, "46000", "46300", "45950", "46200"], [now + 60000, "46250", "46450", "46200", "46400"]]
    else:
        rows = [[now - 86400000, "45000", "46800", "44500", "46000"], [now, "46000", "46500", "45800", "46200"]]
    route.fulfill(status=200, content_type="application/json", body=json.dumps([r + ["0"] * 7 for r in rows]))
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1300, "height": 900})
    logs = []
    pg = ctx.new_page(); pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.route("**/fapi/v1/klines?*interval=1[mdwM]&*", kl)
    pg.route("**/fapi/v1/klines?*&interval=1*", kl)
    pg.goto(base + "/index.html"); pg.evaluate("localStorage.setItem('tfc-lang','uk')"); pg.reload(); time.sleep(6)
    pg.screenshot(path="shots/levels.png")
    pg.click("#journal-btn"); time.sleep(0.5)
    pg.click("[data-a=new]"); time.sleep(0.5)
    pg.fill("#jr-entry", "46000"); pg.fill("#jr-stop", "45900"); pg.fill("#jr-exit", "46250")
    pg.click("[data-a=save]"); time.sleep(2)
    pg.screenshot(path="shots/journal_list.png")
    print("stats", pg.inner_text(".jr-stats").replace("\n", " | "))
    pg2 = ctx.new_page(); pg2.on("pageerror", lambda e: logs.append(f"cvd pageerror: {e}"))
    pg2.goto(base + "/cvd.html"); time.sleep(25)
    pg2.screenshot(path="shots/cvd.png")
    print("\n".join(logs[:20]) or "no page errors")
    b.close()
