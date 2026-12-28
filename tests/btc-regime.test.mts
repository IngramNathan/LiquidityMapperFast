import {test} from 'node:test';
import assert from 'node:assert/strict';
import {arm,setup,step,simulateBook} from '../src/server/strategy/adaptive.mts';
import {candidates,restore,update} from '../src/server/strategy/positions.mts';
import {dashboard} from '../src/server/strategy/adaptive-view.mts';
import {group,MIN} from '../src/server/strategy/fast.mts';
import type {Candle} from '../src/shared/series.ts';

const rule=candidates[1]!,H=60*MIN;
function bars(before:number, buy=55){
 const b:Candle[]=Array.from({length:96},(_,i)=>{
  const c=i<72?before:50000;
  return [i*H,c,c+100,c-100,c,100,60,50];
 });
 b.push([96*H,50000,50200,49950,50100,100,60,buy]);
 return b;
}
test('only the prior 96 closes choose the market. A countertrend cross has its own pullback and target',()=>{
 const up=bars(49000),down=bars(51000),flat=bars(50000);
 const plans=[up,down,flat].map(b=>setup(rule,b,b,97)!);
 assert.deepEqual(plans.map(p=>p.hour?.regime),['bull','bear','range']);
 assert.deepEqual(plans.map(p=>p.entry),[50050,50070,50050]);
 assert.deepEqual(plans.map(p=>p.target),[50770,51030,50770]);
 down.push([97*H,50100,60000,42000,59000,5000,60,4000]);
 assert.deepEqual(setup(rule,down,down,97),plans[1]);
 const open=step(arm(plans[1]!,rule),[97*H+MIN,50100,50200,50000,50100,1,1,.5],[],true);
 const j={rows:[open],cursor:97*H+2*MIN,account:{equity:1,peak:1}};
 assert.deepEqual(restore(JSON.parse(JSON.stringify(j))).rows[0]?.hour,plans[1]!.hour);
 assert.throws(()=>restore({...j,rows:[{...open,hour:{regime:'invalid',pattern:'node'}}]}));
});
test('extreme taker flow in a trend does not chase the node, and a sweep needs a close back inside',()=>{
 const up=bars(49000,60);
 assert.equal(setup(rule,up,up,97),null);
 up[96]=[96*H,50000,50100,49700,50000,100,60,30];
 const long=setup(rule,up,up,97)!;
 assert.deepEqual(long.hour,{regime:'bull',pattern:'reclaim'});
 assert.equal(long.side,1);
 assert.equal(long.target-long.entry,480);
 up[96]![4]=49800;
 assert.equal(setup(rule,up,up,97),null);
 const flat=bars(50000);
 flat[96]=[96*H,50000,50100,49700,50000,100,60,30];
 assert.equal(setup(rule,flat,flat,97),null);
});
test('bearish high rejection is a short, the locked strategy stays visible on the card',()=>{
 const b=bars(51000);
 b[96]=[96*H,50000,50300,49900,50000,100,60,65];
 const p=setup(rule,b,b,97)!;
 assert.equal(p.side,-1);
 assert.equal(p.entry-p.target,480);
 const market={now:p.time+3000,mid:50000,coverage:15,active:4,oi:0,balance:0,rate:0,delta:0,large:0,minute:[p.time,50000,50010,49990,50000,5,1,3] as Candle};
 const view=dashboard([arm(p,rule)],market,[],[{rule,b,s:b}]);
 for(const word of ['偏空','扫高回落','0.8R'])assert.ok(view.includes(word),word);
});
test('trend reclaim matches in live recovery and minute replay',()=>{
 const b=bars(49000);
 b[96]=[96*H,50000,50100,49700,50000,100,60,30];
 b[72]![7]=40; // Veto the earlier crossing at the step between the two price levels.
 const minutes:Candle[]=b.flatMap(k=>Array.from({length:60},(_,i):Candle=>[k[0]+i*MIN,k[1],k[2],k[3],k[4],100,1,k[7]!]));
 minutes.push([97*H,50000,50020,49990,50000,10,1,4],[97*H+MIN,50000,50000,49900,49950,10,1,4],[97*H+2*MIN,49950,50600,49900,50500,10,1,5]);
 const f=group(minutes,60),frames=[{rule,b:f,s:f}];
 const market={coverage:15,active:4,oi:0,balance:0,rate:0,delta:0,large:0};
 const j=update(restore({cursor:0,rows:[]}),minutes.slice(0,-3),frames,[],{...market,now:97*H+3000});
 const next=update(restore(JSON.parse(JSON.stringify(j))),minutes,frames,[],{...market,now:97*H+3*MIN+3000});
 assert.equal(next.rows[0]?.state,'target');
 assert.deepEqual(next.rows,simulateBook(frames,minutes,[]));
});
