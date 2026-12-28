/** Closed-bar decisions. Only the hard bracket sees live minute highs/lows.
 * A one-minute delay leaves room to receive both completed market feeds.
 * A wick never loosens the bracket. Reactions are final once scheduled. */
import {size,initial,realize,suspended,policy,growth,growthBrake,type Sizing} from './risk.mts';
import type {Candle} from '../../shared/series.ts';
import { levelsOf } from '../../shared/profile.ts';
import { MIN } from './fast.mts';
import { returns, type Plan, type Funding } from './model.mts';

export interface Rule {
 staged?:true;
 cross?:true;
 swing?:true;
 range?:true;
 growth?:true;
 bybit?:true;
 extension?:true;
 restingLimit?:true;
 micro?:15|30|60;
 level?:'prior'|'middle'|'edge';
 tf:number; kind:'break'|'sweep'|'fade'|'node'; volume:number;
 flow:'split'|'aligned'|'none'|'strong'|'veto'; reward:number; exit:'react'|'protect'|'fixed'|'structure';
}
type Action='reverse'|'protect';
export type Regime='bull'|'bear'|'range';
interface Signal extends Plan {
 offset?:number;
 // Absent on 5m trades and pre-regime tickets. Freeze context through the exit.
 hour?:{regime:Regime;pattern:'node'|'reclaim'};
}
export interface Order extends Signal {
 // Both values are fractions of the account's initial capital. The opening
 // balance fixes lot sizes even if another trade settles before this one.
 wallet?:{slot:0|1;basis:number;before?:number};
 observed?:{at:number;large:number};
 ladder?:{max:number;added:number[];makers?:number[]};
 sizing:Sizing; rule:Rule; state:'pending'|'open'|'expired'|'target'|'stop'|'margin'|Action;
 filled:number; exit:number; end:number; net:number|null;
 peak:number; action:Action|null; execute:number;
}
const tick=(v:number)=>Math.round(v*10)/10;
// The reference market supplies the structure, the execution market the
// bracket. Freeze the spread on the last closed minute, never at fill time.
export function boundToVenue(p:Signal,rule:Rule,reference:number,close:number):Signal|null{
 if(!rule.bybit)return p;
 if(Math.abs(close/reference-1)>.002)return null;
 const offset=tick(close-reference);
 const entry=tick(p.entry+offset),stop=tick(p.stop+offset);
 const extend=rule.extension&&p.hour?.pattern==='node'&&p.hour.regime!==(p.side===1?'bear':'bull');
 const target=tick(tick(p.target+offset)+(extend?.5*(entry-stop):0));
 return {...p,offset,entry,stop,target};
}
const delta=(b:Candle)=>2*b[7]!-b[5];
/** Prior 24 closed hours, assigning each hour's volume to its typical
 * price. This is a coarse volume node, not an intrabar footprint. */
