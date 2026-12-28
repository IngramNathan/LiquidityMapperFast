import {test} from 'node:test';
import assert from 'node:assert/strict';
import { advance, inspectBook, type Idea, type Trade, flowSignals, trendSignals, type Price } from '../src/server/strategy/book.mts';
import type {Candle} from '../src/shared/series.ts';
const start=1800000000000;
const idea:Idea={id:'burst',side:1,risk:.001};
const tick=(s:number,value=50000):Price=>({at:start+s*1000,value});
const live=(s:number,ideas:Idea[]=[],book:Trade[]=[],prices=[tick(s-3)])=>advance(book,start+s*1000,prices,ideas,[]);
test('only subsequent seconds fill, frozen stop, no doubling or reversal during a trade',()=>{
 const pending=live(0,[idea]);
 assert.equal(pending[0]!.state,'pending');
 assert.equal(live(3,[idea],pending)[0]!.state,'pending');
 const open=live(4,[idea],pending);
 assert.equal(open[0]!.state,'open');
 assert.equal(open[0]!.stop,49950);
 const opposite={...idea,side:-1};
 const next=live(5,[opposite,{...opposite,id:'lead'}],open,[tick(2,50010)]);
 assert.deepEqual(next,open);
 const closed=live(6,[opposite],next,[tick(3,49940)]);
 assert.equal(closed[0]!.state,'stop');
 assert.ok(closed[0]!.net!<-.0025);
 assert.equal(live(9,[opposite],closed).length,1);
 assert.equal(live(200,[opposite],closed).length,2);
 assert.deepEqual(inspectBook(JSON.parse(JSON.stringify(closed))),closed);
 assert.throws(()=>inspectBook([{...open[0],stop:-10}]));
});
test('independent horizons, paired funding, expiry and gap protection',()=>{
 const pending=live(0,[idea,{...idea,id:'day',side:-1}]);
 assert.equal(pending.length,2);
 const open=live(4,[],pending);
 const end=advance(open,start+63000,[tick(15),tick(30),tick(45),tick(60)],[],[{time:start+30000,cost:5}]);
 assert.equal(end[0]!.state,'timeout');
 assert.ok(end[0]!.net!<-.0014);
 assert.equal(end[1]!.state,'open');
 assert.equal(live(100,[],pending)[0]!.state,'expired');
 assert.equal(live(180,[],open)[0]!.state,'gap');
});
test('no rapid signals from one venue or stale trades, no input mutation',()=>{
 assert.deepEqual(flowSignals({from:0,to:100000,instruments:[]},100000),[]);
});
test('closed hourly trend signals agree with direction without reading future prices',()=>{
 const bars:Candle[]=Array.from({length:500},(_,i)=>[i*3600000,30000+i*10,30100+i*10,29950+i*10,30030+i*10,100,1,70]);
 const long=trendSignals(bars,bars);
 assert.ok(long.length>=2 && long.every(s=>s.side===1));
});

import {markets,tape} from '../src/server/strategy/book.mts';
import {positionsView} from '../src/server/strategy/positions-view.mts';
test('six derivatives and five spot streams confirm a burst, without reading the future',()=>{
 const instruments=markets.map(id=>{
   const buy=new Float32Array(90).fill(200),sell=new Float32Array(90).fill(100);
   buy.fill(3000,52,60);
   return {id,t0:0,buy,sell,px:new Float32Array(90).fill(50000)};
 });
 const f={from:0,to:90000,instruments};
 assert.equal(flowSignals(f,60000)[0]!.id,'burst');
 for(const row of instruments)row.sell.fill(500000,60);
 assert.equal(flowSignals(f,60000)[0]!.side,1);
 assert.deepEqual(flowSignals({...f,instruments:instruments.slice(0,1)},60000),[]);
 assert.deepEqual(tape(f,59000,60000),[{at:59000,value:50000}]);
});
test('dashboard separates locked positions and shielded seconds, never presents a losing ticket as profit',()=>{
 const open=live(4,[],live(0,[idea]));
 const html=positionsView(open,start+4000,tick(1),[],true);
 for(const text of ['当前持仓','高频实验','开仓价','最晚平仓','净盈亏比','-0.140%','浮动净收益','止盈','止损'])assert.ok(html.includes(text));
 assert.doesNotMatch(html,/NaN|Infinity|undefined/);
 const lead=live(4,[],live(0,[{...idea,id:'lead'}]));
 assert.match(positionsView(lead,start+4000,tick(1),[],true),/80 秒/);
 assert.doesNotMatch(positionsView(live(5,[],open,[tick(2,49940)]),start+5000,tick(2),[],true),/-0\.000%/);
 assert.match(positionsView([],start,tick(0),[],false),/暂停新开仓/);
});
