import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Candle} from '../src/shared/series.ts';
import {arm,setup,minimumMove,meetsDistance} from '../src/server/strategy/adaptive.mts';
import {crossRules,swingRules,rangeRule,restore,update} from '../src/server/strategy/positions.mts';
import {dashboard} from '../src/server/strategy/adaptive-view.mts';
const H=3600000;
function fixture(price=50000){
 const b:Candle[]=Array.from({length:216},(_,i)=>[i*H,price,price+100,price-100,price,100,60,50]);
 b.push([216*H,price,price+200,price-50,price+100,100,60,55]);
 return b;
}
test('the distance floor is inclusive in both directions and affects new plans only',()=>{
 for(const dir of [-1,1]){
   assert.equal(meetsDistance(50000,50000+dir*500),true);
   assert.equal(meetsDistance(50000,50000+dir*499.9),false);
 }
 assert.deepEqual([20000,50000,70000,100000,200000].map(minimumMove),[200,500,500,600,1200]);
 const b=fixture(20000);
 for(const k of b){ k[2]=20025;k[3]=19975; }
 b.at(-1)![2]=20100;
 const old=setup(crossRules[1]!,b,b,b.length)!;
 assert.ok(old&&Math.abs(old.target-old.entry)<500);
 assert.equal(setup(swingRules[1]!,b,b,b.length),null);
 const row=arm(old,crossRules[1]!);
 assert.deepEqual(restore({cursor:row.time,rows:[row],account:{equity:1,peak:1}}).rows,[row]);
});
test('hourly range keeps normal swing sizing and cross leverage',()=>{
 const b=fixture(),i=b.length;
 b[i-1]![4]=50030;
 for(let j=i-120;j<i-24;j++)b[j]![4]=j%2?50050:49950;
 const old=setup(crossRules[1]!,b,b,i)!;
 const next=setup(swingRules[1]!,b,b,i)!;
 assert.equal(next.hour?.regime,'range');
 const a=arm(old,crossRules[1]!),r=arm(next,swingRules[1]!);
 assert.deepEqual(r.ladder,a.ladder);
 assert.equal(r.sizing.leverage,5);
 assert.deepEqual(a.sizing,r.sizing);
 const journal={cursor:r.time,rows:[r],account:{equity:1,peak:1}};
 assert.deepEqual(restore(JSON.parse(JSON.stringify(journal))),journal);
});
test('only a failed shock breakout in the last confirmed range arms a secondary order',()=>{
 const h=fixture().slice(0,216),s=structuredClone(h);
 const b:Candle[]=Array.from({length:74},(_,i)=>[216*H+(i-72)*300000,50000,50030,49970,50000,100,1,55]);
 b[72]=[216*H,50000,50320,49990,50300,200,1,140];
 const p=setup(rangeRule,b,b,73,{b:h,s})!;
 assert.deepEqual(p,{time:216*H+300000,entry:50000,side:-1,stop:50900,target:49700});
 const r=arm(p,rangeRule);
 assert.equal(r.sizing.leverage,5);
 assert.equal(r.action,null);
 const journal={cursor:r.time,rows:[r],account:{equity:1,peak:1}};
 assert.deepEqual(restore(JSON.parse(JSON.stringify(journal))),journal);
 assert.equal(setup(rangeRule,b,b,73),null);
 const market={now:p.time+1000,mid:50300,mark:50300,coverage:15,active:4,oi:0,balance:0,rate:0,delta:0,large:0,minute:[p.time,50300,50300,50300,50300,1,1,.5] as Candle};
 const fast={rule:swingRules[0]!,b:b.slice(0,73),s:b.slice(0,73)};
 const frames=[fast,{rule:swingRules[1]!,b:h,s},{...fast,rule:rangeRule}];
 const recent:Candle[]=[[p.time-60000,50250,50310,50200,50300,10,1,7]];
 const placed=update({rows:[],cursor:p.time},recent,frames,[],market);
 assert.equal(placed.rows[0]!.rule.range,true);
 assert.equal(update(placed,recent,frames,[],market).rows.length,1);
 assert.match(dashboard(placed.rows,market,[],frames),/震荡反转 · 监测中/);
 assert.match(dashboard(placed.rows,market,[],frames),/5 分钟 · 震荡反转/);
 h.push([216*H,50000,100000,1,90000,120,1,90]);
 assert.deepEqual(setup(rangeRule,b,b,73,{b:h,s}),p);
 for(let j=120;j<185;j++)h[j]![4]=40000;
 assert.equal(setup(rangeRule,b,b,73,{b:h,s}),null);
});