export function nodeContext(b:Candle[],s:Candle[],i:number){
 const bins=new Map<number,number>();
 let spot=0,perp=0,tr=0,recent=0,top=0,bottom=Infinity;
 for(let j=i-25;j<i-1;j++){
   const k=b[j]!,price=(k[2]+k[3]+k[4])/3;
   recent+=k[4];top=Math.max(top,k[2]);bottom=Math.min(bottom,k[3]);
   const row=Math.floor(price/50);
   bins.set(row,(bins.get(row)??0)+k[5]);
   if(j>=i-5){spot+=delta(s[j]!);perp+=delta(k);}
   if(j>=i-15){
     const prev=b[j-1]![4];
     tr+=Math.max(k[2],prev)-Math.min(k[3],prev);
   }
 }
 const profile=levelsOf(bins,50,.7);
 const atr=tr/14;
 // i-1 is the signal. Until 96 prior closes exist, run the range rule.
 let regime:Regime='range';
 if(i>=97){
   let slow=0;
   for(let j=i-97;j<i-1;j++)slow+=b[j]![4];
   const spread=recent/24-slow/96;
   if(spread>atr)regime='bull';
   if(spread< -atr)regime='bear';
 }
 return {poc:profile?.poc??null,spot,perp,atr,top,bottom,regime};
}
// The 500 USD swing floor stays between 0.6% and 1% of BTC. The separate
// range setup waits for an impulse to fail and uses its own ATR price gap.
export const minimumMove=(entry:number)=>Math.min(.01*entry,Math.max(500,.006*entry));
export const meetsDistance=(entry:number,target:number)=>Math.abs(target-entry)>=minimumMove(entry);
export function rangeWindow(slow:{b:Candle[];s:Candle[]}|undefined,time:number){
 if(!slow?.b.length)return false;
 const h=Math.floor((time-slow.b[0]![0])/(60*MIN));
 return h>=97&&h<=slow.b.length&&[1,2,3,4,5].every(n=>slow.s[h-n])&&
   nodeContext(slow.b,slow.s,h).regime==='range';
}
export function setup(r:Rule,b:Candle[],s:Candle[],i:number,slow?:{b:Candle[];s:Candle[]}):Signal|null {
 if(r.level)return divergence(r.level,b,s,i);
 const plan=signal(r,b,s,i);
 if(!plan||r.swing&&!meetsDistance(plan.entry,plan.target))return null;
 if(r.range&&!rangeWindow(slow,plan.time))return null;
 return plan;
}
// Yesterday's completed UTC range for a sweep, or the trailing 24h
// before the signal for a midpoint crossing or a break of the outer edge.
function divergence(level:NonNullable<Rule['level']>,b:Candle[],s:Candle[],i:number):Signal|null {
 const spot=s[i-1],bar=b[i-1]!;
 if(!spot||i<289)return null;
 const [t,o,h,l,c]=bar;
 const side=Math.sign(delta(spot));
 if(!side||side*delta(bar)>=0||h-l>=.035*c)return null;
 const end=i-1-(level==='prior'?Math.floor(t%86400000/(5*MIN)):0);
 if(end<288)return null;
 let top=0,bottom=Infinity,tr=0;
 for(let j=end-288;j<end;j++){
   top=Math.max(top,b[j]![2]);bottom=Math.min(bottom,b[j]![3]);
 }
 const mid=(top+bottom)/2,prev=b[i-2]![4];
 let goal:number;
 if(level==='prior'){
   if(side>0?!(l<bottom&&c>bottom&&c<mid&&c>(h+l)/2):!(h>top&&c<top&&c>mid&&c<(h+l)/2))return null;
   goal=mid;
 }else if(level==='middle'){
   if((prev-mid)*side>0||(c-mid)*side<=0)return null;
   goal=side>0?top:bottom;
 }else{
   if(side>0?!(l<=top&&c>top&&c>o):!(h>=bottom&&c<bottom&&c<o))return null;
   goal=c+side*(top-bottom)/2;
 }
 for(let j=i-15;j<i-1;j++){
   const p=b[j-1]![4];
   tr+=Math.max(p,b[j]![2])-Math.min(p,b[j]![3]);
 }
 const atr=tr/14,entry=tick(c-side*.25*atr);
 if(!atr||(goal-entry)*side<entry*.006)return null;
 return {time:t+5*MIN,side,entry,stop:tick(entry-side*Math.max(.007*entry,3*atr)),target:tick(goal)};
}
function signal(r:Rule,b:Candle[],s:Candle[],i:number):Signal|null {
 const [t,o,h,l,c,v]=b[i-1]!;
 if(r.kind==='node'){
   if(i<26||(h-l)/c>.04)return null;
   const {poc,spot,perp,atr,regime,top,bottom}=nodeContext(b,s,i);
   if(!poc||!atr||!v)return null;
   const prev=b[i-2]![4],flow=delta(b[i-1]!);
   const trend=regime==='bull'?1:regime==='bear'?-1:0;
   let side=prev<=poc&&c>poc?1:prev>=poc&&c<poc?-1:0;
   const node=side!==0&&flow*side>=0&&!(spot*side<0&&perp*side<0);
   if(node){
     if(trend&&flow*side/v>.15)return null;
   }else{
     // A failed break of the prior day's extreme must close back through
     // the level and beyond its candle midpoint, with the prevailing trend.
     side=h>top&&c<top&&c<(h+l)/2?-1:l<bottom&&c>bottom&&c>(h+l)/2?1:0;
     if(!side||side!==trend)return null;
   }
   const counter=side*trend<0;
   const entry=tick(c-side*(counter?.15:.25)*atr),risk=Math.max(.008*c,3*atr);
   const reward=!node?.8:counter?1.6:r.reward;
   return {time:t+r.tf*MIN,side,entry,stop:tick(entry-side*risk),target:tick(entry+side*risk*reward),
     hour:{regime,pattern:node?'node':'reclaim'}};
 }
 const floor=r.range?0:r.staged&&r.kind==='sweep'?.0035:r.tf===1?.004:r.tf===5?.007:r.tf===15?.009:.012;
 if(h-l<c*floor||h-l>=c*.035)return null;
 let high=0,low=Infinity,vol=0,atr=0,range=0;
 for(let j=i-21;j<i-1;j++){
   const k=b[j]!,p=b[j-1]![4];
   high=Math.max(high,k[2]);low=Math.min(low,k[3]);vol+=k[5];
   range+=(k[2]-k[3])/k[4];
   if(j>=i-15)atr+=Math.max(p,k[2])-Math.min(p,k[3]);
 }
 atr/=14;
 if(!atr||!vol||v*20<r.volume*vol)return null;
 const sweep=r.kind==='sweep';
 const impulse=sweep?(h>high&&c<high&&c<(h+l)/2?1:l<low&&c>low&&c>(h+l)/2?-1:0):
   c>high&&c>o?1:c<low&&c<o?-1:0;
 if(!impulse)return null;
 if(r.flow!=='none' && (delta(b[i-1]!)*impulse<=0 || delta(s[i-1]!)*impulse<=0))return null;
 const shock=r.staged&&r.tf===5&&(h-l)/c>=4*range/20;
 if(r.flow==='strong' && delta(b[i-1]!)*impulse/v<(shock?.20:.25))return null;
 if(r.flow==='split'){
   let perp=0,spot=0;
   for(let k=i-Math.max(4,60/r.tf);k<i;k++){perp+=delta(b[k]!);spot+=delta(s[k]!);}
   if(perp*spot>=0)return null;
 }
 const side=r.kind==='break'?impulse:-impulse;
 const entry=tick(r.kind==='fade'?o:side>0?h+.2*atr:l-.2*atr);
 if(r.range){
   if(i<73||h-l<3*atr||(impulse===1?o>=high:o<=low))return null;
   const gap=Math.max(.006*entry,3*atr);
   return {time:t+r.tf*MIN,side,entry,stop:tick(entry-side*3*gap),target:tick(entry+side*gap)};
 }
 const risk=Math.max(c*(r.tf===1?.006:.007),atr*(r.tf===1?6:3));
 return {time:t+r.tf*MIN,side,entry,stop:tick(entry-side*risk),target:tick(entry+side*risk*r.reward)};
}
// Fixed notional weights, never increasing the original stop budget.
// Only the next limit rests, starting the minute after the last fill.
export const addPrice=(p:Plan,n:number)=>tick(p.entry+(p.stop-p.entry)*n*.05);
export const addUntil=(r:Order)=>r.filled+2*r.rule.tf*MIN;
export const firstPct=(r:Order)=>r.rule.extension?70:55;
export const addPct=(r:Order)=>r.rule.extension?10:15;
const weight=(r:Order)=>firstPct(r)+addPct(r)*(r.ladder?.added.length??0);
export function average(r:Order){
 const count=r.ladder?.added.length??0;
 if(!count)return r.entry;
 let qty=firstPct(r)/r.entry;
 for(let i=1;i<=count;i++)qty+=addPct(r)/addPrice(r,i);
 return weight(r)/qty;
}
export const crossLeverage=5;
export function allocation(r:Order):Sizing{
 const {max}=r.ladder!;
 const exposure=max*(weight(r)/100);
 const leverage=r.rule.growth?growth.leverage:r.rule.cross?crossLeverage:Math.max(3,Math.ceil(max/.3));
 const p={...r,entry:average(r)},loss=-returns(p,p.stop);
 return {exposure,leverage,margin:exposure/leverage,risk:loss*exposure,
   rr:returns(p,p.target)/loss,throttle:r.sizing.throttle};
}
export function arm(p:Signal,rule:Rule,account=initial,config=policy):Order{
 const sizing=size(p,account,config,rule.staged);
 const r:Order={...p,rule,sizing,state:'pending',filled:0,exit:0,end:0,net:null,peak:p.entry,action:null,execute:0};
 if(rule.staged){
   const quiet=rule.tf===60&&Math.abs(p.entry-p.stop)<.018*p.entry;
   let max=sizing.exposure*(quiet?.5:1);
   if(rule.growth){
     sizing.throttle=growthBrake(account);
     const fraction=(rule.range||rule.level) ? .25 : quiet ? .5 : 1;
     max=Math.min(growth.cap,growth.risk/(-returns(p,p.stop)+.0005))*fraction;
     if(rule.bybit)max=Math.min(max,(rule.extension?.075:.05)/(Math.abs(p.stop/p.entry-1)+.0019));
     max*=sizing.throttle;
   }
   r.ladder=rule.extension?{max,added:[],makers:[]}:{max,added:[]};
   r.sizing=allocation(r);
 }
 return r;
}
export const active=(r:Order)=>r.state==='open'||r.state==='pending';
export const expires=(r:Order)=>r.time+(1+Math.max(3,r.rule.tf*2))*MIN;
export function pnl(r:Order,price:number,at:number,fees:Funding[]){
 // Opening and adding discounts depend on the corresponding lot only.
 // A resting target earns its discount at settlement, never while marked.
 const credit=r.rule.bybit&&r.rule.kind==='node'?.0005:0;
 if(r.ladder?.added.length){
   const added=r.ladder.added;
   let total=0;
   for(let i=0;i<=added.length;i++){
     const filled=i?added[i-1]!:r.filled;
     let cost=0;
     for(const f of fees)if(f.time>filled&&f.time<=at)cost+=f.cost;
     const discount=i&&r.ladder.makers?.includes(i)?.0005:0;
     total+=(i?addPct(r):firstPct(r))*(returns({...r,entry:i?addPrice(r,i):r.entry},price,cost)+discount);
   }
   return (total+firstPct(r)*credit)/weight(r);
 }
 let cost=0;
 for(const f of fees)if(f.time>r.filled&&f.time<=at)cost+=f.cost;
 return returns(r,price,cost)+credit;
}
export function step(r:Order,b:Candle,fees:Funding[],closed:boolean):Order{
 const [t,o,h,l,c]=b, {side,entry,stop,target}=r;
 if(!active(r)||t<r.time+MIN||t<r.filled)return r;
 if(r.state==='pending'){
   const limit=r.rule.kind==='node';
   // Post-only can reject the initial placement. A limit already on the
   // book keeps its original price and still needs a full 1 bp trade-through.
   const restingLimit=limit&&r.rule.restingLimit&&t>r.time+MIN;
   if(t>=expires(r)||!restingLimit&&(o-entry)*side*(limit?-1:1)>=0)return {...r,state:'expired',end:t};
   if(limit?(side>0?l-entry:entry-h)>-.0001*entry:side>0?h<entry:l>entry)return r;
   r={...r,state:'open',filled:t};
 }
 const resting=r.rule.extension&&t>r.filled&&(o-target)*side<0;
 function close(state:Order['state'],exit:number):Order{
   const credit=resting&&state==='target'?.0005*exit/average(r):0;
   return {...r,state,exit,end:t,net:pnl(r,exit,t,fees)+credit};
 }
 const hitStop=side>0?l<=stop:h>=stop;
 const threshold=resting?target*(1+side*.0001):target;
 const hitTarget=side>0?h>=threshold:l<=threshold;
 const ladder=r.ladder;
 // A simultaneous target cancels the unconfirmed add. A simultaneous
 // stop assumes the resting add filled, including on a gap through it.
 if(ladder&&!r.action&&ladder.added.length<3&&t>(ladder.added.at(-1)??r.filled)&&t<=addUntil(r)
    &&(o-target)*side<0&&(!hitTarget||hitStop)){
   const level=addPrice(r,ladder.added.length+1);
   if(((side>0?l:h)-level)*side<=-.0001*level){
     const next={...ladder,added:[...ladder.added,t]};
     if(ladder.makers&&(o-level)*side>=level*.0001)next.makers=[...ladder.makers,next.added.length];
     r={...r,ladder:next};
     r.sizing=allocation(r);
   }
 }
 if((o-stop)*side<=0)return close('stop',o);
 if(t>r.filled&&(o-target)*side>=0)return close('target',target);
 if(r.action&&t>=r.execute)return close(r.action,o);
 if(hitStop)return close('stop',stop);
 if(t===r.filled?closed&&(c-target)*side>=0:hitTarget)return close('target',target);
 return r;
}
export const protection=(rule:Rule)=>rule.kind==='node'?{start:.7,giveback:.25}:{start:rule.exit==='structure'?.85:.75,giveback:.35};
export function confirm(r:Order,b:Candle[],s:Candle[],i:number):Order {
 if(r.state!=='open'||r.action||r.rule.exit==='fixed')return r;
 const last=b[i-1]!,prev=b[i-2]!;
 if(prev[0]<r.filled)return r;
 const d=r.side, price=last[4],risk=Math.abs(r.entry-r.stop);
 let vol=0,pv=0;
 for(let j=i-10;j<i-2;j++){
   const k=b[j]!;
   pv+=(k[2]+k[3]+k[4])*k[5]/3;vol+=k[5];
 }
 if(!vol)return r;
 const peak=(price-r.peak)*d>0?price:r.peak;
 const against=(delta(last)+delta(prev))*d<0 && (delta(s[i-1]!)+delta(s[i-2]!))*d<0;
 const structural=r.rule.exit==='structure';
 const {start,giveback}=protection(r.rule);
 const protect=(peak-r.entry)*d>=start*risk && (peak-price)*d>=giveback*risk &&
   (price-prev[4])*d<0 && (price-r.entry)*d>0;
 const reverse=(r.rule.exit==='react'||structural) && (price-pv/vol)*d<0 && (prev[4]-pv/vol)*d<0 &&
   (structural?Math.max((price-r.entry)*d,(prev[4]-r.entry)*d)<=-.7*risk:(price-r.entry)*d<=-.35*risk);
 const action=against?(protect?'protect':reverse?'reverse':null):null;
 return {...r,peak,action,execute:action?last[0]+(r.rule.tf+1)*MIN:0};
}

