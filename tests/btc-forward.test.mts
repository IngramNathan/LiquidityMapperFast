import {test} from 'node:test';
import assert from 'node:assert/strict';
import {group,MIN} from '../src/server/strategy/fast.mts';
import {stagedRules,update,restore} from '../src/server/strategy/positions.mts';
import {newStudy,observe,readStudy,sweep} from '../src/server/strategy/forward.mts';
import {research} from '../src/server/strategy/adaptive-view.mts';
import type {Candle} from '../src/shared/series.ts';

const t=1800000000000;
const bar=(n:number,lo=49970,hi=50030,c=50000,v=20):Candle=>[t+n*MIN,50000,hi,lo,c,v,1,v/2];
const bars=Array.from({length:150},(_,i)=>bar(i-150));
bars[149]=bar(-1,49840,50040,50020,150);
const market={now:t+4000,large:300000,coverage:15,active:4,oi:0,rate:0,balance:0,delta:-20000};
const frame=(m:Candle[])=>{const b=group(m,5);return {rule:stagedRules[0]!,b,s:b};};
const first=(large:number)=>observe(newStudy(),bars,frame(bars),[],{...market,large});
test('forward trial isolates five-minute rejection from the existing book and freezes the first snapshot',()=>{
 const trial=first(-5);
 assert.equal(trial.control.rows[0]!.side,1);
 assert.equal(trial.control.rows[0]!.rule.kind,'sweep');
 assert.equal(trial.filtered.rows.length,0);
 assert.equal(observe(trial,bars,frame(bars),[],market),trial);
 assert.equal(trial.control.rows[0]!.observed!.large,-5);
 assert.equal(trial.control.rows[0]!.observed!.at,market.now);
 assert.equal(first(0).filtered.rows.length,0);
 assert.equal(first(9).filtered.rows.length,1);
 assert.throws(()=>restore(trial.control));
 assert.equal(update({cursor:0,rows:[]},bars,[frame(bars)],[],market).rows.length,0);
});
test('short setup requires negative large-order flow, common coverage and a fresh observation',()=>{
 const short=bars.slice();
 short[149]=bar(-1,49960,50160,49980,150);
 const run=(m:typeof market)=>observe(newStudy(),short,frame(short),[],m);
 assert.equal(run(market).control.rows[0]!.side,-1);
 assert.equal(run(market).filtered.rows.length,0);
 assert.equal(run({...market,large:-5}).filtered.rows.length,1);
 assert.equal(run({...market,coverage:14}).control.rows.length,0);
 assert.equal(run({...market,now:t+55000}).control.rows.length,0);
});
test('joint restart verifies both accounts, their decision evidence and synchronized cursors',()=>{
 const trial=first(9);
 assert.deepEqual(readStudy(JSON.parse(JSON.stringify(trial))),trial);
 const r=trial.filtered.rows[0]!;
 for(const observed of [undefined,{at:t-MIN,large:9},{at:t+55000,large:9},{at:t+20,large:-9},{at:t+20,large:'10'}]){
   assert.throws(()=>readStudy({...trial,filtered:{...trial.filtered,rows:[{...r,observed}]}}));
 }
 assert.throws(()=>readStudy({...trial,started:t+MIN}));
 assert.throws(()=>readStudy({...trial,control:{...trial.control,cursor:t+MIN}}));
 assert.equal(sweep.staged,true);
});
test('recover only accepted entries, count a scaled position once and never alert on a study fill',()=>{
 const trial=first(9);
 const m=[...bars,bar(0),bar(1,50000,50080),bar(2,49990,50080),bar(3,49990,50080),bar(4,49990,50080),bar(5,49990,50900)];
 const done=observe(readStudy(trial),m,frame(m),[],{...market,now:t+6*MIN+4000});
 assert.equal(done.filtered.rows[0]!.state,'target');
 assert.equal(done.filtered.rows[0]!.ladder!.added.length,3);
 assert.deepEqual(done.control,done.filtered);
 assert.equal(done.filtered.account!.history!.length,1);
 assert.ok(done.filtered.account!.equity>1);
 const page=research([],t+6*MIN+4000,done);
 assert.match(page,/<details id="forward"><summary>大单能提高胜率吗/);
 assert.doesNotMatch(page,/前向模拟|独立账户/);
 assert.match(page,/大单确认/);
 assert.match(page,/1 \/ 1/);
 assert.doesNotMatch(page,/data-fill=/);
 assert.deepEqual(readStudy(done),done);
 const missed=observe(newStudy(),m,frame(m),[],{...market,now:t+6*MIN+4000});
 assert.equal(missed.control.rows.length,0);
});
