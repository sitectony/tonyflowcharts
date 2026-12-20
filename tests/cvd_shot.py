"""Open the CVD window of the website build and take screenshots (GitHub runner: Binance/Bybit/OKX may be blocked there)."""
import json, sys, time
from playwright.sync_api import sync_playwright

url = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1300, "height": 950})
    logs = []
    pg.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
    pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(url)
    pg.evaluate("localStorage.setItem('tfc-cvd-on', JSON.stringify(['bnf','perp','oi-bnf','oi-byf','oi-okf','oi-hl','oi-all']))")
    pg.reload()
    for k in (20, 70):
        time.sleep(k if k == 20 else 50)
        pg.screenshot(path=f"shots/cvd_{k}s.png")
        print(k, json.dumps(pg.eval_on_selector_all(".pane-legend", "els => els.map(e => e.textContent)"), ensure_ascii=False))
    pg.click("#ex-btn"); time.sleep(0.5)
    pg.screenshot(path="shots/cvd_menu.png")
    print("\n".join(logs[:40]))
    b.close()
