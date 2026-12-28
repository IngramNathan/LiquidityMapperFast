import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arm, step, type Rule, type Order, confirm, setup, simulate } from '../src/server/strategy/adaptive.mts';
import { MIN } from '../src/server/strategy/fast.mts';
import type { Candle } from '../src/shared/series.ts';

const rule:Rule={tf:5,kind:'break',volume:1.5,flow:'split',reward:2,exit:'react'};
const t=1800000000000;
const plan={time:t,side:1,entry:50000,stop:49500,target:51000};
const bar=(m:number,o=49950,h=50100,l=49800,c=50020):Candle=>[t+m*MIN,o,h,l,c,100,1,60];
const pending=arm(plan,rule);
const open=step(pending,bar(1),[],true);
test('signal cannot fill in observation minute, gap cancels and late entry expires',()=>{
 assert.deepEqual(step(pending,bar(0),[],true),pending);
 assert.equal(open.state,'open');
 assert.equal(step(pending,bar(1,50050),[],true).state,'expired');
 assert.equal(step(pending,bar(11),[],true).state,'expired');
});
test('wick above emergency boundary survives, same minute conflict loses and gap uses worse open',()=>{
 assert.equal(step(open,bar(2,50000,50200,49510),[],true).state,'open');
 assert.equal(step(open,bar(2,50000,51200,49450),[],true).state,'stop');
 assert.equal(step(open,bar(2,49200,49300,49000,49200),[],true).exit,49200);
 assert.equal(step(pending,bar(1,49900,51200),[],false).state,'open');
 assert.equal(step(open,bar(2,50000,51200),[],false).state,'target');
});
test('confirmed reversal exits on a future open with funding, no timer or retroactive fill',()=>{
 const waiting:Order={...open,action:'reverse',execute:t+30*MIN};
 assert.equal(step(waiting,bar(29),[],true).state,'open');
 const done=step(waiting,bar(30,50050),[{time:t+15*MIN,cost:10}],true);
 assert.equal(done.state,'reverse');
 assert.equal(done.exit,50050);
 assert.ok(done.net!<-.0005);
 assert.equal(step(open,bar(6000),[],true).state,'open');
});
test('confirmed price and dual taker reversal required, first wick alone is insufficient',()=>{
 const bars=Array.from({length:20},(_,i)=>bar(i*5,50050,50200,49900,50100));
 bars[19]=[t+95*MIN,50100,50100,49600,49700,100,1,10];
 assert.equal(confirm(open,bars,bars,20).action,null);
 bars[18]=[t+90*MIN,50100,50100,49600,49800,100,1,10];
 assert.equal(confirm(open,bars,bars,20).action,'reverse');
 assert.equal(confirm(open,bars,bars,20).execute,t+101*MIN);
});
test('a flat range never qualifies for a breakout',()=>{
 const bars=Array.from({length:70},(_,i)=>bar(i*5));
 assert.equal(setup(rule,bars,bars,70),null);
});
test('no entry on falsely aligned spot flow, no use of unclosed future candles',()=>{
 const bars=Array.from({length:80},(_,i)=>bar(i,49900,49920,49850,49910));
 bars[69]=[t+69*MIN,49910,50300,49800,50200,500,1,400];
 const spot=structuredClone(bars);
 const m:Rule={...rule,flow:'aligned',tf:1};
 const p=setup(m,bars,spot,70)!;
 assert.ok(p);
 spot[69]![7]=100;
 assert.equal(setup(m,bars,spot,70),null);
 assert.equal(simulate(m,bars,spot,bars,[]).length,0);
 bars[71]=bar(71,50100,p.entry+5,50000,p.entry);
 bars[72]=bar(72,p.entry,p.target+10,p.entry-20,p.target);
 const result=simulate(m,bars,bars,bars,[]);
 assert.equal(result[0]?.state,'target');
 assert.equal(result[0]?.filled,t+71*MIN);
});
test('structural mode ignores a shallow dip but exits when pressure persists past the outer band',()=>{
 const r=arm(plan,{...rule,exit:'structure'});
 const trade=step(r,bar(1),[],true);
 const bars=Array.from({length:20},(_,i)=>bar(i*5,50050,50200,49900,50100));
 for(const i of [18,19])bars[i]=[t+i*5*MIN,50000,50010,49600,49700,100,1,10];
 assert.equal(confirm(trade,bars,bars,20).action,null);
 for(const i of [18,19])bars[i]![4]=49600;
 assert.equal(confirm(trade,bars,bars,20).action,'reverse');
 assert.equal(confirm({...trade,peak:50450},bars,bars,20).action,'reverse');
});
test('5m fade needs strong taker pressure, the hour sweep needs rejection and both flows',()=>{
 const b=Array.from({length:30},(_,i)=>bar(i*5));
 const m:Rule={...rule,flow:'strong',kind:'fade',exit:'structure'};
 b[29]=[t+145*MIN,50000,50700,49900,50600,300,1,180];
 assert.equal(setup(m,b,b,30),null);
 b[29]![7]=200;
 const p=setup(m,b,b,30)!;
 assert.equal(p.side,-1);
 assert.equal(p.entry,50000);
 b[29]![4]=49950;
 assert.equal(setup({...m,tf:60,flow:'aligned',kind:'sweep'},b,b,30)?.side,-1);
});

