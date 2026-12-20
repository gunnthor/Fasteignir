import { test } from "node:test";
import assert from "node:assert/strict";
import { applySync, canonicalKey, emptySnapshot, removalGrace } from "../lib/listing-reconcile";
import { parseManualSnapshot, manualProvider } from "../lib/listing-manual";
import { runCycle } from "../lib/listing-cycle";
import { buildListingsResponse, publicListing } from "../lib/listing-api";
import { confirmedSale, inventory, observedDays, prices } from "../lib/listing-history";
import { memoryStore } from "../lib/eignavakt-store";
import { saveSnapshot, loadSnapshot } from "../lib/listing-store";
import { matchesFilters } from "../lib/listing-filter";
import { listing, INFO } from "./fixtures/listings";
import type { ListingSnapshot, ProviderListing } from "../lib/listing-types";
import type { PropertyHistory } from "../lib/history";

const T = (h: number) => new Date(Date.UTC(2026,0,1,h)).toISOString();
function sync(prev:ListingSnapshot, h:number, rows:ProviderListing[], grace = removalGrace()) {
  return applySync(prev, INFO, {ok:true, listings:rows, rejected:0, fetchedAt:T(h)}, T(h), grace);
}
function manual(rows:unknown[],h:number) {
  return parseManualSnapshot({observedAt:T(h), complete:true, count:rows.length, listings:rows}, T(1000));
}

test("permitted history survives long absence and more than twelve price changes", async () => {
  const r = listing("A"), other = listing("B");
  let snap = sync(emptySnapshot(T(0)), 0, [r,other]).snapshot;
  for(let i = 1; i < 15; i++) {
    snap = sync(snap, i*24, [{...r,price:r.price!-100000*i},other]).snapshot;
  }
  const grace = removalGrace("12","2");
  assert.deepEqual(grace, {hours:12, runs:2});
  assert.deepEqual(removalGrace("-2","1"), {hours:48, runs:3});
  snap = sync(snap, 14*24+1,[other],grace).snapshot;
  assert.equal(snap.listings[0].status,"unavailable");
  snap = sync(snap, 14*24+12,[other],grace).snapshot;
  assert.equal(snap.listings[0].status,"withdrawn");
  snap = sync(snap, 60*24,[other],grace).snapshot;
  const store = memoryStore();
  await saveSnapshot(store, snap);
  const saved = await loadSnapshot(store);
  assert.equal(saved?.listings.length,2);
  assert.equal(buildListingsResponse(saved, false, T(61*24)).listings.length,1);
  const relisted = sync(saved!, 61*24, [r,other]);
  assert.deepEqual(relisted.events.map(e=>e.kind), ["reappeared","price"]);
  const latest = sync(relisted.snapshot, 63*24, [r,other]).snapshot.listings[0];
  assert.deepEqual(latest.statusHistory!.map(s=>s.status), ["active","unavailable","withdrawn","active"]);
  assert.equal(latest.priceHistory.length,16);
  const metrics = prices(latest.priceHistory);
  assert.equal(metrics.reductions,14);
  assert.equal(metrics.first,r.price);
  assert.equal(metrics.delta,0);
  assert.equal(metrics.totalCuts,1400000);
  assert.equal(metrics.movements[1].delta,-100000);
  assert.equal(metrics.movements[1].percent,(-100000/r.price!)*100);
  assert.equal(observedDays(latest),16);
  assert.ok(matchesFilters(publicListing(latest), {minDays:15,minReductions:3}));
  assert.equal(matchesFilters(publicListing(latest), {minDays:17}),false);
  assert.equal(observedDays({...latest,statusHistory:undefined}),null);
});

test("no synthetic price change after an undisclosed asking price, and no address-only identity", () => {
  const a = listing("X");
  const first = sync(emptySnapshot(T(0)), 0, [a]).snapshot;
  const hidden = sync(first, 1, [{...a,price:null}]).snapshot;
  const restored = sync(hidden,2,[a]).snapshot;
  assert.deepEqual(restored.listings[0].priceHistory, first.listings[0].priceHistory);
  const unit = (id:string, value:string) => listing(id, {address:{...a.address, unit:value}});
  assert.equal(canonicalKey("A",unit("1","íbúð 0201")),canonicalKey("B",unit("2","0201")));
  assert.notEqual(canonicalKey("A",unit("1","2. hæð")),canonicalKey("B",unit("2","2. hæð")));
  const eligible = sync(emptySnapshot(T(0)),0,[a,unit("1","Íbúð 0201"),unit("2","0201"),unit("3","0301")]);
  assert.deepEqual(inventory(eligible.snapshot.listings), {advertised:4,distinct:3,duplicateAds:1,unresolved:1});
});

