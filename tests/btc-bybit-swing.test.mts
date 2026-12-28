import {test} from 'node:test';
import assert from 'node:assert/strict';
import {arm,average,step,addPrice,boundToVenue,pnl} from '../src/server/strategy/adaptive.mts';
import {bybitRules,extensionRules,restore,restingRules,update} from '../src/server/strategy/positions.mts';
import type {Candle} from '../src/shared/series.ts';
import {MIN} from '../src/server/strategy/fast.mts';
import {initial} from '../src/server/strategy/risk.mts';
const t=Date.UTC(2026,11,25);
const rule=extensionRules[1]!;
const p={time:t,side:1,entry:50000,stop:48000,target:52400};
const near=(v:number,s:number)=>assert.ok(Math.abs(v-s)<1e-10,v+' vs '+s);
const plan=()=>boundToVenue({...p,hour:{regime:'bull',pattern:'node'}},rule,50000,50000)!;
const filled=()=>step(arm(plan(),rule),[t+MIN,50100,50150,49980,50000,1,1],[],true);
test('post-only rejects a cross on placement, not when a resting limit trades through in a later minute',()=>{
 for(const i of [1,3,4,5])for(const side of [1,-1]){
   const order=arm({...p,offset:0,side,stop:50000-side*1000,target:50000+side*2000},restingRules[i]!);
   const candle=(minute:number,open:number,extreme:number):Candle=>[
     t+minute*MIN,50000+side*open,side===1?50100:50000+extreme,side===1?50000-extreme:49900,50000,1,1
   ];
   assert.equal(step(order,candle(0,-1,30),[],true),order);
   assert.equal(step(order,candle(1,-1,30),[],true).state,'expired');
   assert.equal(step(order,candle(1,50,3),[],true),order);
   assert.equal(step(order,candle(2,-3,4),[],true),order);
   const open=step(order,candle(3,-3,5),[],true);
   assert.equal(open.state,'open');
   assert.equal(open.filled,t+3*MIN);
   assert.equal(open.entry,50000);
   const gap=step(order,candle(2,-1100,1200),[],true);
   assert.deepEqual([gap.state,gap.exit],['stop',50000-side*1100]);
   assert.equal(step(order,candle(2*order.rule.tf+1,-3,5),[],true).state,'expired');
   assert.equal(step({...order,rule:extensionRules[i]!},candle(2,-3,5),[],true).state,'expired');
 }
 for(const i of [0,2]){
   const r=arm({...p,offset:0},restingRules[i]!);
   assert.equal(step(r,[t+2*MIN,50001,50050,49900,50000,1,1],[],true).state,'expired');
 }
});
test('a restarted book processes the same accepted post-only order once, including a gap after a light touch',()=>{
 const rule=restingRules[3]!;
 const r=arm({...p,offset:0},rule);
 const bars:Candle[]=Array.from({length:65},(_,i)=>[t+(i-62)*MIN,50100,50200,50050,50150,1,1]);
 bars[63]=[t+MIN,50050,50100,49998,49999,1,1];
 bars[64]=[t+2*MIN,49999,50050,49990,50000,1,1];
 const frames=[{rule,b:bars,s:bars}];
 const market={now:t+3*MIN+3000,coverage:15,active:3,oi:0,balance:0,rate:0,delta:0,large:0,
   marks:new Map([[t+2*MIN,{high:50100,low:49990}]])};
 const j={rows:[r],cursor:t,account:initial};
 const saved=update(j,bars.slice(0,-1),frames,[],market);
 assert.equal(saved.rows[0]!.state,'pending');
 const live=update(restore(JSON.parse(JSON.stringify(saved))),bars,frames,[],market);
 assert.equal(live.rows[0]!.state,'open');
 assert.deepEqual(live,update(j,bars,frames,[],market));
 assert.equal(update(live,bars,frames,[],market),live);
 assert.deepEqual(restore(JSON.parse(JSON.stringify(live))),live);
});
test('a Bybit hourly node in neutral or favorable trend has an extra half stop distance, frozen once',()=>{
 for(const regime of ['bull','bear','range'] as const){
  const s={...p,hour:{regime,pattern:'node' as const}};
  assert.equal(boundToVenue(s,rule,50000,50010)!.target,regime==='bear'?52410:53410);
  assert.equal(boundToVenue(s,bybitRules[1]!,50000,50010)!.target,52410);
  const short={...s,side:-1,stop:52000,target:47600};
  assert.equal(boundToVenue(short,rule,50000,50010)!.target,regime==='bull'?47610:46610);
 }
 assert.equal(boundToVenue({...p,hour:{regime:'bull',pattern:'reclaim'}},rule,50000,50010)!.target,52410);
});
test('70 percent first and three 10 percent additions remain inside one stop budget',()=>{
 let r=filled();
 near(r.ladder!.max,.075/.0419);
 near(r.sizing.exposure,.7*r.ladder!.max);
 let q=.7/50000;
 for(let i=1;i<=3;i++){
   const x=addPrice(r,i);
   r=step(r,[t+(i+1)*MIN,50000,50100,x-10,50000,1,1],[],true);
   q+=.1/x;
   near(average(r),(.7+.1*i)/q);
   near(r.sizing.exposure,r.ladder!.max*(.7+.1*i));
   near(pnl(r,50000,t+5*MIN,[]),(50000/average(r)-1)-.0002-.0007*50000/average(r));
 }
 const j={cursor:t+5*MIN,account:initial,rows:[r]};
 assert.deepEqual(restore(JSON.parse(JSON.stringify(j))),j);
 assert.throws(()=>restore({...j,rows:[{...r,ladder:{...r.ladder,makers:[1,1,1]}}]}));
});
test('touch alone never earns a maker exit and a gap add still pays the full estimated cost',()=>{
 const r=filled();
 const m=step(r,[t+2*MIN,49800,50050,49700,50000,1,1],[],true);
 near(pnl(m,50000,t+2*MIN,[]),.875*(-.0009)+.125*(100-.0007*99900)/49900);
 const touch=step(r,[t+2*MIN,51000,53400,50500,53300,1,1],[],true);
 assert.equal(touch.state,'open');
 const exit=step(touch,[t+3*MIN,53300,53406,53000,53400,1,1],[],true);
 assert.equal(exit.state,'target');
 near(exit.net!,(3400-.0002*(50000+53400))/50000);
 const gap=step(touch,[t+3*MIN,53500,53600,53100,53400,1,1],[],true);
 near(gap.net!,(3400-.0002*50000-.0007*53400)/50000);
 const stop=step(touch,[t+3*MIN,53300,53500,47000,48000,1,1],[],true);
 assert.equal(stop.state,'stop');
});