import {restore, update, candidates, type Frame} from '../src/server/strategy/positions.mts';
const fast=candidates[0]!;
const five=Array.from({length:30},(_,i)=>bar(i*5));
five[29]=[t+145*MIN,50000,50700,49900,50600,300,1,200];
const frame:Frame={rule:fast,b:five,s:five};
const time=t+150*MIN;
const market={coverage:15,active:6,oi:0,balance:0,rate:0,delta:10,large:1,now:time+5000};
test('forward accepts once at the boundary, skips late entry and persists across restart',()=>{
 const empty=restore({rows:[],cursor:0});
 const bars=Array.from({length:150},(_,i)=>bar(i));
 const next=update(empty,bars,[frame],[],market);
 assert.equal(next.rows.length,1);
 assert.equal(next.rows[0]?.state,'pending');
 assert.deepEqual(update(restore(JSON.parse(JSON.stringify(next))),bars,[frame],[],market),next);
 assert.throws(()=>restore({...next,rows:[{...next.rows[0],side:2}]}));
 assert.deepEqual(update(empty,bars,[frame],[],{...market,now:time+59000}).rows,[]);
 assert.deepEqual(update(empty,bars,[frame],[],{...market,coverage:5}).rows,[]);
 const recovered=update(next,[...bars,bar(150),bar(151,50100,50150,49950,49990)],[frame],[],{...market,now:time+2*MIN});
 assert.equal(recovered.rows.length,1);
 assert.equal(recovered.rows[0]!.state,'open');
});
test('a normal pullback after a strong close can arm early profit protection without loosening the stop',()=>{
 const r={...open,peak:50460,rule:{...fast,tf:5}};
 const bars=Array.from({length:20},(_,i)=>bar(i*5,50500,50550,50100,50400));
 bars[19]=[t+95*MIN,50400,50450,50100,50200,100,1,10];
 const change=confirm(r,bars,bars,20);
 assert.equal(change.action,'protect');
 assert.equal(change.stop,r.stop);
});

import {dashboard, research} from '../src/server/strategy/adaptive-view.mts';
test('new dashboard separates provisional and confirmed trades, shows live exits and correct net loss',()=>{
 const r=step(arm(plan,fast),bar(1),[],true);
 const data={...market,minute:bar(2,50000),mid:50000,now:t+2*MIN};
 const view=dashboard([r],data,[],[frame]);
 for(const text of ['当前持仓','净盈亏比','止盈','止损','-0.140%','开仓价','动态'])assert.ok(view.includes(text),text);
 assert.doesNotMatch(view,/到期平仓|最晚平仓|NaN|undefined|Infinity/);
 const report=research([step(r,bar(2,50000,51000),[],true)],data.now);
 assert.match(report,/100.0%/);
 assert.match(report,/账户净收益/);
 assert.match(view,/-0.021%/);
 const loss=step(r,bar(2,50000,50100,49400),[],true);
 const gain=step(r,bar(2,50000,51000),[],true);
 const dayNet=(1+gain.net!*gain.sizing.exposure)*(1+loss.net!*loss.sizing.exposure)-1;
 const today=dashboard([gain,loss],data,[],[frame]);
 assert.ok(today.includes((100*dayNet).toFixed(3)+'%'));
 assert.match(report,/名义仓位/);
 assert.match(research([step(r,bar(2,50000,50100,49400),[],true)],data.now),/<td>1\.14%<\/td>/);
 assert.match(dashboard([r],{...data,minute:bar(2,50000,51000)},[],[frame]),/待收盘复核/);
});