export const cooldown=(tf:number)=>Math.max(15,tf*2)*MIN;
/** Same priority and lock as the live book. Settled minutes only, no
 * reconstruction of transient depth, funding-rate or OI entry filters. */
export function simulateBook(frames:{rule:Rule;b:Candle[];s:Candle[]}[],minutes:Candle[],fees:Funding[],config=policy){
 let account=initial;
 const rows:Order[]=[];
 const stride=Math.min(...frames.map(f=>f.rule.tf))*MIN;
 const slow=frames.find(f=>f.rule.tf===60);
 const start=minutes[0]![0],last=minutes.at(-1)![0]+MIN;
 let free=0;
 for(let time=Math.ceil(start/stride)*stride;time<=last;time+=stride){
   if(time<free)continue;
   for(const {rule,b,s} of frames){
     const tf=rule.tf*MIN;
     if(time%tf||!b.length)continue;
     const i=(time-b[0]![0])/tf;
     if(i<Math.max(22,60/rule.tf)||i>b.length)continue;
     if(!s[i-1]||rule.kind==='node'&&!rule.level&&(i<26||!s[i-2]||!s[i-3]||!s[i-4]||!s[i-5]))continue;
     const raw=setup(rule,b,s,i,slow);
     if(!raw||rule.bybit&&time===start)continue;
     const plan=rule.bybit?boundToVenue(raw,rule,b[i-1]![4],minutes[(time-start)/MIN-1]![4]):raw;
     if(!plan)continue;
     if(suspended(rows,time,rule.growth?growth.pause:undefined))break;
     let r=arm(plan,rule,account,config);
     for(let k=(time-start)/MIN+1;k<minutes.length;k++){
       const m=minutes[k]!;
       r=step(r,m,fees,true);
       if(!active(r))break;
       const end=m[0]+MIN;
       if(end%tf===0){
         const j=(end-b[0]![0])/tf;
         if(s[j-1]&&s[j-2])r=confirm(r,b,s,j);
       }
     }
     if(r.state!=='expired')rows.push(r);
     if(active(r))return rows;
     account=realize(account,r.sizing,r.net);
     free=r.end+MIN+(r.filled?cooldown(rule.tf):0);
     break;
   }
 }
 return rows;
}
export function simulate(rule:Rule,b:Candle[],s:Candle[],minutes:Candle[],fees:Funding[]){
 return simulateBook([{rule,b,s}],minutes,fees);
}
export function cadence(rows:Order[],days:number){
 const fills=rows.filter(r=>r.filled>0);
 const gaps=fills.slice(1).map((r,i)=>(r.filled-fills[i]!.filled)/(60*MIN));
 return {count:fills.length,meanDays:fills.length?days/fills.length:null,
   maxHours:gaps.length?Math.max(...gaps):null,
   within48:gaps.length?gaps.filter(h=>h<=48).length/gaps.length:null};
}
