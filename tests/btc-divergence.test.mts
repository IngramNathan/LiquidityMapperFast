import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Candle} from '../src/shared/series.ts';
import {MIN} from '../src/server/strategy/fast.mts';
import {arm,setup,step} from '../src/server/strategy/adaptive.mts';
import {restore,growthRules,update,swingRules,blocked} from '../src/server/strategy/positions.mts';
import {initial} from '../src/server/strategy/risk.mts';
import {dashboard} from '../src/server/strategy/adaptive-view.mts';
const time=86400000+5*MIN;
function fixture(low=48700,high=49400,open=49100,close=49300){
 const b:Candle[]=Array.from({length:288},(_,i)=>[i*5*MIN,50000,51000,49000,50000,100,5,50]);
 for(let j=274;j<288;j++){b[j]![2]=50100;b[j]![3]=49900;}
 b.push([time-5*MIN,open,high,low,close,100,5,40]);
 const s=structuredClone(b);
 s[288]![7]=60;
 return {b,s};
}
const [fast,hour,range,prior,mid,edge]=growthRules;
test('only the previous UTC day sets the sweep target and 5m orders wait for a real pullback',()=>{
 const {b,s}=fixture();
 const plan=setup(prior!,b,s,289)!;
 assert.deepEqual(plan,{entry:49250,stop:48650,target:50000,side:1,time});
 const r=arm(plan,prior!);
 assert.equal(step(r,[time+MIN,49300,49350,49250,49300,1,1,1],[],true).state,'pending');
 assert.equal(step(r,[time+MIN,49300,49350,49200,49300,1,1,1],[],true).state,'open');
 b.push([time,49500,99500,10000,40000,1,5,0]);s.push(b.at(-1)!);
 assert.deepEqual(setup(prior!,b,s,289),plan);
 assert.equal(setup(prior!,b,b,289),null);
 assert.equal(setup(prior!,b,s,288),null);
});
test('rolling high and midline require enough room, spot support and opposing perpetual flow',()=>{
 const {b,s}=fixture(49900,50200,49900,50100);
 assert.equal(setup(mid!,b,s,289)?.target,51000);
 assert.equal(setup(edge!,b,s,289),null);
 b[288]![2]=51400;b[288]![4]=51200;
 assert.equal(setup(mid!,b,s,289),null);
 assert.equal(setup(edge!,b,s,289)?.target,52200);
 assert.equal(setup(edge!,b,s.slice(0,288),289),null);
 b[288]![7]=65;
 assert.equal(setup(edge!,b,s,289),null);
});
test('the mirror short uses the prior midline, and incomplete day history cannot trigger it',()=>{
 const {b,s}=fixture(50600,51300,50900,50700);
 s[288]![7]=40;b[288]![7]=60;
 assert.deepEqual(setup(prior!,b,s,289),{entry:50750,stop:51350,target:50000,side:-1,time});
 assert.equal(setup(prior!,b.slice(1),s.slice(1),288),null);
});
test('one minute retry cannot replace a signal or inflate the number of new trades',()=>{
 const {b,s}=fixture();
 const frames=[{rule:prior!,b,s}];
 const market={now:time+3000,coverage:15,active:3,oi:0,balance:0,rate:0,delta:0,large:0};
 const m:Candle=[time-MIN,49200,49300,49200,49300,1,1,1];
 const j=update({cursor:time,rows:[]},[m],frames,[],market);
 assert.equal(j.rows.length,1);
 assert.equal(update(j,[m],frames,[],market),j);
 assert.deepEqual(restore(JSON.parse(JSON.stringify(j))),j);
 const html=dashboard(j.rows,{...market,mid:49300,minute:m},[],frames);
 for(const term of ['全仓 10×','高风险模拟','前日高低收回','挂单价','10.00%','现货与永续反向'])assert.ok(html.includes(term),term);
 assert.doesNotMatch(html,/起步|放量突破后反穿/);
});
test('new and legacy paper tickets can coexist in a journal without resizing the previous strategy',()=>{
 const p={time,entry:50000,stop:49000,target:52000,side:1};
 const legacy=arm(p,swingRules[0]!);
 const r=arm(p,fast!);
 assert.equal(legacy.sizing.leverage,5);
 assert.equal(r.sizing.leverage,10);
 assert.equal(r.ladder?.max,3);
 assert.equal(arm(p,range!).ladder?.max,.75);
 assert.equal(arm(p,prior!).ladder?.max,.75);
 assert.equal(arm({...p,stop:49500},hour!).ladder?.max,1.5);
 assert.ok(r.sizing.margin<=.3);
 const j={rows:[r],cursor:time,account:initial};
 assert.deepEqual(restore(JSON.parse(JSON.stringify(j))),j);
 assert.throws(()=>restore({...j,rows:[{...r,ladder:{max:3.01,added:[]}}]}));
 assert.throws(()=>restore({...j,rows:[{...r,rule:swingRules[0]}]}));
});
test('realized drawdowns limit the next ticket, and the 24h lock applies to the new rules only',()=>{
 const p={time,entry:50000,stop:49000,target:52000,side:1};
 const plan=(equity:number)=>arm(p,fast!,{equity,peak:1});
 assert.equal(plan(.8).ladder?.max,1.5);
 assert.equal(plan(.65).ladder?.max,.75);
 const wide=arm({...p,stop:47000},hour!);
 assert.ok(wide.ladder!.max<1.62&&wide.ladder!.max>1.6);
 const market={now:time+3000,coverage:15,active:3,oi:0,balance:0,rate:0,delta:0,large:0};
 const row={...plan(1),end:time,net:-.05};
 assert.ok(blocked([row],market));
 assert.equal(blocked([row],market,true),'');
 assert.match(blocked([row,row],market,true),/15%/);
 assert.equal(blocked([row,row],{...market,now:time+86400000},true),'');
});
