import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bybitBars,bybitFees,bybitQuote,bybitHistory,bybitLive} from '../src/server/strategy/bybit.mts';
import {MIN} from '../src/server/strategy/fast.mts';
import {boundToVenue,arm,pnl,step,addPrice} from '../src/server/strategy/adaptive.mts';
import {bybitRules,growthRules,restore,update,restingRules} from '../src/server/strategy/positions.mts';
import {dashboard,research} from '../src/server/strategy/adaptive-view.mts';
import type {Candle} from '../src/shared/series.ts';
import {initial} from '../src/server/strategy/risk.mts';
const t=Date.UTC(2026,11,25);
const row=[String(t),'50001','50008','49990','50000','12','600000'];
const raw=[{symbol:'BTCUSDT',fundingRateTimestamp:String(t),fundingRate:'0.0001'}];
const plan={time:t,entry:50000,stop:49000,target:52000,side:1};
test('Bybit caps loss before drawdown sizing and credits only the first resting limit',()=>{
 const venue=bybitRules[1]!;
 const p=boundToVenue({...plan,stop:47500},venue,50000,50000)!;
 const r=arm(p,venue);
 assert.ok(Math.abs(r.ladder!.max-.05/.0519)<1e-10);
 assert.equal(arm(p,venue,{equity:.8,peak:1}).ladder!.max,r.ladder!.max*.5);
 const opened=step(r,[t+MIN,50100,50150,49900,50000,1,1],[],true);
 const added=step(opened,[t+2*MIN,50000,50100,49500,49900,1,1],[],true);
 assert.equal(added.ladder!.added.length,1);
 const a=addPrice(added,1);
 const v=.55*(-.0002-.0007)+.15*((50000-a)-(a+50000)*.0007)/a;
 assert.ok(Math.abs(pnl(added,50000,t+3*MIN,[])-v/.7)<1e-10);
 assert.equal(pnl(arm(p,bybitRules[0]!),50000,t,[]),-.0014);
});
test('Bybit forward journal uses closed Bybit price and execution bars, rejecting a large spread',()=>{
 const time=t+5*MIN;
 const b:Candle[]=Array.from({length:288},(_,i)=>[t-(288-i)*5*MIN,50000,51000,49000,50000,100,5,50]);
 for(let j=274;j<288;j++){b[j]![2]=50100;b[j]![3]=49900;}
 b.push([t,49100,49400,48700,49300,100,5,40]);
 const s=structuredClone(b);s[288]![7]=60;
 const frames=[{rule:bybitRules[3]!,b,s}];
 const market={now:time+3000,coverage:15,active:3,oi:0,balance:0,rate:0,delta:0,large:0};
 const m:Candle=[time-MIN,49200,49320,49200,49320,1,1];
 const j=update({cursor:time,rows:[]},[m],frames,[],market);
 assert.equal(j.rows[0]!.entry,49270);
 assert.equal(update({cursor:time,rows:[]},[[time-MIN,49200,49500,49200,49500,1,1]],frames,[],market).rows.length,0);
 const html=dashboard(j.rows,{...market,mid:49320,minute:m},[],frames);
 assert.match(html,/Bybit/);
 assert.match(html,/5.00%/);
 assert.match(research([],time,undefined,true),/Bybit/);
});
test('Bybit binds a ticket once to the last closed spread and rejects an outlier without changing legacy orders',()=>{
 const live=bybitRules[1]!,old=growthRules[1]!;
 assert.equal(boundToVenue(plan,old,50000,50200),plan);
 assert.equal(boundToVenue(plan,live,50000,50200),null);
 const p=boundToVenue(plan,live,50000,50012.3)!;
 assert.deepEqual([p.entry,p.stop,p.target],[50012.3,49012.3,52012.3]);
 assert.equal(plan.entry,50000);
 const r=arm(p,live);
 const journal={rows:[r],cursor:t,account:initial};
 assert.deepEqual(restore(JSON.parse(JSON.stringify(journal))),journal);
});
const feed=async(url:string)=>{
 const q=new URL(url);
 const funding=q.pathname.endsWith('funding/history'),start=Number(q.searchParams.get('start'));
 const n=(Number(q.searchParams.get('end'))+1-start)/MIN;
 const bars=Array.from({length:n},(_,i)=>[String(start+i*MIN),...row.slice(1)]).reverse();
 return {retCode:0,result:{category:'linear',symbol:'BTCUSDT',list:funding?raw:bars}};
};
test('Bybit cold start, minute rollover and funding gaps fail closed without replacing settled data',async()=>{
 const c=await bybitHistory(t,t+MIN,feed);
 assert.equal(c.fees.length,1);
 assert.equal(c.bars.length,1);
 assert.equal(c.marks.get(t)!.low,49990);
 const next=await bybitHistory(t,t+3*MIN,feed,c);
 assert.deepEqual(next.bars.map(b=>b[0]),[t,t+MIN,t+2*MIN]);
 assert.deepEqual(next.fees,c.fees);
 const newDay=await bybitHistory(t+MIN,t+4*MIN,feed,next);
 assert.equal(newDay.bars[0]![0],t+MIN);
 assert.equal(newDay.fees.length,0);
 assert.equal(newDay.marks.has(t),false);
 await assert.rejects(bybitHistory(t,t+MIN,async url=>url.includes('funding/')?{retCode:0,result:{category:'linear',list:[]}}:feed(url)));
 await assert.rejects(bybitLive(t,feed));
});
test('Bybit minute and mark pages require complete ascending UTC coverage, no invented order flow',()=>{
 const bar=bybitBars([row],t,t+MIN,false)[0]!;
 assert.equal(bar[0],t);
 assert.equal(bar[5],12);
 assert.equal(bar[7],undefined);
 assert.equal(bybitBars([row.slice(0,5)],t,t+MIN,true)[0]![3],49990);
 for(const x of [[],[row,row],[[String(t+MIN),...row.slice(1)]],[[String(t),'10','5','6','7','12']]])assert.throws(()=>bybitBars(x,t,t+MIN,false));
});
test('Bybit funding uses the settlement mark open and rejects missing or duplicated settlements',()=>{
 const opens=new Map([[t,50001]]);
 assert.deepEqual(bybitFees(raw,t,t+MIN,opens),[{time:t,cost:50001*.0001}]);
 for(const x of [[],[...raw,...raw],[{...raw[0],symbol:'BTCUSD'}],[{...raw[0],fundingRate:' '}]])assert.throws(()=>bybitFees(x,t,t+MIN,opens));
 assert.throws(()=>bybitFees(raw,t,t+MIN,new Map()));
 assert.deepEqual(bybitFees([],t+MIN,t+2*MIN,new Map()),[]);
});
test('Bybit ticker rejects a stale or unrelated contract',()=>{
 const quote={symbol:'BTCUSDT',markPrice:'50001',lastPrice:'50002',fundingRate:'0.0001',bid1Price:'50000.1',ask1Price:'50000.2'};
 const response={retCode:0,time:t,result:{category:'linear',list:[quote]}};
 assert.equal(bybitQuote(response,t).mark,50001);
 assert.throws(()=>bybitQuote(response,t+31000));
 assert.throws(()=>bybitQuote({...response,retCode:10006},t));
 assert.throws(()=>bybitQuote({...response,result:{category:'linear',list:[{...quote,symbol:'BTCUSD'}]}},t));
});
test('a slow Bybit minute or server error gets one fresh read for the same interval',async()=>{
 for(const retCode of [0,10016,10000]){
   const seen:string[]=[];
   const c=await bybitHistory(t+MIN,t+2*MIN,async url=>{
     if(url.includes('/kline?')){
       seen.push(url);
       if(seen.length===1)return {retCode,result:{category:'linear',symbol:'BTCUSDT',list:[]}};
     }
     return feed(url);
   });
   assert.equal(c.bars[0]![0],t+MIN);
   assert.equal(seen.length,2);
   assert.equal(seen[0],seen[1]);
 }
});
test('idle refresh keeps a fresh quote and leaves the candle absent, active checks always read the matching minute',async()=>{
 const quote={symbol:'BTCUSDT',markPrice:'50001',fundingRate:'0.0001',bid1Price:'50000.1',ask1Price:'50000.2'};
 let n=0;
 const read=async(url:string)=>{
   if(url.includes('tickers'))return {retCode:0,time:t,result:{category:'linear',list:[quote]}};
   n++;return feed(url);
 };
 const idle=await bybitLive(t,read,false);
 assert.equal(n,0);
 assert.equal(idle.mark,50001);
 assert.equal(idle.minute,undefined);
 const full=await bybitLive(t,read);
 assert.equal(n,1);
 assert.equal(full.minute?.[0],t);
 await assert.rejects(bybitLive(t+MIN,read,false),/Stale Bybit ticker/);
});
test('persistent outages, a rate limit, wrong contract and a wrong timestamp never publish a minute',async()=>{
 for(const [bad,expected] of [
   [{retCode:10016},2],[{retCode:10006},1],
   [{retCode:0,result:{category:'linear',symbol:'BTCUSD',list:[]}},1],
   [{retCode:0,result:{category:'linear',symbol:'BTCUSDT',list:[row]}},1]
 ] as const){
   let count=0;
   await assert.rejects(bybitHistory(t+MIN,t+2*MIN,async url=>{
     if(!url.includes('/kline?'))return feed(url);
     count++;
     return bad;
   }));
   assert.equal(count,expected);
 }
});
test('the pending card distinguishes the one-minute wait, price trigger and expiry without a fill',()=>{
 const rule=bybitRules[3]!,r=arm({...plan,offset:0},rule);
 const m:Candle=[t,50100,50200,50050,50100,10,1,4];
 const frames=[{rule,b:[m],s:[m]}];
 const view=(row:typeof r,now:number)=>dashboard([row],{now,coverage:15,active:3,oi:0,balance:0,rate:0,delta:0,large:0,mid:50100,minute:m},[],frames);
 assert.match(view(r,t+5000),/等待生效/);
 assert.match(view(r,t+MIN+5000),/等待触发/);
 const gap=step(r,[t+MIN,49900,50000,49900,49950,1,1],[],true);
 const timeout=step(r,[t+11*MIN,50100,50150,50100,50120,1,1],[],true);
 assert.match(view(gap,t+2*MIN),/只挂单.*会立即买入.*撤销/);
 const html=view(timeout,t+12*MIN);
 assert.match(html,/做多.*50,000.0.*到期未成交/);
 assert.doesNotMatch(html,/data-fill=/);
});
test('missed orders show venue prices only within the eligible window, without adding a fill',()=>{
 const rule=restingRules[3]!;
 const bybit:Candle[]=Array.from({length:14},(_,i)=>[t+i*MIN,49700,i===0||i>=11?50101:49800,49600,49750,1,1]);
 const binance:Candle[]=bybit.map(([at])=>[at,49900,50200,49800,50050,1,1]);
 const frames=[{rule,b:binance,s:binance}];
 const market={now:t+13*MIN,coverage:15,active:3,oi:0,balance:0,rate:0,delta:0,large:0,mid:50100,minute:bybit[13]!};
 const view=(row:ReturnType<typeof arm>)=>dashboard([row],market,[],frames,initial,{bybit,binance});
 const long=arm({...plan,offset:0},restingRules[0]!);
 const timeout=step(long,bybit[11]!,[],true);
 const html=view(timeout);
 for(const label of ['近 24 小时未成交 · 1 笔','08:01','08:11','最高 49,800.0','还差 200.0','Bybit'])assert.ok(html.includes(label),label);
 assert.doesNotMatch(html,/data-fill=|最高 50,101/);
 const crossed=step(arm({...plan,offset:0},rule),bybit[1]!,[],true);
 assert.match(view(crossed),/开盘 49,700.0 低于买入限价.*只挂单.*会立即买入/);
 const short=arm({...plan,side:-1,stop:51000,target:48000},growthRules[0]!);
 const missed=step(short,binance[11]!,[],true);
 const prior=binance.map(([at]):Candle=>[at,50210,50300,50100,50220,1,1]);
 assert.match(dashboard([missed],market,[],frames,initial,{bybit,binance:prior}),/币安.*最低 50,100.0.*还差 100.0/);
 assert.doesNotMatch(dashboard([timeout],{...market,now:market.now+86400000},[],frames,initial,{bybit,binance}),/近 24 小时未成交/);
});
test('explain either side of a pullback and distinguish reversal triggers and equal opens',()=>{
 for(const side of [1,-1]){
   const p={time:t,entry:49500,side,stop:49500-side*800,target:49500+side*900,offset:0};
   const r=arm(p,restingRules[3]!);
   const trigger=arm(p,restingRules[2]!);
   const bars:Candle[]=Array.from({length:3},(_,i)=>[t+i*MIN,49500+side*100,49610,49300,49500,1,1]);
   const frames=[{rule:r.rule,b:bars,s:bars}];
   const view=(row:typeof r,now:number)=>dashboard([row],{now,coverage:15,active:3,oi:0,balance:0,rate:0,delta:0,large:0,mid:49500,minute:bars[(now-t)/MIN]},[],frames,initial,{bybit:bars,binance:bars});
   assert.match(view(r,t),side===1?/生效时须高于 49,500.0/:/生效时须低于 49,500.0/);
   assert.match(view(trigger,t),side===1?/向上触及 49,500.0/:/向下触及 49,500.0/);
   assert.equal(step(r,bars[0]!,[],true),r);
   assert.equal(step(r,bars[1]!,[],true).state,'open');
   const missed=step(trigger,bars[1]!,[],true);
   assert.match(view(missed,t+2*MIN),/开盘.*触发价.*不追价/);
   for(const gap of [0,-200]){
     bars[1]=[t+MIN,49500+side*gap,49700,49300,49500,1,1];
     const cancelled=step(r,bars[1],[],true);
     assert.equal(cancelled.state,'expired');
     assert.match(view(cancelled,t+2*MIN),gap===0?/开盘 49,500.0 等于/:side===1?/开盘 49,300.0 低于买入限价/:/开盘 49,700.0 高于卖出限价/);
   }
 }
});
test('a fresh signal can wait on a quote alone, an executable order still needs the live candle',()=>{
 const rule=restingRules[3]!,r=arm({...plan,offset:0},rule);
 const m:Candle=[t-MIN,50100,50200,50050,50100,10,1,4];
 const frames=[{rule,b:[m],s:[m]}];
 const view=(now:number)=>dashboard([r],{now,coverage:15,active:3,oi:0,balance:0,rate:0,delta:0,large:0,mid:50100,minute:undefined},[],frames);
 assert.match(view(t+MIN-1),/等待生效/);
 assert.doesNotMatch(view(t+MIN-1),/data-fill=|盘中触价/);
 assert.throws(()=>view(t+MIN),/Missing live order minute/);
});
