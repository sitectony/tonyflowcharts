"""CVD window checks on a GitHub runner: BTC big orders with the $ filter, history after a reload, and 1000PEPE units."""
import json, sys, time
from playwright.sync_api import sync_playwright

base = sys.argv[1]
legend = "els => els.map(e => e.textContent)"
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1300, "height": 950})
    logs = []
    pg.on("console", lambda m: logs.append(f"{m.type}: {m.text}") if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(base + "/cvd.html?s=BTCUSDT")
    pg.evaluate("localStorage.setItem('tfc-cvd-on', JSON.stringify(['bnf','byf','cb','hl','perp','oi-all'])); localStorage.setItem('tfc-cvd-tf','1')")
    pg.reload()
    time.sleep(70)
    tape1 = pg.inner_text("#tape-list")
    print("BTC legends", json.dumps(pg.eval_on_selector_all(".pane-legend", legend), ensure_ascii=False))
    print("TAPE1 rows", tape1.count("BUY") + tape1.count("SELL"))
    pg.screenshot(path="shots/btc.png")
    pg.evaluate("document.querySelector('#keep').value")
    time.sleep(35)  # one save
    pg.reload()
    time.sleep(4)
    tape2 = pg.inner_text("#tape-list")
    print("TAPE after reload rows", tape2.count("BUY") + tape2.count("SELL"))
    print("hl minutes kept", pg.evaluate("""() => new Promise(r => { const q = indexedDB.open('tonyflowcharts-cvd'); q.onsuccess = () => {
        const g = q.result.transaction('days').objectStore('days').getAllKeys(); g.onsuccess = () => r(g.result.slice(0, 40)); }; })"""))
    pg.click("#ex-btn"); time.sleep(0.3); pg.select_option("#big-filter", "rel:1"); time.sleep(1)
    print("menu th", pg.inner_text("#big-th"))
    pg.goto(base + "/cvd.html?s=1000PEPEUSDT")
    pg.evaluate("localStorage.setItem('tfc-cvd-on', JSON.stringify(['bnf','bns','byf','okf','cb','hl','perp','oi-all','oi-hl','oi-byf']))")
    pg.reload()
    time.sleep(60)
    print("PEPE legends", json.dumps(pg.eval_on_selector_all(".pane-legend", legend), ensure_ascii=False))
    pg.screenshot(path="shots/pepe.png")
    pg.click("#ex-btn"); time.sleep(0.5)
    pg.screenshot(path="shots/menu.png")
    print("\n".join(logs[:30]))
    b.close()