test("partial, invalid and conflicting exports leave prior listings intact", () => {
  const a = listing("A",{fastnum:"2111222"}), b = listing("B");
  const initial = sync(emptySnapshot(T(0)),0,[a,b]).snapshot;
  for(const out of [
    sync(initial,1,[{...a,fastnum:"2222333"},b]),
    sync(initial,1,[{...a,url:"not a URL"},b]),
    applySync(initial,INFO,{ok:true,listings:[a],rejected:0,complete:false,fetchedAt:T(1)},T(1))
  ]) {
    assert.equal(out.accepted,false);
    assert.equal(out.snapshot.providers[0].lastSuccess,T(0));
    assert.deepEqual(out.snapshot.listings,initial.listings);
  }
  const body = {observedAt:T(0), complete:true, count:1, listings:[a]};
  for (const raw of [
    {...body,complete:false}, {...body,count:2}, {...body,observedAt:T(2)},
    {...body,observedAt:"2025-02-30T00:00:00Z"},
    ...[{status:"withdrawn"},{fixture:true},{providerId:"X".repeat(101)},{fastnum:"21112223"},
      {price:32},{publishedAt:T(1)},{reviews:[{}]},{url:"https://owner:password@example.com"}]
      .map(extra=>({...body,listings:[{...a,...extra}]}))
  ]) assert.equal(parseManualSnapshot(raw,T(1)).ok,false);
  assert.equal(manual([a,a],0).ok,false);
});

test("isolated imports respect observedAt, replay, review and privacy, without pruning another provider", async () => {
  const store = memoryStore();
  const base = sync(emptySnapshot(T(0)),0,[listing("other")]).snapshot;
  await saveSnapshot(store,base);
  const a = {...listing("A"),description:"Nafn eiganda. Skipt var um glugga fyrir fimm árum.",publishedAt:"2024-01-01T00:00:00Z"};
  const b = listing("B");
  const cycle = (rows:unknown[],h:number) => runCycle({
    store,isolated:true,alerts:null,providers:[{...manualProvider,fetch:async()=>manual(rows,h)}],
  },new Date(T(1000)));
  const first = await cycle([a,b],1);
  assert.ok(first.providers[0].baseline);
  await cycle([a],2);
  const before = await loadSnapshot(store);
  assert.deepEqual((await cycle([a],2)).providers[0].events,{});
  assert.deepEqual(await loadSnapshot(store),before);
  assert.equal((await cycle([a,b],0)).providers[0].accepted,false);
  const corrected = {...a,description:"Ekki var skipt um glugga.",reviews:[
    {component:"windows",stage:"completed",scope:"unit",action:"replacement",extent:"full",from:2020,to:2020}
  ]};
  assert.equal((await cycle([corrected],3)).providers[0].events.updated,1);
  await cycle([corrected],4);
  const snapshot = (await loadSnapshot(store))!;
  assert.ok(snapshot.listings.some(l=>l.key === "test:other"));
  assert.ok(!JSON.stringify(snapshot).includes("Nafn eiganda"));
  const item = snapshot.listings.find(l=>l.key === "manual:A")!;
  assert.equal(item.firstSeen,T(1));
  assert.equal(item.lastSeen,T(4));
  assert.equal(item.renovations?.length,3);
  assert.deepEqual(item.renovations?.map(c=>c.from),[2019,null,2020]);
  assert.ok(matchesFilters(item,{projects:["windows"], verifiedOnly:true, fullOnly:true}));
  assert.equal(first.emailsSent,0);
  assert.equal((await loadSnapshot(store))!.listings.find(l=>l.key === "manual:B")!.status,"unavailable");
});

test("operator association requires the exact HMS property and an eligible registered contract", () => {
  const raw = {...listing("sold",{status:"sold",fastnum:"2001234"}),contractId:"456"};
  const initial = applySync(emptySnapshot(T(0)),manualProvider.info,manual([{...raw,status:"active",contractId:undefined}],0),T(0));
  const entry = applySync(initial.snapshot,manualProvider.info,manual([raw],24*5),T(24*5)).snapshot.listings[0];
  assert.ok(!("contractId" in publicListing(entry)));
  const sale = {id:"456",date:"2026-01-04",registered:"2026-01-05",price:79000000,
    area:90,rooms:4,built:1999,type:"apartment" as const,unitCode:"010201",valuation:null,bundle:0,
    bundleTypes:[],unsuitable:false,incomplete:false,extreme:false,duplicates:[],usable:true};
  const h:PropertyHistory = {propertyId:"2001234",address:"Próf",postcode:"107",municipalityName:"Próf",sales:[sale]};
  assert.equal(confirmedSale(entry,h)?.vsLast?.delta,-900000);
  assert.equal(confirmedSale({...entry,fixture:true},h),null);
  assert.equal(confirmedSale({...entry,status:"active"},h),null);
  assert.equal(confirmedSale(entry,{...h,propertyId:"2001235"}),null);
  for (const override of [{bundle:1},{id:"777"},{date:"2020-01-01"},{registered:null},{unsuitable:true}])
    assert.equal(confirmedSale(entry,{...h,sales:[{...sale,...override}]}),null);
});

test("a broken provider does not prevent other imports", async () => {
  const store = memoryStore();
  const report = await runCycle({store, alerts:null, providers:[
    {info:INFO,configured:()=>true,fetch:async()=>{throw Error("private provider error");}},
    {...manualProvider,fetch:async()=>manual([listing("A")],1)},
  ]},new Date(T(2)));
  assert.deepEqual(report.providers.map(p=>p.accepted),[false,true]);
  assert.equal(JSON.stringify(report).includes("private provider error"),false);
});
