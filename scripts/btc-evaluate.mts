/** Run against UTC day files from the mapper's fetchCandles(buy:true).
 * Input directory includes minutes/{binance,binancespot}<utcMs>.json
 * and the exchange funding history pages named <startMs>.fees. */
import {readFileSync} from 'node:fs';
import {candidates} from '../src/server/strategy/positions.mts';
import {simulateBook,cadence,simulate,type Rule,type Order} from '../src/server/strategy/adaptive.mts';
import {group,validateMinutes} from '../src/server/strategy/fast.mts';
import {fundingRows} from '../src/server/strategy/market.mts';
import type {Candle} from '../src/shared/series.ts';
const day=86400000,end=1798243200000;
const a=Number(process.argv[2]),z=Number(process.argv[3]);
const start=end-a*day,stop=end-z*day;
if(!Number.isInteger(a)||!Number.isInteger(z)||a>2245||a<=z||z<0)throw new Error('Expected 0 <= end offset < start offset <= 2245');
function series(id:string){
 const out:Candle[]=[];
 for(let t=start;t<stop;t+=day){
   const rows:Candle[]=JSON.parse(readFileSync('minutes/'+id+t+'.json','utf8'));
   validateMinutes(rows,t,t+day);
   out.push(...rows);
 }
 return out;
}
const b=series('binance'),s=series('binancespot');
function older(){
 const pages=[...(a>1880?[1604275200000,1621555200000]:[]),1635811200000,1653091200000,1667347200000,1684627200000];
 const mark=new Map<number,number>();
 for(const page of pages){
  const rows:unknown=JSON.parse(readFileSync('study4/'+page+'.markPriceKlines','utf8'));
  if(!Array.isArray(rows))throw Error('Mark price data');
  for(const r of rows){
   if(!Array.isArray(r)||!Number.isSafeInteger(r[0])||!(Number(r[1])>0))throw Error('Mark price');
   mark.set(r[0],Number(r[1]));
  }
 }
 return fundingRows(pages.flatMap(p=>{
   const rates:unknown=JSON.parse(readFileSync('study4/'+p+'.fundingRate','utf8'));
   if(!Array.isArray(rates))throw Error('Funding data');
   return rates.map(r=>({...r,markPrice:r.markPrice||mark.get(Math.floor(r.fundingTime/3600000)*3600000)}));
 }));
}

const fees=(a>1150?older():[]).concat(z>=1150?[]:fundingRows([1698883200000,1701475200000,1718755200000,1736035200000,1753315200000,1770595200000,1787875200000].filter((t,i,pages)=>t<stop&&(!pages[i+1]||pages[i+1]!>start)).flatMap(t=>JSON.parse(readFileSync(t+'.fees','utf8')))));
if(fees[0]!.time>start||fees.at(-1)!.time<stop-8*3600000)throw new Error('funding gap');

