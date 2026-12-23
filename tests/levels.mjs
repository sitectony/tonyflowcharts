import * as L from "../frontend/src/levelsCalc.ts";
import assert from "node:assert";
const U=(s)=>Date.parse(s+"Z"),H=36e5;
// open hours
assert(L.cmeOpen(U("2026-12-21T23:30"))); // Mon 18:30 ET
assert(!L.cmeOpen(U("2026-12-21T22:30"))); // break
assert(!L.cmeOpen(U("2026-12-19T15:00"))); assert(!L.cmeOpen(U("2026-12-20T20:00"))); assert(L.cmeOpen(U("2026-12-20T23:00")));
assert(!L.cmeOpen(U("2026-12-25T15:00"))); assert(L.cmeOpen(U("2026-12-24T17:00"))); assert(!L.cmeOpen(U("2026-12-24T19:00")));
const day=(ms)=>new Date(L.currentDay(ms)*864e5).toISOString().slice(0,10);
assert.equal(day(U("2026-12-24T20:00")),"2026-12-28"); assert.equal(day(U("2026-12-22T22:30")),"2026-12-23"); assert.equal(day(U("2026-12-19T12:00")),"2026-12-21");
// cash session, winter/summer/holiday/early
const c=(n,h=true)=>L.lastCash(U(n),h).map(x=>new Date(x).toISOString().slice(0,16)).join();
assert.equal(c("2026-12-23T18:00"),"2026-12-22T14:30,2026-12-22T21:00");
assert.equal(c("2026-12-23T21:00"),"2026-12-23T14:30,2026-12-23T21:00");
assert.equal(c("2026-12-26T10:00"),"2026-12-24T14:30,2026-12-24T18:00");
assert.equal(c("2027-07-07T10:00"),"2027-07-06T13:30,2027-07-06T20:00");
// hourly bars: price = hour index; spike on Saturday must not count
const now=U("2026-12-23T12:00"); const bars=[];
for(let t=now-1499*H;t<=now;t+=H){const p=1000+(t-now)/H*0.1; const sat=new Date(t).getUTCDay()===6; bars.push({t,o:p,h:sat?9999:p+1,l:sat?1:p-1,c:p,v:1});}
const m=Object.fromEntries(L.cmeLevels(bars,now).map(x=>[x.name,x.price])); const at=s=>1000+(U(s)-now)/H*0.1;
const near=(a,b)=>assert(Math.abs(a-b)<1e-6,`${a} ${b}`);
near(m.PDH,at("2026-12-22T21:00")+1); near(m.PDL,at("2026-12-21T23:00")-1); near(m["D open"],at("2026-12-22T23:00"));
near(m.PWH,at("2026-12-18T21:00")+1); near(m.PWL,at("2026-12-13T23:00")-1); near(m["W open"],at("2026-12-20T23:00"));
near(m.PMH,at("2026-11-30T21:00")+1); near(m.PML,at("2026-11-01T23:00")-1); // Nov 1 2026 = Sunday
// profile
const s=[...Array(100)].map((_,i)=>({t:i,o:1,h:100+i*.1+.05,l:100+i*.1,c:1,v:i===40?1000:10}));
const p=Object.fromEntries(L.sessionLevels(s,.01).map(x=>[x.name,x.price])); assert(Math.abs(p["US POC"]-104.02)<.1); assert(p["US VAL"]<=p["US POC"]&&p["US POC"]<=p["US VAH"]);
// night
const f=[];for(let t=U("2026-12-22T18:00");t<now;t+=3e5)f.push({t,o:1,h:t===U("2026-12-23T02:00")?50:10,l:t===U("2026-12-23T09:00")?2:5,c:1,v:1});
const n=Object.fromEntries(L.nightLevels(f,now,true).map(x=>[x.name,x.price])); assert.deepEqual([n.ONH,n.ONL,n["Asia H"],n["LDN L"],n["Asia L"]],[50,2,50,2,5]);
assert.equal(L.merge([{price:100,name:"PWH",group:"week"},{price:100.005,name:"PDH",group:"day"}])[0].names.join(),"PWH,PDH");
console.log("ok");
