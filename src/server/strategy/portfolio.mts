/** Shared cross-margin paper wallet. Orders reserve their full ladder. The
 * bidirectional stress check always marks both legs at the same price. */
import type {Candle} from '../../shared/series.ts';
import {arm,allocation,average,pnl,step,active,confirm,setup,boundToVenue,nodeContext,cooldown,type Order,type Rule} from './adaptive.mts';
import {growth,realize,initial,type Account} from './risk.mts';
import {day,blocked,JournalError,type Frame,type Journal,type update} from './positions.mts';
import {MIN,group} from './fast.mts';
import type {Range} from './cross.mts';
import type {Funding} from './model.mts';

const riskAtStop=(r:Order)=>Math.abs(r.stop/r.entry-1)+.0019;
export function remainingBudget(account:Account,live:Order[]){
 let size=growth.cap,risk=.075;
 for(const other of live){
   if(!other.wallet)return {size:0,risk:0};
   const used=other.ladder!.max*other.wallet.basis/account.equity;
   size-=used;risk-=used*riskAtStop(other);
 }
 return {size,risk};
}
export function reserve(plan:Parameters<typeof arm>[0],rule:Rule,slot:0|1,account:Account,live:Order[]){
 if(live.some(r=>r.wallet?.slot===slot))return null;
 const r=arm(plan,rule,account);
 const {size,risk}=remainingBudget(account,live);
 const max=Math.min(size,risk/riskAtStop(r),r.ladder!.max);
 if(max<.05)return null;
 r.wallet={slot,basis:account.equity};
 r.ladder!.max=max;
 r.sizing=allocation(r);
 return r;
}
export function accountReturn(r:Order){
 return r.net===null?null:r.net*r.sizing.exposure*(r.wallet?r.wallet.basis/r.wallet.before!:1);
}
const tick=(v:number)=>Math.round(v*10)/10;
/** Aggregate only closed 5m bars. The first three rules need spot flow to
 * confirm a crossing that perpetual flow opposes. The neutral 30m variant
 * uses the existing hourly node test on shorter bars with a nearer target. */
export function smallPlan(rule:Rule,b:Candle[],s:Candle[],i:number){
 const tf=rule.micro!,n=tf/5;
 if(i<n*97)return null;
 const time=b[i-1]![0]+5*MIN;
 if(time%(tf*MIN))return null;
 for(let j=i-5*n;j<i;j++)if(!s[j])return null;
 const bars=group(b.slice(i-97*n,i),n);
 // nodeContext reads the previous four spot intervals and the current one.
 const cash=Array<Candle>(92).concat(group(s.slice(i-5*n,i),n));
 const [,,h,l,c,v]=bars[96]!,last=cash[96]!,prev=bars[95]![4];
 if(!v||h-l>=.035*c)return null;
 const {poc,spot,perp,atr,regime}=nodeContext(bars,cash,97);
 if(!poc||!atr)return null;
 const side=prev<=poc&&c>poc?1:prev>=poc&&c<poc?-1:0;
 if(!side)return null;
 const flow=(2*bars[96]![7]!-v)*side;
 if(rule.flow==='split'){
   if(flow>=0||side*(2*last[7]!-last[5])<=0)return null;
 }else if(regime!=='range'||flow<0||spot*side<0&&perp*side<0)return null;
 const risk=Math.max(.005*c,3*atr);
 const entry=tick(c-side*.25*atr),stop=tick(entry-side*risk),target=tick(entry+side*risk);
 return {time,side,entry,stop,target};
}
export function settleMinute(live:Order[],b:Candle,fees:Funding[],initial:Account,marks:Range|undefined,closed=true){
 const rows=live.map(r=>step(r,b,fees,closed));
 const exposure=(r:Order)=>r.wallet!.basis*r.sizing.exposure;
 const filled=rows.filter(r=>r.filled);
 if(filled.length){
   if(!marks)throw Error('Missing cross mark minute');
   const at=(price:number)=>filled.reduce((sum,r)=>sum+exposure(r)*(pnl(r,price,b[0],fees)-.01*price/average(r)),initial.equity);
   const low=at(marks.low),high=at(marks.high);
   if(Math.min(low,high)<=0){
     const exit=low<high?Math.min(marks.low,b[3]):Math.max(marks.high,b[2]);
     const total=filled.reduce((sum,r)=>sum+exposure(r)*pnl(r,exit,b[0],fees),0);
     const scale=total<=-initial.equity?initial.equity/-total:1;
     const settled=rows.map((r):Order=>!r.filled?{...r,state:'expired',end:b[0]}:{
       ...r,state:'margin',exit,end:b[0],action:null,execute:0,net:pnl(r,exit,b[0],fees)*scale,
       wallet:{...r.wallet!,before:initial.equity}
     });
     return {rows:settled,account:{...initial,equity:Math.max(0,initial.equity+total)}};
   }
 }
 let account=initial;
 for(const [i,r] of rows.entries()){
   if(r.net===null)continue;
   rows[i]={...r,wallet:{...r.wallet!,before:account.equity}};
   account=realize(account,{...r.sizing,exposure:exposure(r)/account.equity},r.net);
 }
 return {rows,account};
}

