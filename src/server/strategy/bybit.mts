/** BTCUSDT linear perpetual. Prices are execution data, never a source of
 * taker flow. Funding is the published rate times the mark minute open. */
import {MIN} from './fast.mts';
import type {Candle} from '../../shared/series.ts';
import type {Funding} from './model.mts';
import type {Range} from './cross.mts';
import {setTimeout as sleep} from 'node:timers/promises';
export const settlement=480*MIN;
function numeric(v:unknown){
 if(!(typeof v==='string'&&v.trim()||typeof v==='number')||!Number.isFinite(Number(v)))throw Error('Invalid Bybit number');
 return Number(v);
}
export function bybitBars(raw:unknown,from:number,to:number,mark:boolean):Candle[]{
 if(!Array.isArray(raw)||raw.length*MIN!==to-from)throw Error('Incomplete Bybit minutes '+from);
 return raw.map((row,i)=>{
   if(!Array.isArray(row))throw Error('Invalid Bybit bar');
   const t=numeric(row[0]),o=numeric(row[1]),h=numeric(row[2]),l=numeric(row[3]),c=numeric(row[4]);
   const volume=mark?0:numeric(row[5]);
   if(t!==from+i*MIN||l<=0||l>Math.min(o,c)||h<Math.max(o,c)||volume<0)throw Error('Invalid Bybit minute '+t);
   return [t,o,h,l,c,volume,1];
 });
}
export function bybitFees(raw:unknown,from:number,to:number,opens:Map<number,number>):Funding[]{
 const start=Math.ceil(from/settlement)*settlement;
 if(!Array.isArray(raw)||raw.length!==Math.ceil((to-start)/settlement))throw Error('Missing Bybit settlements '+from);
 return raw.map((row,i)=>{
   const time=numeric(row?.fundingRateTimestamp),rate=numeric(row.fundingRate),mark=opens.get(time);
   if(row.symbol!=='BTCUSDT'||time!==start+i*settlement||Math.abs(rate)>=1||!mark||mark<=0)
     throw Error('Invalid Bybit settlement '+time);
   return {time,cost:rate*mark};
 });
}
function list(raw:unknown){
 const data=raw as {retCode:number;result?:{category:string;list:unknown[];symbol?:string}};
 if(data?.retCode!==0||data.result?.category!=='linear'||!Array.isArray(data.result.list)||
    (data.result.symbol!==undefined&&data.result.symbol!=='BTCUSDT'))throw Error('Bybit linear data unavailable'+(Number.isSafeInteger(data?.retCode)?' (code '+data.retCode+')':''));
 return data.result.list;
}
export function bybitQuote(raw:unknown,now:number){
 const q=list(raw)[0] as Record<string,unknown>;
 if(q?.symbol!=='BTCUSDT'||Math.abs(numeric((raw as {time:unknown}).time)-now)>30000)throw Error('Stale Bybit ticker');
 const bid=numeric(q.bid1Price),ask=numeric(q.ask1Price),mark=numeric(q.markPrice),rate=numeric(q.fundingRate);
 if(!(bid>0&&ask>bid&&ask/bid<1.003&&mark>0&&Math.abs(rate)<1))throw Error('Invalid Bybit quote');
 return {mid:(bid+ask)/2,mark,rate};
}
type Read=(url:string)=>Promise<unknown>;
const api=(name:string)=>'https://api.bybit.com/v5/market/'+name+'?category=linear&symbol=BTCUSDT';
async function page(read:Read,from:number,end:number,mark:boolean){
 const url=api(mark?'mark-price-kline':'kline')+'&interval=1&limit=1000&start='+from+'&end='+(end-1);
 let raw=await read(url);
 const code=(raw as {retCode?:unknown}|null)?.retCode;
 // Only the live edge can be late. A throttle, a bad contract or a gap
 // must still stop the refresh. Never substitute an earlier minute.
 if(end-from===MIN&&(code===10000||code===10016||code===0&&!list(raw).length)){
   await sleep(750);
   raw=await read(url);
 }
 return bybitBars(list(raw).reverse(),from,end,mark);
}
export async function bybitLive(now:number,read:Read,needMinute=true){
 if(!needMinute)return {...bybitQuote(await read(api('tickers')),now),minute:undefined};
 const from=Math.floor(now/MIN)*MIN;
 const [ticker,bars]=await Promise.all([read(api('tickers')),page(read,from,from+MIN,false)]);
 const quote=bybitQuote(ticker,now),minute=bars[0]!;
 if(Math.abs(minute[4]/quote.mid-1)>.003)throw Error('Stale Bybit minute');
 return {...quote,minute};
}
interface History {end:number;bars:Candle[];marks:Map<number,Range>;fees:Funding[]}
export async function bybitHistory(start:number,end:number,read:Read,prior?:History):Promise<History>{
 if(prior?.end===end)return prior;
 const from=Math.max(start,prior?.end??start);
 if(from>end)throw Error('Bybit history ahead of clock');
 const bars:Candle[]=[],marks=new Map<number,Range>(),opens=new Map<number,number>();
 for(let t=from;t<end;t+=4000*MIN){
   const began=Date.now();
   const pages=[];
   for(let k=t;k<Math.min(end,t+4000*MIN);k+=1000*MIN){
     const to=Math.min(k+1000*MIN,end);
     pages.push(Promise.all([page(read,k,to,false),page(read,k,to,true)]));
   }
   for(const [trades,prices] of await Promise.all(pages)){
     bars.push(...trades);
     for(const [time,open,high,low] of prices){
       marks.set(time,{high,low});
       if(time%settlement===0)opens.set(time,open);
     }
   }
   if(t+4000*MIN<end)await sleep(Math.max(0,480-(Date.now()-began)));
 }
 const fees=prior?.fees.filter(f=>f.time>=start)??[];
 for(let t=from;t<end;t+=150*settlement){
   const to=Math.min(t+150*settlement,end);
   if(Math.ceil(t/settlement)*settlement>=to)continue;
   const data=await read(api('funding/history')+'&limit=200&startTime='+t+'&endTime='+(to-1));
   fees.push(...bybitFees(list(data).reverse(),t,to,opens));
 }
 if(!prior||from===start)return {end,bars,marks,fees};
 const first=prior.bars[0]![0];
 for(let t=first;t<start;t+=MIN)prior.marks.delete(t);
 for(const [t,m] of marks)prior.marks.set(t,m);
 return {end,marks:prior.marks,fees,bars:prior.bars.slice((start-first)/MIN).concat(bars)};
}