test('5m and hourly rules, excessive adverse depth or funding blocks entries; invalid storage refuses start',()=>{
 assert.deepEqual(candidates.map(m=>m.tf),[5,60]);
 for(const change of [{balance:.8},{rate:-.001},{oi:-.03}]){
   const next=update({rows:[],cursor:0},Array.from({length:150},(_,i)=>bar(i)),[frame],[],{...market,...change});
   assert.equal(next.rows.length,0);
 }
 assert.throws(()=>restore({rows:[{...open,rule:fast,filled:time+MIN}],cursor:time}));
 assert.throws(()=>restore({rows:[{...open,rule:fast,execute:t+MIN,action:'reverse'}],cursor:time}));
});
test('short exits are symmetric, a gap through the stop fills worse, an early action cannot close on the signal bar',()=>{
 const r=arm({...plan,side:-1,stop:50500,target:49000},fast);
 const trade=step(r,bar(1,50100,50200,49900),[],true);
 assert.equal(trade.state,'open');
 assert.equal(step(trade,bar(2,50600,50700),[],true).exit,50600);
 assert.equal(step(trade,bar(2,50010,50100,48950),[],true).exit,49000);
});
test('the live candle panel shows pressure, range and volume ratio even when there is no fill',()=>{
 const view=dashboard([],{...market,minute:bar(150),mid:50000},[],[frame]);
 assert.match(view,/量比/);
 assert.match(view,/起步.*0 \/ 40/);
 assert.match(view,/15\.0%/);
 assert.match(view,/0\.44%/);
 const warm=dashboard([],{...market,minute:bar(150),mid:50000},[],[frame],{equity:.95,peak:1,history:Array(40).fill(.01)});
 assert.match(warm,/42\.0%/);
 assert.match(warm,/5\.00%/);
 assert.match(view,/振幅/);
 assert.doesNotMatch(view,/NaN|Infinity|undefined|到期平仓/);
});

import {group} from '../src/server/strategy/fast.mts';
test('sequential journal equals the replay when price and order flow agree, including after a restart',()=>{
 const bars=Array.from({length:150},(_,i)=>bar(i));
 for(let i=145;i<150;i++)bars[i]=[t+i*MIN,50000,50700,49900,50600,300,1,220];
 bars.push(bar(150,50600,50600,50100,50200),bar(151,50200,50200,49900,49950));
 for(let i=152;i<170;i++)bars.push(bar(i,49950,50000,49800,49900));
 bars.push(bar(170,49900,49900,47000,47100));
 const b=group(bars,5);
 const sim=simulate(fast,b,b,bars,[]);
 assert.equal(sim[0]?.state,'target');
 let journal=restore({cursor:0,rows:[]});
 for(let i=150;i<=bars.length;i++){
   const m=bars.slice(0,i),g=group(m,5);
   journal=update(restore(JSON.parse(JSON.stringify(journal))),m,[{rule:fast,b:g,s:g}],[],{...market,now:t+i*MIN+5000});
 }
 assert.deepEqual(journal.rows,sim);
});

