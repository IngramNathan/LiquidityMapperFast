/** Independent paper-only service. On each refresh process newly settled
 * minutes exactly once. A failed data check withdraws both public panels. */
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { history, snapshot, markHistory } from './market.mts';
import { HOUR } from './model.mts';
import { MIN,group,validateMinutes } from './fast.mts';
import { save, minutes, type Series } from './intraday.mts';
import { pairedRules, restore, update, JournalError, type Frame } from './positions.mts';
import { replayPortfolio, updatePortfolio } from './portfolio.mts';
import { bybitHistory, bybitLive } from './bybit.mts';
import { webGetWithin } from '../../shared/history.ts';
import { active, type Order } from './adaptive.mts';
import { dashboard,research } from './adaptive-view.mts';
import { newStudy,observe,readStudy,type Study } from './forward.mts';

const file=process.env.STRATEGY_FILE;
const dir=process.env.STRATEGY_DATA;
if(!file||!dir)throw new Error('Set STRATEGY_FILE and a private STRATEGY_DATA directory');
const path=join(dir,'adaptive.json'),out=join(dirname(file),'positions.html');
const studyPath=join(dir,'sweep-v1.json');
let study:Study|undefined;
let journal=restore(existsSync(path)?JSON.parse(await readFile(path,'utf8')):{rows:[],cursor:0});
let cache:Awaited<ReturnType<typeof history>>|undefined;
let data:Series|undefined;
const read=webGetWithin(9000);
let venue:Awaited<ReturnType<typeof bybitHistory>>|undefined;
let frames:Frame[]=[];
let replay:Order[]=[];
for(;;){
 const end=Math.floor(Date.now()/MIN)*MIN;
 if(Date.now()-end<3000)await sleep(end+3000-Date.now());
 try{
   cache=await history(Math.floor(end/HOUR)*HOUR,cache);
   const d=await minutes(dir,end,data);
   venue=await bybitHistory(d.bars[0]![0],end,read,venue);
   if(data!==d){
     const fast={b:group(d.bars,5),s:group(d.cash,5)};
     frames=pairedRules.map(rule=>rule.tf===5?{rule,...fast}:{rule,b:group(d.bars,rule.tf),s:group(d.cash,rule.tf)});
     replay=replayPortfolio(frames,venue.bars,venue.fees,venue.marks);
     data=d;
   }
   if(Date.now()>=end+MIN)continue;
   const marks=journal.cursor<end&&journal.rows.some(r=>r.rule.cross&&!r.rule.bybit&&active(r))?
     await markHistory(journal.cursor,end):undefined;
   const now=Date.now();
   // All decisions use settled candles above. A newly accepted order cannot
   // execute until the next minute, so only an existing order needs live OHLC.
   const needMinute=journal.rows.some(r=>active(r)&&end>=r.time+MIN);
   const [live,quote]=await Promise.all([snapshot(now),bybitLive(now,read,needMinute)]);
   if(!live){await sleep(1000);continue;}
   if(Date.now()>=end+MIN||Date.now()-live.now>12000)continue;
   validateMinutes([live.minute],end,end+MIN);
   const market={...live,marks,now:Date.now()};
   // Drain an already accepted Binance order on its original venue. Do not
   // open a new ticket with Binance prices if it closes on this refresh.
   const legacy=journal.rows.some(r=>active(r)&&!r.rule.bybit);
   const execution={...market,...quote,marks:venue.marks};
   const next=legacy?update(journal,d.bars,frames,cache.fees,market,false):
     journal.rows.some(r=>active(r)&&!r.wallet)?update(journal,venue.bars,frames,venue.fees,execution,false):
     updatePortfolio(journal,venue.bars,frames,venue.fees,execution);
   if(next!==journal){
     await save(path,JSON.stringify(next));
     journal=next;
   }
   const draining=legacy&&journal.rows.some(active);
   await save(out,dashboard(journal.rows,draining?market:execution,draining?cache.fees:venue.fees,frames,journal.account,
     {bybit:venue.bars,binance:d.bars}));
   // Never reset a failed experimental account or suspend the primary
   // position because an auxiliary journal cannot be read or written.
   try{
     study??=existsSync(studyPath)?readStudy(JSON.parse(await readFile(studyPath,'utf8'))):newStudy();
     const observed=observe(study,d.bars,frames[0]!,cache.fees,market);
     if(observed!==study){
       await save(studyPath,JSON.stringify(observed));
       study=observed;
     }
   }catch(error){
     if(!(error instanceof JournalError||error instanceof SyntaxError||error instanceof Error&&'syscall' in error))throw error;
     console.error('Forward comparison unavailable',error);
     study=undefined;
   }
   await save(file,research(replay,live.now,study,true));
 }catch(error){
   console.error('Market refresh failed, entries suspended',error);
   await Promise.all([save(file,''),save(out,'')]);
 }
 await sleep(Math.min(5000,Math.max(500,end+MIN+1200-Date.now())));
}
