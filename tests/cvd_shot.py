import sys, time
from playwright.sync_api import sync_playwright
base = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1400, "height": 900})
    logs = []
    c = ctx.new_page(); c.on("pageerror", lambda e: logs.append(f"cvd pageerror: {e}"))
    c.goto(base + "/cvd.html?s=BTCUSDT"); c.evaluate("localStorage.setItem('tfc-lang','uk')"); c.reload(); time.sleep(3)
    c.screenshot(path="shots/tour1.png")
    for i in range(5):
        try: c.click(".tour [data-a=next]"); time.sleep(0.4)
        except Exception as e: print("tour", e); break
        if i == 1: c.screenshot(path="shots/tour3.png")
    time.sleep(120)
    c.screenshot(path="shots/prem.png")
    print("legends", c.eval_on_selector_all(".pane-legend", "els => els.map(e => e.textContent)"))
    c.click("#ex-btn"); time.sleep(0.5); c.screenshot(path="shots/menu.png", full_page=True); c.click("#ex-btn")
    c.click("#stream-btn"); time.sleep(2); c.screenshot(path="shots/stream.png")
    print("toasts", c.inner_text("#toasts"))
    print("\n".join(logs[:20]) or "no page errors")
    b.close()