const hourly=candidates[1]!;
test('cross of prior 24h volume node, veto if both 4h deltas oppose, no lookahead',()=>{
 const bars=Array.from({length:28},(_,i)=>bar(i*60,50000,50100,49900,50000));
 bars[25]=bar(25*60,50000,50200,49950,50100);
 const p=setup(hourly,bars,bars,26)!;
 assert.equal(p.entry,50050);
 assert.equal(p.stop,49450);
 assert.equal(p.target,50770);
 assert.equal(p.side,1);
 const cash=structuredClone(bars);
 for(let j=21;j<25;j++)bars[j]![7]=10;
 assert.deepEqual(setup(hourly,bars,cash,26),p);
 assert.equal(setup(hourly,bars,bars,26),null);
 assert.equal(setup(hourly,bars,cash,25),null);
 bars[25]![7]=10;
 assert.equal(setup(hourly,bars,cash,26),null);
});
test('retracement orders require trade through, no favorable pre-fill gap profit, no fictitious fills',()=>{
 const limit=arm(plan,hourly);
 assert.equal(step(limit,bar(1,50100,50200,49999),[],true).state,'pending');
 assert.equal(step(limit,bar(1,49900),[],true).state,'expired');
 assert.equal(step(limit,bar(1,51100,51100,49990),[],true).state,'open');
 assert.equal(step(limit,bar(1,51100,51100,49400),[],true).state,'stop');
 const short=arm({...plan,side:-1,stop:50500,target:49000},hourly);
 assert.equal(step(short,bar(1,49900,50005),[],true).state,'open');
 assert.equal(step(short,bar(121),[],true).state,'expired');
});

import {simulateBook, cadence} from '../src/server/strategy/adaptive.mts';
test('single book prioritizes the first valid order and measures intervals using fills only',()=>{
 const bars=Array.from({length:150},(_,i)=>bar(i));
 for(let i=145;i<150;i++)bars[i]=[t+i*MIN,50000,50700,49900,50600,300,1,220];
 bars.push(bar(150,50600,50600,50100,50200),bar(151,50200,50200,49900,49950),bar(152,49900,49900,47000,47100));
 const b=group(bars,5);
 const f={rule:fast,b,s:b};
 const trades=simulateBook([f,f],bars,[]);
 assert.equal(trades.length,1);
 assert.deepEqual(simulate(fast,b,b,bars,[]),trades);
 const r=trades[0]!;
 assert.deepEqual(cadence([pending,r,{...r,filled:r.filled+60*60*MIN}],4),{count:2,meanDays:2,maxHours:60,within48:0});
});

test('hourly status explains limit entry, stop and the context before the next signal',()=>{
 const b=Array.from({length:28},(_,i)=>bar(i*60,50000,50100,49900,50000));
 const view=dashboard([arm(plan,hourly)],{...market,minute:bar(0),mid:50000},[],[{rule:hourly,b,s:b}]);
 for(const term of ['成交密集区','回踩','4 小时','挂单价'])assert.ok(view.includes(term),term);
 const trade=step(arm(plan,hourly),bar(1,50100,50200,49950),[],true);
 const current=dashboard([trade],{...market,minute:bar(2),mid:50000},[],[{rule:hourly,b,s:b}]);
 assert.doesNotMatch(current,/扫单收回/);
 for(const term of ['失效观察位','保护启动位','名义仓位','逐仓杠杆','保证金占比','止损风险','账户浮盈亏','已实现回撤'])assert.ok(current.includes(term),term);
 for(const term of ['名义仓位','逐仓杠杆','保证金占比','止损风险'])assert.ok(view.includes(term),term);
});

test('hourly retracement book and live minute closes agree across a restart with a pending order',()=>{
 const bars=Array.from({length:26*60},(_,i)=>bar(i,50000,50100,49900,50000));
 bars[1559]=bar(1559,50000,50100,49900,50100);
 bars.push(bar(1560,50100,50200,49900),bar(1561,50100,50150,50010,50050),bar(1562,50050,50800,50010,50560));
 const replayFrames=(m:Candle[])=>candidates.map(rule=>{
   const b=group(m,rule.tf);
   return {rule,b,s:b};
 });
 let j=restore({rows:[],cursor:0});
 for(let i=1560;i<=bars.length;i++){
   const m=bars.slice(0,i);
   j=update(restore(JSON.parse(JSON.stringify(j))),m,replayFrames(m),[],{...market,now:t+i*MIN+4000});
 }
 assert.equal(j.rows.length,1);
 assert.equal(j.rows[0]!.state,'target');
 assert.equal(j.rows[0]!.filled,t+1561*MIN);
 assert.deepEqual(j.rows,simulateBook(replayFrames(bars),bars,[]));
});
