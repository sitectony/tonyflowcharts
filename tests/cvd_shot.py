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
    for k in range(3):
        time.sleep(60)
        txt = pg.inner_text("#walls-list")
        print(k + 1, "min:", txt.replace("\n", " | ")[:300], flush=True)
        print(pg.evaluate("""() => { const W = window.tfcWalls; const out = {step: W.step, live: W.live.size, ended: W.ended.length};
          for (const [id, v] of W.venues) { const b = v.book; const mid = b.mid();
            const rows = (side) => { const m = new Map(); for (const [p, q] of side) { const r = Math.floor(p / W.step); m.set(r, (m.get(r) || 0) + q); } const s = [...m.values()].sort((a,b)=>a-b); return [m.size, s[Math.floor(s.length/2)], s[s.length-1]]; };
            out[id] = {state: v.state, ready: b.ready, nb: b.bids.size, na: b.asks.size, db: b.deepBids.size, da: b.deepAsks.size, mid, bidRows: rows(b.bids), askRows: rows(b.asks)}; }
          return JSON.stringify(out); }"""), flush=True)
        pg.screenshot(path=f"shots/walls{k+1}.png")
    print(pg.evaluate("() => performance.now()"))
    print("\n".join(logs[:20]))
    b.close()
