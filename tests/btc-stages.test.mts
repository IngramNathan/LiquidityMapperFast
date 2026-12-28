import {test} from 'node:test';
import assert from 'node:assert/strict';
import {arm,step,pnl,setup,type Rule} from '../src/server/strategy/adaptive.mts';
import {candidates,restore,update,stagedRules} from '../src/server/strategy/positions.mts';
import {MIN,group} from '../src/server/strategy/fast.mts';
import {simulateBook} from '../src/server/strategy/adaptive.mts';
import {dashboard,research} from '../src/server/strategy/adaptive-view.mts';
import {interestChange} from '../src/server/strategy/market.mts';
import {initial,policy} from '../src/server/strategy/risk.mts';
import type {Candle} from '../src/shared/series.ts';

const t=1800000000000;
const rule:Rule={...candidates[1]!,staged:true};
const plan={time:t,side:1,entry:50000,stop:49000,target:51200};
const warm={...initial,history:Array<number>(40).fill(.01)};
const bar=(n:number,low=49900,high=50050,open=50020,close=50000):Candle=>
 [t+n*MIN,open,high,low,close,100,1,60];
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-10,`${a} vs ${b}`);
const ticket=arm(plan,rule,warm);
const first=step(ticket,bar(1,49700),[],true);
test('staged startup uses 40% of the full plan, a narrow hourly bracket halves that again',()=>{
 near(arm(plan,rule).ladder!.max,ticket.ladder!.max*.4);
 const narrow={...plan,stop:49600};
 const fast=arm(narrow,{...candidates[0]!,staged:true},warm);
 near(fast.ladder!.max,1.5);
 assert.equal(fast.sizing.leverage,5);
 near(arm(narrow,rule,warm).ladder!.max,.75);
 near(arm(narrow,rule).ladder!.max,.30);
});
test('the whole four-part plan fits its initial risk and collateral, no same-minute second fill',()=>{
 assert.equal(first.state,'open');
 assert.deepEqual(first.ladder?.added,[]);
 assert.ok(first.sizing.leverage>=3&&first.sizing.leverage<=5);
 near(first.sizing.exposure,first.ladder!.max*.55);
 const partial=step(first,bar(2,49700),[],true);
 assert.equal(partial.ladder!.added.length,1);
 near(partial.sizing.exposure,first.ladder!.max*.70);
 assert.deepEqual(step(partial,bar(2,49700),[],true),partial);
 const full=step(step(partial,bar(3,49700),[],true),bar(4,49700),[],true);
 assert.equal(full.ladder!.added.length,3);
 assert.equal(full.stop,plan.stop);
 near(full.sizing.exposure,first.ladder!.max);
 assert.ok(full.sizing.margin<=.3&&full.sizing.risk<=policy.risk);
 assert.deepEqual(step(full,bar(5,49700),[],true),full);
 assert.deepEqual(first.ladder!.added,[]);
});
test('each lot pays funding only after its own entry, one net return for the entire position',()=>{
 const fees=[{time:t+2*MIN,cost:10},{time:t+4*MIN,cost:-3}];
 const second=step(first,bar(2,49940),fees,true);
 const price=50200;
 const lot=(e:number,f:number)=>(price-e-f-.0007*(price+e))/e;
 const want=.55*lot(50000,7)+.15*lot(49950,-3);
 near(pnl(second,price,t+4*MIN,fees)*second.sizing.exposure,want*first.ladder!.max);
 const stop=step(second,bar(3,48000,51500,48500),fees,true);
 assert.equal(stop.exit,48500);
 assert.equal(stop.state,'stop');
 assert.equal(stop.ladder!.added.length,2);
});
test('limits need penetration, cease after two periods or a scheduled exit, and are symmetric for shorts',()=>{
 assert.deepEqual(step(first,bar(2,49949),[],true),first);
 assert.deepEqual(step(first,bar(122),[],true),first);
 const leaving={...first,action:'reverse' as const,execute:t+3*MIN};
 assert.deepEqual(step(leaving,bar(2),[],true),leaving);
 const short=arm({...plan,side:-1,stop:51000,target:48800},rule,warm);
 const opened=step(short,bar(1,49800,50100,49990),[],true);
 const more=step(opened,bar(2,49900,50100),[],true);
 assert.deepEqual(more.ladder!.added,[t+2*MIN]);
 near(more.sizing.risk,-pnl(more,51000,t+2*MIN,[])*more.sizing.exposure);
 assert.equal(step(more,bar(3,48700,51100),[],true).state,'stop');
});
test('a candle that touches target and next limit cannot earn profit on a possibly later fill',()=>{
 const done=step(first,bar(2,49900,51300),[],true);
 assert.equal(done.state,'target');
 assert.deepEqual(done.ladder?.added,[]);
 const late=step(first,bar(2,49900,51300,50050,51250),[],true);
 assert.equal(late.state,'target');
 assert.deepEqual(late.ladder?.added,[]);
});
test('a recovered position checks fills against its clock, price ladder and frozen allocation',()=>{
 const r=step(first,bar(2),[],true);
 const j={cursor:t+3*MIN,account:warm,rows:[r]};
 assert.deepEqual(restore(JSON.parse(JSON.stringify(j))),j);
 for(const added of [[t+MIN],[t+2*MIN,t+2*MIN],[t+3*MIN],[]])
  assert.throws(()=>restore({...j,rows:[{...r,ladder:{...r.ladder,added}}]}));
 assert.throws(()=>restore({...j,rows:[{...r,sizing:{...r.sizing,risk:.001}}]}));
});
test('a fourfold volatility shock still needs both flows and at least 20% perpetual pressure',()=>{
 const b=Array.from({length:25},(_,i)=>bar(i*5,49950,50050));
 b[24]=[t+120*MIN,50000,50500,49980,50400,320,5,194];
 const fast:Rule={...candidates[0]!,staged:true};
 assert.equal(setup(fast,b,b,b.length)?.side,-1);
 assert.equal(setup(candidates[0]!,b,b,b.length),null);
 b[24]![7]=191;
 assert.equal(setup(fast,b,b,b.length),null);
 b[24]![7]=194;
 const cash=structuredClone(b);
 cash[24]![7]=100;
 assert.equal(setup(fast,b,cash,b.length),null);
});
const market={coverage:15,active:5,oi:0,balance:0,rate:0,delta:1,large:1,mid:50000,now:t+5000};
const bars=Array.from({length:26*60},(_,i)=>bar(i-1560,49900,50100,50000,50000));
bars[1559]=bar(-1,49900,50100,50000,50100);
function makeFrames(m:Candle[]){
 return stagedRules.map(rule=>{
   const b=group(m,rule.tf);
   return {rule,b,s:b};
 });
}
test('a temporary depth veto can clear within the same 55s window, no second ticket or backfill',()=>{
 const frames=makeFrames(bars);
 const j=update({cursor:0,rows:[]},bars,frames,[],{...market,balance:-.8});
 assert.equal(j.rows.length,0);
 const ok=update(j,bars,frames,[],{...market,now:t+40000});
 assert.equal(ok.rows.length,1);
 assert.equal(j.rows.length,0);
 assert.equal(update(ok,bars,frames,[],market),ok);
 assert.equal(update(j,bars,frames,[],{...market,now:t+55000}).rows.length,0);
});
test('staged replay equals journal recovery through additions, funding and a close',()=>{
 const fees=[{time:t+3*MIN,cost:4}];
 const m=[...bars,bar(0),bar(1,50010,50150,50100,50050),bar(2),bar(3),bar(4),bar(5,50000,51000)];
 let j=update({cursor:0,rows:[]},bars,makeFrames(bars),fees,market);
 for(const n of [3,6]){
   const batch=m.slice(0,1560+n);
   j=update(restore(JSON.parse(JSON.stringify(j))),batch,makeFrames(batch),fees,{...market,now:t+n*MIN+5000});
 }
 assert.equal(j.rows[0]!.ladder!.added.length,3);
 assert.deepEqual(j.rows,simulateBook(makeFrames(m),m,fees));
 near(j.account!.equity,1+j.rows[0]!.sizing.exposure*j.rows[0]!.net!);
});
test('show stages, filled average, next level and distinguish a confirmed entry from a live wick',()=>{
 const frames=makeFrames(bars);
 const snapshot={...market,minute:bar(1,49700),now:t+MIN+5000};
 const pending=dashboard([ticket],snapshot,[],frames);
 assert.match(pending,/待收盘复核/);
 assert.doesNotMatch(pending,/data-fill=/);
 const card=dashboard([first],{...snapshot,minute:bar(2,49980),now:t+2*MIN+5000},[],frames);
 const money=(fraction:number)=>(10000*fraction*first.sizing.exposure).toFixed(2);
 assert.match(card,/按当前仓位估算 · USDT/);
 assert.match(card,/目标价差 1,200.0/);
 assert.ok(card.includes(money(-.0014)));
 assert.ok(card.includes(money(pnl(first,plan.target,t+2*MIN,[]))));
 assert.ok(card.includes(money(pnl(first,plan.stop,t+2*MIN,[]))));
 const past={equity:.975,peak:1};
 const scaled=dashboard([first],{...snapshot,minute:bar(2,49980),now:t+2*MIN+5000},[],frames,past);
 const values=Array.from(scaled.matchAll(/data-cash="([^"]+)"/g),m=>Number(m[1]));
 assert.equal(values.length,5);
 near(values[0]!,-.0014*first.sizing.exposure*past.equity);
 near(values[1]!,pnl(first,plan.target,t+2*MIN,[])*first.sizing.exposure*past.equity);
 near(values[2]!,pnl(first,plan.stop,t+2*MIN,[])*first.sizing.exposure*past.equity);
 near(values[3]!,past.equity-1);
 near(values[4]!,past.equity);
 assert.ok(scaled.includes('已实现余额'));
 for(const word of ['持仓均价','加仓 0 / 3','49,950.0','3×','计划上限','data-fill='])assert.ok(card.includes(word),word);
 const empty=dashboard([],snapshot,[],frames);
 assert.match(empty,/60.0%/);
 assert.match(empty,/0.70%/);
 assert.match(empty,/下次检查/);
 const report=research([step(first,bar(2,49980,51300),[],true)],t+3*MIN);
 assert.match(report,/加仓次数/);
 assert.match(report,/持仓均价/);
});
test('reuse only fresh validated 5m OI while waiting for the next reading',async()=>{
 let reads=0;
 const read=async()=>{
   reads++;
   return Array.from({length:13},(_,i)=>({base:100+i,sourceTimestamp:t+(i-12)*5*MIN}));
 };
 const first=await interestChange(t+5000,read);
 near(first.oi,.12);
 await interestChange(t+5*MIN+5000,read,first);
 assert.equal(reads,1);
 await interestChange(t+5*MIN+30000,read,first);
 assert.equal(reads,2);
 await assert.rejects(interestChange(t+11*MIN,read,first));
 await assert.rejects(interestChange(t+MIN,async()=>[]));
});
