import { detect } from "../frontend/src/scanCalc.ts"; import fs from "node:fs";
for (const sym of ["BTCUSDT", "HYPEUSDT"]) {
  const d = JSON.parse(fs.readFileSync(`/tmp/${sym}.json`)), oi = new Map(d.oi), mins = d.mins.map(([t, o, h, l, c, v, b]) => ({ t, o, h, l, c, v, b })), out = {};
  for (let i = 3000; i < mins.length; i++) { const w = mins.slice(i - 1499, i + 1), end = mins[i].t + 60000;
    for (const k of Object.keys(d.sig)) { const [tf, n, s, od] = k.split("|"); if (end % (tf * 60000) || (tf === "1" && end % 300000)) continue;
      const f = detect(w, +tf, +n, s, +od, (x) => oi.get(x)); if (f) (out[k] ??= []).push(`${f.t}|${f.long ? 1 : -1}`); } }
  const from = mins[3000].t + 60000;
  for (const k of Object.keys(d.sig)) { const a = new Set(d.sig[k].filter((x) => x[0] >= from).map((x) => x.join("|"))), b = new Set(out[k] ?? []); console.log("PAR", sym, k, "python", a.size, "page", b.size, "both", [...a].filter((x) => b.has(x)).length); }
}