/** Independent paper positions only. Observe settled seconds up to T-2s,
 * enter on a recorded Binance second starting after T. Stops, targets, side
 * and deadlines are frozen. All simulated P&L includes 7 bp per side. */
import {returns,type Funding} from './model.mts';
import type {Candle} from '../../shared/series.ts';
import type {FlowFrame} from '../../shared/flow.ts';
const second=1000,minute=60000,hour=60*minute,day=24*hour;
export const lanes={
 burst:{group:'秒级',name:'跨所放量',hold:40*second,rr:2.4,weight:.001},
 lead:{group:'秒级',name:'现货领涨领跌',hold:80*second,rr:2.2,weight:.001},
 absorb:{group:'秒级',name:'成交吸收反转',hold:110*second,rr:2,weight:.001},
 pivot:{group:'短线',name:'密集区突破',hold:15*minute,rr:1.8,weight:.05},
 drift:{group:'短线',name:'量价延续',hold:hour,rr:2,weight:.05},
 pull:{group:'短线',name:'均价回踩',hold:2*hour,rr:2,weight:.05},
 swing:{group:'长线',name:'四小时顺势',hold:4*hour,rr:1.8,weight:.1},
 day:{group:'长线',name:'日内趋势',hold:day,rr:2,weight:.1},
 week:{group:'长线',name:'周线波段',hold:7*day,rr:2.5,weight:.1}
} as const;
export type Lane=keyof typeof lanes;
export interface Idea {id:Lane;side:number;risk:number}
export interface Price {at:number;value:number}
export interface Trade extends Idea{
 at:number;state:'pending'|'open'|'expired'|'gap'|'stop'|'target'|'timeout';
 entry:number;filled:number;stop:number;target:number;deadline:number;
 end:number;exit:number;net:number|null;
}
export const liveTrade=(r:Trade)=>r.state==='open'||r.state==='pending';
export function inspectBook(raw:unknown):Trade[]{
 if(!Array.isArray(raw)||raw.some(t=>!t || !Object.hasOwn(lanes,t.id) ||
   ![1,-1].includes(t.side) || !['pending','open','expired','gap','stop','target','timeout'].includes(t.state) ||
   ![t.at,t.risk,t.entry,t.stop,t.target,t.filled,t.deadline,t.end,t.exit].every(Number.isFinite) ||
   t.risk<=0 || t.risk>=1 || t.net!==null&&!Number.isFinite(t.net) ||
   (t.filled && (t.entry<=0 || t.stop<=0 || t.target<=0 || (t.entry-t.stop)*t.side<=0 || (t.target-t.entry)*t.side<=0))))
   throw new Error('Invalid position journal');
 return raw;
}
const tick=(p:number)=>Math.round(p*10)/10;
export function netAt(t:Trade,price:number,at:number,fees:Funding[]){
 let cost=0;
 for(const f of fees)if(f.time>t.filled && f.time<=at)cost+=f.cost;
 return returns({...t,time:t.filled},price,cost);
}
export const cooldown={'秒级':90*second,'短线':15*minute,'长线':4*hour};
export function lossLimit(book:Trade[],now:number){
 return book.reduce((v,t)=>v+(t.end>now-day?(t.net??0)*lanes[t.id].weight:0),0)<=-.01;
}
export function advance(book:Trade[],now:number,prices:Price[],ideas:Idea[],fees:Funding[]):Trade[]{
 const next=book.filter(t=>liveTrade(t)||t.end>now-day).map(t=>{
   if(!liveTrade(t))return t;
   const lane=lanes[t.id];
   let r=t;
   for(const {at,value} of prices){
     if(at<=r.at || at<=r.filled || at>now-3000)continue;
     if(r.state==='pending'){
       if(at>r.at+8000)break;
       const risk=value*r.risk;
       r={...r,state:'open',entry:value,filled:at,stop:tick(value-r.side*risk),target:tick(value+r.side*risk*lane.rr),deadline:at+lane.hold};
       continue;
     }
     const state=(value-r.stop)*r.side<=0?'stop':(value-r.target)*r.side>=0?'target':at>=r.deadline?'timeout':null;
     if(!state)continue;
     if(at>r.deadline+30000)return {...r,state:'gap' as const,end:at};
     const exit=state==='target'?r.target:value;
     return {...r,state,exit,end:at,net:netAt(r,exit,at,fees)} as Trade;
   }
   if(r.state==='pending' && now>=r.at+11000)return {...r,state:'expired' as const,end:now};
   return r;
 });
 if(!ideas.length || lossLimit(next,now))return next;
 for(const idea of ideas){
   const {id,side}=idea, {group,hold}=lanes[id];
   const blocked=next.some(t=>{
     if(lanes[t.id].group!==group)return false;
     if(liveTrade(t))return t.id===id || t.side!==side;
     if(t.side!==side && now-t.end<cooldown[group])return true;
     return t.id===id && now-t.end<Math.max(5000,hold/8);
   });
   if(blocked)continue;
   next.push({...idea,at:now,state:'pending',entry:0,stop:0,target:0,filled:0,deadline:0,end:0,exit:0,net:null});
 }
 return next;
}