type Market=Parameters<typeof update>[4];
function advance(live:Order[],bar:Candle,frames:Frame[],fees:Funding[],account:Account,marks:Range|undefined){
 const result=settleMinute(live,bar,fees,account,marks);
 const at=bar[0]+MIN;
 result.rows=result.rows.map(r=>{
   const tf=r.rule.tf*MIN;
   if(r.state!=='open'||at%tf)return r;
   const {b,s}=frames.find(f=>f.rule.tf===r.rule.tf)!;
   const i=(at-b[0]![0])/tf;
   if(i<10)throw new JournalError('Missing recovery candles');
   return s[i-1]&&s[i-2]?confirm(r,b,s,i):r;
 });
 return result;
}
export const unlockAt=(r:Order)=>r.end+MIN+(r.filled?cooldown(r.rule.tf):0);
function offer(at:number,price:number,frames:Frame[],live:Order[],free:number[],account:Account,market?:Market){
 if(live.some(r=>r.time===at))return;
 for(const {rule,b,s} of frames){
   const slot=rule.micro?1:0,tf=rule.tf*MIN;
   if(at%tf||at<free[slot]!||live.some(r=>r.wallet!.slot===slot)||!b.length)continue;
   const i=(at-b[0]![0])/tf;
   if(i<Math.max(22,60/rule.tf)||i>b.length||!s[i-1]||
      rule.tf===60&&(i<26||!s[i-2]||!s[i-3]||!s[i-4]||!s[i-5]))continue;
   const raw=rule.micro?smallPlan(rule,b,s,i):setup(rule,b,s,i,frames.find(f=>f.rule.tf===60));
   if(!raw||raw.time!==at)continue;
   const plan=boundToVenue(raw,rule,b[i-1]![4],price);
   if(!plan||market&&(market.balance*plan.side<-.6||market.rate*plan.side>.0005))continue;
   if(rule.micro&&rule.flow==='veto')plan.target=tick(plan.entry+plan.side*Math.max(.004*plan.entry,Math.abs(plan.target-plan.entry)/3));
   const order=reserve(plan,rule,slot,account,live);
   if(order)return order;
 }
}
export function updatePortfolio(j:Journal,bars:Candle[],frames:Frame[],fees:Funding[],market:Market):Journal{
 const end=bars.at(-1)![0]+MIN;
 if(j.cursor>end)throw new JournalError('Journal ahead of candles');
 const retry=j.cursor===end;
 let account=j.account??initial;
 if(!account.equity)return j;
 const rows=retry?j.rows:j.rows.filter(r=>active(r)||r.end>end-90*day);
 let live=rows.filter(active);
 if(live.length&&!retry){
   if(j.cursor<bars[0]![0])throw new JournalError('Missing recovery candles');
   for(let i=(j.cursor-bars[0]![0])/MIN;i<bars.length&&live.length;i++){
     const bar=bars[i]!;
     const result=advance(live,bar,frames,fees,account,market.marks?.get(bar[0]));
     for(const [k,r] of live.entries())rows[rows.indexOf(r)]=result.rows[k]!;
     live=result.rows.filter(active);
     account=result.account;
   }
 }
 const settled=retry?j:{cursor:end,rows,account};
 if(!account.equity||end%(5*MIN)||live.length===2||market.now<end||market.now>=end+MIN-5000||blocked(rows,market,true))return settled;
 const free=[0,0];
 for(const r of rows)if(r.end)free[r.wallet?.slot??0]=unlockAt(r);
 const order=offer(end,bars.at(-1)![4],frames,live,free,account,market);
 return order?{cursor:end,rows:[...rows,order],account}:settled;
}
/** Use settled mark minutes for cross-margin stress. Historical order book
 * entry filters are unavailable. Only fees since the oldest fill can matter. */
export function replayPortfolio(frames:Frame[],minutes:Candle[],fees:Funding[],marks:Pick<Map<number,Range>,'get'>){
 let account=initial,live:Order[]=[];
 const rows:Order[]=[],free=[0,0];
 const recent:Order[]=[];
 let feeStart=0,feeEnd=0,paid:Funding[]=[];
 for(const bar of minutes){
   if(live.length){
     if(feeEnd<fees.length&&fees[feeEnd]!.time<=bar[0]){
       while(feeEnd<fees.length&&fees[feeEnd]!.time<=bar[0])feeEnd++;
       while(feeStart<feeEnd&&fees[feeStart]!.time<=live[0]!.time)feeStart++;
       paid=fees.slice(feeStart,feeEnd);
     }
     const next=advance(live,bar,frames,paid,account,marks.get(bar[0]));
     account=next.account;
     live=next.rows.filter(active);
     for(const r of next.rows)if(r.end){
       free[r.wallet!.slot]=unlockAt(r);
       if(r.filled){rows.push(r);recent.push(r);}
     }
   }
   const at=bar[0]+MIN;
   if(at%(5*MIN)||live.length===2||!account.equity)continue;
   while(recent.length&&recent[0]!.end<=at-day)recent.shift();
   if(recent.reduce((n,r)=>n*(1+accountReturn(r)!),1)<=1-growth.pause)continue;
   const r=offer(at,bar[4],frames,live,free,account);
   if(r)live.push(r);
 }
 return [...rows,...live.filter(r=>r.filled)].sort((a,b)=>a.filled-b.filled);
}
