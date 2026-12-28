import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../src/shared/series.ts';
import { MIN, group, signal, execute, type Mode, validateMinutes } from '../src/server/strategy/fast.mts';

const bar = (i:number, l=99, h=101, c=100):Candle => [i*MIN,100,h,l,c,20,1,12];
const mode:Mode = {tf:1, kind:'break', volume:2, width:1, reward:1.5, hold:30};
test('only complete UTC buckets, missing or invalid observations rejected',()=>{
 const bars=Array.from({length:12},(_,i)=>bar(i+2));
 validateMinutes(bars,2*MIN,14*MIN);
 assert.deepEqual(group(bars,5),[[5*MIN,100,101,99,100,100,5,60]]);
 assert.throws(()=>validateMinutes(bars.slice(1),2*MIN,14*MIN));
 bars[2]![7]=30;
 assert.throws(()=>validateMinutes(bars,2*MIN,14*MIN));
});
test('breakout requires matching spot and futures, only reads past the close up to the requested index',()=>{
 const bars=Array.from({length:75},(_,i)=>bar(i));
 bars[69]=[69*MIN,100,103,100,102,100,1,75];
 const cash=bars.map(b=>[...b] as Candle);
 assert.equal(signal(mode,bars,cash,70).plan,null);
 for(let i=10;i<69;i++) cash[i]![7]=5;
 const a=signal(mode,bars,cash,70);
 assert.equal(a.plan?.side,1);
 assert.equal(a.plan?.time,70*MIN);
 assert.deepEqual(a,signal(mode,bars.slice(0,70),cash.slice(0,70),70));
 cash[69]![7]=1;
 assert.equal(signal(mode,bars,cash,70).plan,null);
});
const p={time:0,side:1,entry:101,stop:99,target:104};
test('no backdated fill, gap stop and conservative same-minute execution',()=>{
 assert.equal(execute(mode,p,[bar(0,96,104),bar(1,99,100)],[],2*MIN).state,'pending');
 assert.equal(execute(mode,p,[bar(0),bar(1,100,105)],[],2*MIN).state,'open');
 assert.equal(execute(mode,p,[bar(0),bar(1,96,105)],[],2*MIN).state,'stop');
 const gap=bar(2,94,100);gap[1]=95;
 assert.equal(execute(mode,p,[bar(0),bar(1,100),gap],[],3*MIN).exit,95);
});
test('cancel unfilled, book funding after fill only, close at deadline',()=>{
 const m={...mode,hold:4};
 assert.equal(execute(m,p,Array.from({length:5},(_,i)=>bar(i,100,100)),[],5*MIN).state,'expired');
 const r=execute(m,p,Array.from({length:4},(_,i)=>bar(i,100)),[{time:MIN,cost:10},{time:2*MIN,cost:.1}],4*MIN);
 assert.equal(r.state,'timeout');
 assert.ok(r.net!>-.013 && r.net!<-.012);
});

import { forward, tickets, type Study, type Ticket } from '../src/server/strategy/intraday.mts';
import { serverPath } from '../src/app/quiet.ts';
test('the dashboard mount keeps the mapper API and socket under the same site prefix',()=>{
 assert.equal(serverPath('/api/v2/ws','/btc/map/'),'/btc/map/api/v2/ws');
 assert.equal(serverPath('/api/v2/state','/btc/map/index.html'),'/btc/map/api/v2/state');
 assert.equal(serverPath('/api/v2/state','/'),'/api/v2/state');
});
test('a false upward breakout sells back through the open, and a gap never gets a fictitious entry',()=>{
 const m:Mode={...mode,tf:15,kind:'fade',volume:4};
 const bars=Array.from({length:30},(_,i)=>bar(i*15));
 bars[29]=[435*MIN,100,103,100,102,100,1,75];
 const short=signal(m,bars,bars,30).plan!;
 assert.equal(short.side,-1);
 assert.equal(short.entry,100);
 assert.equal(execute(m,short,[bar(451)],[],452*MIN).state,'expired');
 const fill=bar(451,99,101);fill[1]=101;
 assert.equal(execute(m,short,[fill,bar(452,95,101)],[],453*MIN).state,'target');
});
test('a live ticket locks once, survives reload, ignores pre-entry moves and rejects late or blocked snapshots',()=>{
 const bars=Array.from({length:70},(_,i)=>bar(i));
 const time=70*MIN;
 const plan={...p,time};
 const s:Study={m:mode,chart:bars,a:{...signal(mode,bars,bars,70),plan,side:1},
   trades:Array.from({length:20},()=>({...p,net:.01,end:MIN,state:'target'}))};
 const data={bars,cash:bars,end:time,studies:[s,s]};
 const live={now:time+8000,current:bar(60),minute:bar(70,95,106),oi:0,rate:0,balance:0,mid:100,delta:10,large:1,total:20,poc:100,liquidations:{long:0,short:0},venues:[],active:6,coverage:15};
 assert.deepEqual(forward(data,{...live,now:time+56000},[],[]),[]);
 assert.deepEqual(forward(data,{...live,large:-5},[],[]),[]);
 const log:Ticket[]=[];
 assert.equal(forward(data,live,[],log)[0]!.state,'pending');
 const restored=tickets(JSON.parse(JSON.stringify(log)));
 assert.equal(forward(data,live,[],restored).length,1);
 assert.throws(()=>tickets([{...log[0],target:90}]));
 const future={...data,bars:[...bars,live.minute],end:time+MIN};
 const rows=forward(future,{...live,now:live.now+MIN,minute:bar(71,100,102)},[],restored);
 assert.equal(rows[0]!.state,'open');
 assert.equal(rows[0]!.filled,time+MIN);
});
