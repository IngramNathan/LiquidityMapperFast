import {test} from 'node:test';
import assert from 'node:assert/strict';
import {size,initial,realize,suspended,policy} from '../src/server/strategy/risk.mts';
import {returns} from '../src/server/strategy/model.mts';
const positive={...initial,history:Array<number>(40).fill(.01)};
const p={entry:50000,target:50600,stop:49400,time:1800000000000,side:1};
test('risk includes exit friction and shrinks on wide stops or poor payoff',()=>{
 const small=size(p,initial);
 assert.ok(small.exposure>0&&small.exposure<=.6);
 assert.ok(small.margin<=.3 && small.leverage>=1&&small.leverage<=2);
 assert.ok(Math.abs(small.margin*small.leverage-small.exposure)<1e-10);
 assert.equal(small.rr,returns(p,p.target)/-returns(p,p.stop));
 assert.ok(-returns(p,p.stop)*small.exposure<=policy.risk);
 assert.ok(size({...p,stop:48000,target:52000},initial).exposure<small.exposure);
 assert.ok(size({...p,target:50300},initial).exposure<small.exposure);
});
test('closed equity compounds once, drawdown reduces risk even after a restart',()=>{
 const amount=size(p,initial);
 const account=realize(initial,amount,-.02);
 assert.equal(account.equity,1-.02*amount.exposure);
 assert.equal(account.peak,1);
 const reduced=size(p,{equity:.91,peak:1});
 assert.ok(reduced.exposure<amount.exposure);
 assert.equal(realize(account,size(p,account),null),account);
 assert.ok(size({...p,side:-1,stop:50600,target:49400},initial).risk<=policy.risk);
});
test('daily brake uses realized account returns, not raw instrument returns',()=>{
 const trade={end:p.time,net:-.03,sizing:{...size(p,initial),exposure:1}};
 assert.ok(suspended([trade],p.time+5000));
 assert.ok(!suspended([trade],p.time+86400001));
 assert.ok(!suspended([{...trade,sizing:{...trade.sizing,exposure:.1}}],p.time+5000));
});

import {arm,step} from '../src/server/strategy/adaptive.mts';
import {candidates,restore,update,type Journal} from '../src/server/strategy/positions.mts';
import type {Candle} from '../src/shared/series.ts';
test('an order keeps its original size through recovery and the live journal realizes a close once',()=>{
 const start=p.time;
 const order=arm(p,candidates[0]!,{equity:.90,peak:1});
 const rows:Candle[]=Array.from({length:102},(_,i)=>[start+(i-100)*60000,49950,50020,49900,50000,4,1,3]);
 const open=step(order,rows.at(-1)!,[],true);
 assert.equal(open.sizing.throttle,.15);
 const j:Journal={account:{equity:.90,peak:1},rows:[open],cursor:start+120000};
 rows.push([start+120000,50010,50700,49990,50600,4,1,3]);
 const bars=rows.filter((_,i)=>i%5===0);
 const frames=[{rule:candidates[0]!,b:bars,s:bars}];
 const market={coverage:15,active:5,oi:0,balance:0,rate:0,delta:10,large:1,now:start+181000};
 const result=update(restore(j),rows,frames,[],market);
 assert.ok(result.account!.equity>.9);
 assert.deepEqual(result.account,realize(j.account!,order.sizing,result.rows[0]!.net));
 assert.deepEqual(update(restore(result),rows,frames,[],market),result);
 assert.throws(()=>restore({...j,rows:[{...open,sizing:{...open.sizing,exposure:55}}]}));
});

test('leverage uses minimum collateral tier and cannot multiply the risk twice',()=>{
 const base=size({...p,target:51200},positive);
 assert.equal(base.exposure,.6);
 assert.equal(base.leverage,2);
 assert.equal(base.margin,.3);
 const deep=size({...p,target:51200},{...positive,equity:.86});
 assert.equal(deep.leverage,1);
 assert.equal(deep.exposure,.09);
 assert.equal(realize(initial,base,.01).equity,1.006);
});

test('start small and recover only on the last forty closed, unlevered net outcomes',()=>{
 const cold=size(p,initial);
 assert.equal(cold.exposure,size(p,positive).exposure*.25);
 const bad={...positive,history:[-.8,...positive.history.slice(1)]};
 assert.equal(size(p,bad).exposure,cold.exposure);
 const recovered=realize(bad,cold,.02);
 assert.equal(recovered.history?.length,40);
 assert.equal(size(p,recovered).exposure,4*cold.exposure);
 assert.throws(()=>restore({cursor:0,rows:[],account:{...initial,history:['bad']}}));
});
