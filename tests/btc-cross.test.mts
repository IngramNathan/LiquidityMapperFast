import {test} from 'node:test';
import assert from 'node:assert/strict';
import {arm,average,pnl,step} from '../src/server/strategy/adaptive.mts';
import {crossRules,stagedRules,restore,update} from '../src/server/strategy/positions.mts';
import {crossFunds,crossStep,marksBetween} from '../src/server/strategy/cross.mts';
import {dashboard} from '../src/server/strategy/adaptive-view.mts';
import {MIN,group} from '../src/server/strategy/fast.mts';
import type {Candle} from '../src/shared/series.ts';

const t=1800000000000;
const account={equity:1,peak:1,history:Array<number>(40).fill(.01)};
const bar=(i:number):Candle=>[t+i*MIN,49990,50050,49900,50000,100,1,55];
const p={time:t,entry:50000,stop:49500,target:51000,side:1};
const frame=(bars:Candle[])=>crossRules.map(rule=>{const b=group(bars,rule.tf);return {rule,b,s:b};});
const market={now:t+5*MIN+5000,coverage:15,active:4,delta:0,large:0,balance:0,rate:0,oi:0,mid:50000,mark:50001,minute:bar(5)};
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-10);
function opened(){
 let r=arm(p,crossRules[0]!,account);
 for(let i=1;i<=4;i++)r=crossStep(r,bar(i),[],true,{low:49950,high:50050});
 return r;
}
test('cross starter and three additions use the same wallet, never reapply leverage to PnL',()=>{
 const a=arm(p,crossRules[0]!);
 const b=arm(p,stagedRules[0]!);
 assert.equal(a.sizing.leverage,5);
 assert.equal(b.sizing.leverage,3);
 near(a.sizing.exposure,b.sizing.exposure);
 near(a.sizing.margin*5,a.sizing.exposure);
 const r=opened();
 assert.equal(r.ladder!.added.length,3);
 assert.equal(r.sizing.leverage,5);
 const fees=[{time:t+3*MIN,cost:12}];
 const x=crossFunds(r,49000,t+5*MIN,fees);
 near(x.equity,1+r.sizing.exposure*pnl(r,49000,t+5*MIN,fees));
 near(x.required,.01*r.sizing.exposure*49000/average(r));
 assert.ok(x.equity>x.required);
 near(crossFunds(r,average(r),t+5*MIN,[]).equity,1-r.sizing.exposure*.0014);
});
test('cross stress exit uses the mark, records a single loss and bars trading after exhaustion',()=>{
 const r=opened();
 const old=step(arm(p,stagedRules[0]!,account),bar(1),[],true);
 assert.equal(crossStep(old,bar(2),[],true,{low:100,high:51000}).state,'open');
 const bars=Array.from({length:1566},(_,i)=>bar(i-1560));
 const j=restore({cursor:t+5*MIN,rows:[r],account});
 const m={...market,now:t+6*MIN+1000};
 assert.throws(()=>update(j,bars,frame(bars),[],m),/mark/i);
 const marks=new Map([[t+5*MIN,{low:100,high:51000}]]);
 const next=update(j,bars,frame(bars),[],{...m,marks});
 assert.equal(next.rows[0]!.state,'margin');
 assert.equal(next.account!.equity,0);
 assert.deepEqual(restore(JSON.parse(JSON.stringify(next))),next);
 assert.equal(update(next,bars,frame(bars),[],m),next);
 assert.throws(()=>restore({rows:[],account:{equity:0,peak:1},cursor:0}));
});
test('legacy closed margin is preserved, cross risk is visible on pending, live and closed cards',()=>{
 const before=arm(p,stagedRules[0]!);
 const previous=step(step(before,bar(1),[],true),[t+2*MIN,50000,50050,49000,49000,100,1,50],[],true);
 const r=opened();
 const bars=Array.from({length:1565},(_,i)=>bar(i-1560));
 const rows=[previous,r];
 assert.equal(restore({rows,account,cursor:t+5*MIN}).rows[0]!.sizing.leverage,3);
 assert.throws(()=>restore({rows:[{...r,sizing:{...r.sizing,leverage:10}}],account,cursor:t+5*MIN}));
 const html=dashboard(rows,market,[],frame(bars),account);
 for(const term of ['全仓 5×','逐仓 3×','持仓金额','标记价','初始保证金','账户权益'])assert.ok(html.includes(term),term);
 assert.match(dashboard([],market,[],frame(bars),account),/全仓 5×/);
 assert.match(dashboard([arm({...p,time:market.minute[0]},crossRules[0]!)],market,[],frame(bars),account),/全仓 5×/);
});
test('mark bars require all minutes of the requested interval and positive prices',async()=>{
 const row=[t,'50000','50100','49900','50000'];
 const valid=await marksBetween(t,t+MIN,async()=>[row]);
 assert.deepEqual(valid.get(t),{high:50100,low:49900});
 for(const rows of [[],[[t,'50000','49000','51000','50000']],[[t+MIN,1,1,1,1]],[[t,1,100,0,2]],
    [[t,'50000','50100',true,'50000']],[[t,'50000',['50100'],'49900','50000']]])
   await assert.rejects(marksBetween(t,t+MIN,async()=>rows));
});