const pick=process.argv.slice(4);
if(pick[0]==='risk'){
const frames=candidates.map(rule=>({rule,b:group(b,rule.tf),s:group(s,rule.tf)}));
const pct=(v:number)=>+(v*100).toFixed(2);
function score(rows:Order[],stress=0,fixed?:number){
 let wins=0,peak=1,equity=1,dd=0,mtmPeak=1,mtmDD=0,x=0,maxX=0,stops=0,gain=0,loss=0,trades=0;
 for(const r of rows){
   if(!r.filled)continue;
   const e=fixed??r.sizing.exposure;
   const stop=r.end||b.at(-1)![0];
   let fund=0;
   const upcoming=fees.filter(f=>f.time>r.filled&&f.time<=stop);
   let j=0;
   for(let k=(r.filled-start)/60000;k<=(stop-start)/60000;k++){
     const m=b[k]!;
     while(j<upcoming.length&&upcoming[j]!.time<=m[0])fund+=upcoming[j++]!.cost;
     const net=(value:number)=>((value-r.entry-fund)*r.side-(r.entry+value)*(.0007+stress))/r.entry;
     const best=Math.min(net(r.target),net(r.side>0?m[2]:m[3]));
     const worst=Math.max(net(r.stop),net(r.side>0?m[3]:m[2]));
     mtmPeak=Math.max(mtmPeak,equity*(1+best*e));
     mtmDD=Math.max(mtmDD,1-equity*(1+worst*e)/mtmPeak);
   }
   if(r.net===null)continue;
   trades++;
   const n=(r.net-stress*(1+r.exit/r.entry))*e;
   if(n>0){wins++;gain+=n;}else loss-=n;
   x+=e;maxX=Math.max(maxX,e);stops+=Number(r.state==='stop');
   equity*=1+n;
   peak=Math.max(peak,equity);dd=Math.max(dd,1-equity/peak);
   mtmPeak=Math.max(mtmPeak,equity);mtmDD=Math.max(mtmDD,1-equity/mtmPeak);
 }
 return [trades,wins,pct(wins/(trades||1)),pct(equity-1),pct(dd),pct(mtmDD),pct(x/(trades||1)),pct(maxX),loss?+(gain/loss).toFixed(2):'—',stops];
}

const rows=simulateBook(frames,b,fees);
const filled=rows.filter(r=>r.filled);
const closed=filled.filter(r=>r.net!==null);
const lengths=closed.map(r=>(r.end-r.filled)/60000).sort((x,y)=>x-y);
console.log('days',a,z,'trades wins win% net% dd% intra% avgX% maxX% pf stops');
console.log('selected',...score(rows));
console.log('fee stress',...score(rows,.0003));
console.log('constant 30%',...score(rows,0,.3));
console.log('annualized',pct(closed.reduce((v,r)=>v*(1+r.net!*r.sizing.exposure),1)**(365/(a-z))-1));
for(const regime of ['bull','bear','range'] as const){
 const group=closed.filter(r=>r.hour?.regime===regime);
 console.log(regime,...score(group));
}
console.log('reclaim',...score(closed.filter(r=>r.hour?.pattern==='reclaim')));
console.log('no DD throttle',...score(simulateBook(frames,b,fees,{risk:.0175,throttle:false})));
console.log('fixed 5% of initial (additive)',pct(closed.reduce((p,r)=>p+r.net!*.05,0)));
console.log('entries',cadence(rows,a-z),'medianHoldMin',lengths[Math.floor(lengths.length/2)]);
console.log('leverage 1x/2x',...[1,2].map(l=>closed.filter(r=>r.sizing.leverage===l).length));
for(const tf of [5,60])console.log(tf,'minute',...score(closed.filter(r=>r.rule.tf===tf)));
console.log('exits',...['stop','target','reverse','protect'].map(state=>closed.filter(r=>r.state===state).length));
console.log('net without best trade',pct(closed.map(r=>r.net!*r.sizing.exposure).sort((x,y)=>y-x).slice(1).reduce((p,n)=>p*(1+n),1)-1));
}else{
const weight=.05; // Legacy fixed-notional comparison.
function report(rows:Order[]){
 let gain=0,loss=0,wins=0,peak=1,equity=1,dd=0,stress=1,top=0;
 for(const r of rows){
   const n=r.net!;
   equity*=1+n;
   stress*=1+n-.0003*(1+r.exit/r.entry);
   peak=Math.max(equity,peak);dd=Math.max(dd,1-equity/peak);
   if(n>0){wins++;gain+=n;top=Math.max(top,n);}else loss-=n;
 }
 const pct=(x:number)=>+(100*x).toFixed(2);
 const duration=rows.map(r=>(r.end-r.filled)/60000).sort((a,b)=>a-b);
 return [rows.length,wins,pct(wins/(rows.length||1)),pct(equity-1),pct(dd),loss?+(gain/loss).toFixed(2):'—',pct(stress-1),
   pct(gain-loss-top),duration[Math.floor(rows.length/2)]??0,...['stop','target','reverse','protect'].map(state=>rows.filter(r=>r.state===state).length)];
}
console.log('#',new Date(start).toISOString(),new Date(stop).toISOString(),'N wins win% net% DD% PF stress% exBestSum% medianMin stop target reverse protect open');

if(pick[0]==='book'){
 const frames=candidates.map(rule=>({rule,b:group(b,rule.tf),s:group(s,rule.tf)}));
 for(const pack of [frames,...frames.map(f=>[f])]){
   const trades=simulateBook(pack,b,fees);
   const rows=trades.filter(r=>r.net!==null);
   const key=pack.map(f=>f.rule.tf).join('+');
   let net=0,peak=0,dd=0,flat=0,last=start;
   for(const r of rows){
     net+=r.net!*weight;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);
     flat=Math.max(flat,r.filled-last);last=r.end+60000;
   }
   flat=Math.max(flat,(trades.at(-1)?.state==='open'?trades.at(-1)!.filled:stop)-last);
   console.log(key,...report(rows),trades.length-rows.length, JSON.stringify({...cadence(trades,a-z),net,dd,flatDays:flat/day}));
 }
}else for(const tf of [1,5,15,60]){
 const bars=group(b,tf),cash=group(s,tf);
 for(const kind of ['break','sweep','fade'] as const)
 for(const flow of ['none','aligned','split','strong'] as const)
 for(const exit of ['fixed','protect','react','structure'] as const)
 for(const reward of [1,2]){
 const key=[tf,kind,flow,exit,reward].join('-');
 if(pick.length&&!pick.includes(key))continue;
 const rule:Rule={tf,kind,flow,exit,reward,volume:tf===1?2:1.5};
 const trades=simulate(rule,bars,cash,b,fees);
 const rows=trades.filter(r=>r.net!==null);
 console.log(key,...report(rows),trades.length-rows.length);
 }
}
}
