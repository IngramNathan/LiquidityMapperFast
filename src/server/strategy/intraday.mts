/** Keep only 92 complete UTC days and today's minutes. The private cache
 * survives restarts. Validate every persisted row before using it as a signal. */
import { readFile, writeFile, rename } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { fetchCandles, webGetWithin } from '../../shared/history.ts';
import type { Candle } from '../../shared/series.ts';
import { MIN, modes, signal, validateMinutes, execute, type Mode, type Fill } from './fast.mts';
import { HOUR, stats, type Plan, type Funding } from './model.mts';
import { blockReasons, type Live } from './market.mts';

const day=24*HOUR;
const get=webGetWithin(9000);
export async function save(path:string,body:string){
  await writeFile(path+'.tmp',body);
  await rename(path+'.tmp',path);
}
async function read(dir:string,id:string,start:number,end:number,prior?:Candle[]){
  const path=dir+'/'+id+'.json';
  const rows:Candle[]=prior??(existsSync(path)?JSON.parse(await readFile(path,'utf8')):[]);
  if(!Array.isArray(rows))throw new Error('Invalid minute cache');
  if(rows.length && !prior)validateMinutes(rows,rows[0]![0],rows.at(-1)![0]+MIN);
  const from=rows.length?Math.max(start,rows.at(-1)![0]+MIN):start;
  const clean=rows.length && rows[0]![0]<start?rows.slice((start-rows[0]![0])/MIN):rows;
  if(from>end)throw new Error('Minute cache ahead of exchange');
  if(from<end){
    const request=()=>fetchCandles(id+':BTCUSDT',MIN,from,Date.now(),get,undefined,140,{buy:true,pageSize:1000,strict:true});
    let next=await request();
    while(next.at(-1)?.[0]===end-MIN && Date.now()-end<9000){
      await sleep(1000);
      next=await request();
    }
    if(!next.length || next.at(-1)![0]<end)throw new Error('Minute close unconfirmed');
    const tail=next.filter(b=>b[0]>=from && b[0]<end);
    validateMinutes(tail,from,end);
    for(const b of tail)clean.push(b);
  }
  if(clean[0]?.[0]!==start)throw new Error('Incomplete minute history');
  if(!prior || prior!==clean)await save(path,JSON.stringify(clean));
  return clean;
}
export interface Study {
  m:Mode; a:ReturnType<typeof signal>; chart:Candle[]; trades:Fill[];
}
export interface Minutes { end:number; bars:Candle[]; cash:Candle[]; studies:Study[] }
export type Series=Omit<Minutes,'studies'>;
export async function minutes(dir:string,end:number,previous?:Series):Promise<Series>{
  if(previous?.end===end)return previous;
  const start=Math.floor(end/day)*day-92*day;
  const [bars,cash]=await Promise.all([read(dir,'binance',start,end,previous?.bars),read(dir,'binancespot',start,end,previous?.cash)]);
  return {end,bars,cash};
}

export interface Ticket extends Plan { tf:number; accepted:number }
export function tickets(value:unknown):Ticket[]{
  if(!Array.isArray(value)||value.some(t=>!t || !modes.some(m=>m.tf===t.tf) || ![1,-1].includes(t.side) ||
    ![t.time,t.accepted,t.entry,t.stop,t.target].every(Number.isFinite) || t.time%MIN || t.accepted<t.time ||
    t.accepted>=t.time+MIN || (t.target-t.entry)*t.side<=0 || (t.entry-t.stop)*t.side<=0))
    throw new Error('Invalid forward journal');
  return value;
}

export function guards(s:Study,live:Live){
  const statsFor=(days:number)=>stats(s.trades.filter(t=>t.time>=live.now-days*day));
  const blocks=blockReasons(s.a.side,statsFor(90),live);
  if(statsFor(30).total<=0)blocks.unshift('30 天净收益未转正');
  return blocks;
}
export function forward(data:Minutes,live:Live,fees:Funding[],log:Ticket[]){
  const rows=log.filter(t=>t.time>=data.end-90*day).map(t=>{
    const m=modes.find(m=>m.tf===t.tf)!;
    const i=(t.time-data.bars[0]![0])/MIN;
    const tape=data.bars.slice(i,i+m.hold);
    if(data.end<t.time+m.hold*MIN)tape.push(live.minute);
    return {...execute(m,t,tape,fees,live.now),tf:t.tf,accepted:t.accepted};
  });
  const last=rows.at(-1);
  // The first valid snapshot in the minute may arm one trade. Future
  // market moves are evaluated from the following minute, never retroactively.
  if(!last || last.end<=data.end){
    for(const s of data.studies){
      const p=s.a.plan;
      if(!p || p.time!==data.end || live.now>=p.time+MIN-5000 || guards(s,live).length)continue;
      const ticket={...p,tf:s.m.tf,accepted:live.now};
      log.splice(0,log.length,...log.filter(t=>t.time>=data.end-90*day),ticket);
      rows.push({...execute(s.m,ticket,[],fees,live.now),tf:s.m.tf,accepted:live.now});
      break;
    }
  }
  return rows;
}