export const markets=['binance:BTCUSDT','bybit:BTCUSDT','okx:BTC-USDT-SWAP','bitget:BTCUSDT','hyperliquid:BTC-PERP','deribit:BTC-PERPETUAL',
 'binancespot:BTCUSDT','coinbase:BTC-USD','bybitspot:BTCUSDT','okxspot:BTC-USDT','bitgetspot:BTCUSDT'];
export function tape(f:FlowFrame,from:number,to:number){
 const b=f.instruments.find(r=>r.id===markets[0]);
 if(!b?.px)throw new Error('No Binance tape');
 const out:Price[]=[];
 for(let at=Math.max(b.t0,from);at<to;at+=1000){
   const value=b.px[(at-b.t0)/1000]!;
   if(!(value>=0)||!Number.isFinite(value))throw new Error('Invalid second price');
   if(value>0)out.push({at,value:tick(value)});
 }
 return out;
}
/** Per-venue votes avoid letting a single high-volume book decide.
 * Delta ratios use USD, never trade counts. Pressure without displacement
 * followed by a turn is a proxy for absorption, not proof of a hidden order. */
export function flowSignals(f:FlowFrame,end:number):Idea[]{
 const ref=f.instruments.find(r=>r.id===markets[0]);
 if(!ref?.px)return [];
 const n=(end-ref.t0)/1000;
 const px=(i:number)=>ref.px![n-i]??0;
 if(n<60 || !px(1))return [];
 let high=0,low=Infinity;
 for(let j=1;j<=60;j++)if(px(j)){high=Math.max(high,px(j));low=Math.min(low,px(j));}
 const range=(high-low)/px(1);
 if(range>.018)return [];
 let recent=0,base=0,spot=0,spotV=0,perp=0,prior=0,priorV=0,votes=0,cashVotes=0,venues=0,cash=0;
 for(const row of f.instruments){
   const market=markets.indexOf(row.id);
   const i=(end-row.t0)/1000;
   if(market<0||i<60||i>row.buy.length)continue;
   let d=0,v=0;
   for(let j=i-60;j<i;j++){
     const b=row.buy[j]!,s=row.sell[j]!;
     if(!Number.isFinite(b+s)||b<0||s<0)throw new Error('Invalid trade volume');
     if(j>=i-8){d+=b-s;v+=b+s;}
     else if(market<6){
       base+=b+s;
       if(j>=i-28){prior+=b-s;priorV+=b+s;}
     }
   }
   if(!v)continue;
   if(market>=6){cash++;spot+=d;spotV+=v;cashVotes+=Math.sign(d);}
   else {venues++;recent+=v;perp+=d;votes+=Math.sign(d);}
 }
 if(venues<3||cash<2||recent<25000||spotV<3000||!base||!priorV)return [];
 const side=Math.sign(perp),balance=perp/recent,ratio=recent*52/(base*8);
 const ideas:Idea[]=[];
 const risk=Math.max(.0009,range*.65);
 if(Math.abs(balance)>.25 && votes*side>=2 && ratio>1.25 && spot*side>0)
   ideas.push({id:'burst',side,risk});
 const lead=Math.sign(spot);
 if(Math.abs(spot/spotV)>.4 && cashVotes*lead>=2 && balance*lead>.05 && prior*lead<0)
   ideas.push({id:'lead',side:lead,risk:Math.max(.001,risk)});
 if(px(28) && prior*side<-.28*priorV && (px(1)-px(28))*side>=0 && balance*side>.2 && votes*side>=2)
   ideas.push({id:'absorb',side,risk:Math.max(.0012,risk)});
 return ideas;
}

export function trendSignals(bars:Candle[],cash:Candle[]):Idea[]{
 const out:Idea[]=[];
 for(const [id,len,floor] of [['swing',4,.006],['day',24,.014],['week',168,.032]] as const){
   const i=bars.length,price=bars[i-1]![4];
   let pv=0,v=0,delta=0,spot=0,tr=0,obv=0;
   for(let j=i-len;j<i;j++){
     const b=bars[j]!,prev=bars[j-1]![4];
     pv+=b[4]*b[5];v+=b[5];tr+=Math.max(prev,b[2])-Math.min(prev,b[3]);
     delta+=2*b[7]!-b[5];spot+=2*cash[j]![7]!-cash[j]![5];
     obv+=Math.sign(b[4]-prev)*b[5];
   }
   const side=Math.sign(price-pv/v);
   if((price-bars[i-len]![1])*side>0 && obv*side>0 && delta*side>0 && spot*side>0 &&
     (bars[i-2]![4]-pv/v)*side>0)
     out.push({id,side,risk:Math.min(.08,Math.max(floor,tr/len*Math.sqrt(len)/price))});
 }
 return out;
}
