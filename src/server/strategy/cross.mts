/** Single-position paper wallet. Check the entire wallet against a 1% reserve
 * on marked notional. This is a stress rule, not an exchange liquidation quote.
 * On a breach assume the adverse extreme, including on an ambiguous minute. */
import {average,pnl,step,type Order} from './adaptive.mts';
import {MIN} from './fast.mts';
import type {Funding} from './model.mts';
import type {Candle} from '../../shared/series.ts';

export type Range={high:number;low:number};
export function crossFunds(r:Order,price:number,time:number,fees:Funding[]){
 const {exposure}=r.sizing;
 return {equity:1+exposure*pnl(r,price,time,fees),required:.01*exposure*price/average(r)};
}
export function crossStep(r:Order,bar:Candle,fees:Funding[],closed:boolean,range?:Range){
 const next=step(r,bar,fees,closed);
 if(!r.rule.cross||!next.filled||r.end)return next;
 if(!range)throw Error('Missing cross mark minute');
 const mark=r.side===1?range.low:range.high;
 const wallet=crossFunds(next,mark,bar[0],fees);
 if(wallet.equity> wallet.required)return next;
 const exit=r.side===1?Math.min(mark,bar[3]):Math.max(mark,bar[2]);
 const net=Math.max(-1/next.sizing.exposure,pnl(next,exit,bar[0],fees));
 return {...next,state:'margin' as const,exit,end:bar[0],net,action:null,execute:0};
}
export async function marksBetween(from:number,to:number,read:(url:string)=>Promise<unknown>){
 const out=new Map<number,Range>();
 for(let t=from;t<to;){
   const end=Math.min(t+1000*MIN,to);
   const rows=await read('https://fapi.binance.com/fapi/v1/markPriceKlines?symbol=BTCUSDT&interval=1m&limit=1000&startTime='+t+'&endTime='+(end-1));
   if(!Array.isArray(rows)||rows.length!==(end-t)/MIN)throw Error('Incomplete mark history');
   for(const row of rows){
     if(!Array.isArray(row)||row[0]!==t)throw Error('Misaligned mark minute');
     const prices:unknown[]=row.slice(1,5);
     if(!prices.every(v=>typeof v==='string'||typeof v==='number'))throw Error('Invalid mark price');
     const [open,high,low,close]=prices.map(Number);
     if(!(low!>0&&high!>=Math.max(open!,close!)&&low!<=Math.min(open!,close!)&&Number.isFinite(high)))
       throw Error('Invalid mark range');
     out.set(t,{high:high!,low:low!});
     t+=MIN;
   }
 }
 return out;
}
