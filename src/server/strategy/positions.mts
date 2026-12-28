/** Forward-only journal. The cursor is the start of the first unfinished
 * minute. Recover already accepted orders only, never backfill new ones.
 * In-progress candle extrema are provisional until the final minute arrives. */
import {initial,cap,stagedCap,policy,suspended,realize,growth,type Account} from './risk.mts';
import type {Candle} from '../../shared/series.ts';
import {active,arm,confirm,cooldown,setup,addUntil,allocation,meetsDistance,boundToVenue,type Order,type Rule} from './adaptive.mts';
import {crossStep,type Range} from './cross.mts';
import {returns} from './model.mts';
import {MIN} from './fast.mts';
import type {Live} from './market.mts';
import type {Funding} from './model.mts';

export const candidates:Rule[]=[
 {tf:5,kind:'fade',volume:1.5,flow:'strong',exit:'structure',reward:2},
 {tf:60,kind:'node',volume:0,flow:'veto',exit:'structure',reward:1.2}
];
export const stagedRules:Rule[]=candidates.map(rule=>({...rule,staged:true}));
export const crossRules:Rule[]=stagedRules.map(rule=>({...rule,cross:true}));
export const swingRules:Rule[]=crossRules.map(rule=>({...rule,swing:true}));
export const rangeRule:Rule={tf:5,kind:'fade',volume:1.5,flow:'aligned',reward:1/3,exit:'fixed',staged:true,cross:true,range:true};
const levels:Rule[]=(['prior','middle','edge'] as const).map(level=>({
 tf:5,kind:'node',volume:0,flow:'split',reward:1,exit:'structure',staged:true,cross:true,level
}));
export const growthRules:Rule[]=[...swingRules,rangeRule,...levels].map(rule=>({...rule,growth:true}));
export const bybitRules:Rule[]=growthRules.map(rule=>({...rule,bybit:true}));
export const extensionRules:Rule[]=bybitRules.map(rule=>({...rule,extension:true}));
export const restingRules:Rule[]=extensionRules.map(rule=>rule.kind==='node'?{...rule,restingLimit:true}:rule);
// The new plans read longer bars but keep the five-minute execution and exit clock.
const intraday:Rule={tf:5,kind:'node',volume:0,flow:'split',exit:'structure',reward:1,staged:true,cross:true,
 range:true,growth:true,bybit:true,extension:true,restingLimit:true};
export const microRules:Rule[]=[...([15,30,60] as const).map(micro=>({...intraday,micro})),
 {...intraday,micro:30,flow:'veto',reward:1/3}];
export const pairedRules=[...restingRules,...microRules];
export interface Frame {rule:Rule; b:Candle[]; s:Candle[];requireLarge?:true}
type Market=Pick<Live,'coverage'|'active'|'oi'|'balance'|'rate'|'delta'|'large'|'now'>&{marks?:Map<number,Range>};
export interface Journal {cursor:number;rows:Order[];account?:Account}
export class JournalError extends Error {}
export const day=1440*MIN;
export function restore(value:unknown,allowed:readonly Rule[]=[...candidates,...stagedRules,...crossRules,...swingRules,rangeRule,...growthRules,...bybitRules,...extensionRules,...pairedRules]):Journal{
 const data=value as Journal;
 if(!data||!Number.isSafeInteger(data.cursor)||data.cursor<0||data.cursor%MIN!==0||!Array.isArray(data.rows))
   throw new JournalError('Invalid journal cursor');
 const account=data.account??initial;
 if((account.history!==undefined&&(!Array.isArray(account.history)||account.history.length>40||!account.history.every(Number.isFinite)))||
   (data.rows.length&&!data.account)||!Number.isFinite(account.equity)||!Number.isFinite(account.peak)||
   account.equity<0||account.equity===0&&!data.rows.some(r=>r?.state==='margin')||
   account.peak<Math.max(1,account.equity))throw new JournalError('Invalid account');
 for(const r of data.rows){
   const allocation=r?.sizing;
   const wallet=r?.wallet;
   if(r?.rule?.micro&&!wallet||wallet!==undefined&&(!wallet||wallet.slot!==(r.rule?.micro?1:0)||!r.rule?.extension||
      !Number.isFinite(wallet.basis)||wallet.basis<=0||wallet.basis>account.peak||
      (r.net===null?wallet.before!==undefined:!Number.isFinite(wallet.before)||wallet.before!<=0)))
     throw new JournalError('Invalid paper wallet');
   const staged=r?.rule?.staged;
   const limit=r?.rule?.growth?growth:{cap:staged?stagedCap:cap,leverage:staged?5:2,risk:policy.risk};
   if(!allocation||!Object.values(allocation).every(Number.isFinite)||
     !(allocation.exposure>0&&allocation.exposure<=limit.cap&&allocation.leverage>=1&&allocation.leverage<=limit.leverage&&
       Number.isInteger(allocation.leverage)&&allocation.margin>0&&allocation.margin<=.3&&
       allocation.risk>0&&allocation.risk<=limit.risk&&allocation.rr>0&&allocation.throttle>0&&allocation.throttle<=1)||
     Math.abs(allocation.margin*allocation.leverage-allocation.exposure)>1e-10)
     throw new JournalError('Invalid allocation');
   if(r.hour!==undefined&&(!r.hour||r.rule?.kind!=='node'||r.rule.level||
     !['bull','bear','range'].includes(r.hour.regime)||!['node','reclaim'].includes(r.hour.pattern)||
     r.hour.pattern==='reclaim'&&r.hour.regime!==(r.side===1?'bull':'bear')))throw new JournalError('Invalid hourly context');
   if(!r||!allowed.some(c=>JSON.stringify(c)===JSON.stringify(r.rule))||
     (r.rule.bybit?!Number.isFinite(r.offset):r.offset!==undefined)||
     r.rule.swing&&!meetsDistance(r.entry-(r.offset??0),r.target-(r.offset??0))||
     ![1,-1].includes(r.side)||!['pending','open','stop','target','expired','protect','reverse','margin'].includes(r.state)||
     r.state==='margin'&&(!r.rule.cross||r.net===null||!wallet&&(r.net>=0||r.net*allocation.exposure< -1-1e-12))||
     ![null,'protect','reverse'].includes(r.action)||
     ![r.time,r.filled,r.end,r.execute].every(v=>Number.isSafeInteger(v)&&v>=0&&v%MIN===0)||
     ![r.entry,r.target,r.stop,r.peak].every(v=>Number.isFinite(v)&&v>0)||
     (r.entry-r.stop)*r.side<=0||(r.target-r.entry)*r.side<=0||r.time>data.cursor||
     !!r.action!==!!r.execute||!Number.isFinite(r.exit)||r.filled>=data.cursor||r.end>=data.cursor||
     r.state==='open'&&r.action&&r.execute<data.cursor||
     (active(r)||r.state==='expired'?r.net!==null||r.end!==0&&active(r):!Number.isFinite(r.net)||r.exit<=0||!r.end)||
     (r.state==='pending'||r.state==='expired'?r.filled!==0:r.filled<r.time+MIN))
     throw new JournalError('Invalid candle trade');
   if(staged)validateLadder(r,data.cursor);
   else if(r.ladder!==undefined)throw new JournalError('Unexpected ladder');
 }
 const live=data.rows.filter(active);
 if(live.length>1){
   if(live.some(r=>!r.wallet)||new Set(live.map(r=>r.wallet!.slot)).size!==live.length)
     throw new JournalError('Overlapping trades');
   const basis=live.reduce((a,b)=>a.time>b.time?a:b).wallet!.basis;
   const gross=live.reduce((n,r)=>n+r.ladder!.max*r.wallet!.basis,0);
   const risk=live.reduce((n,r)=>n+r.ladder!.max*r.wallet!.basis*(Math.abs(r.stop/r.entry-1)+.0019),0);
   if(gross>growth.cap*basis+1e-10||risk>.075*basis+1e-10)throw new JournalError('Overallocated paper wallet');
 }
 return data;
}
function validateLadder(r:Order,cursor:number){
 const l=r.ladder;
 if(!l||!Number.isFinite(l.max)||l.max<=0||l.max>(r.rule.growth?growth.cap:stagedCap)||
   l.max*(-returns(r,r.stop)+.0005)>(r.rule.growth?growth.risk:policy.risk)+1e-12||
   !Array.isArray(l.added)||l.added.length>3||l.added.some((t,i)=>!r.filled||
     !Number.isSafeInteger(t)||t%MIN!==0||t<=(i?l.added[i-1]!:r.filled)||t>=cursor||
     t>addUntil(r)||r.end>0&&t>r.end))throw new JournalError('Invalid ladder');
 const expected=allocation(r);
 if(r.rule.extension?(!Array.isArray(l.makers)||l.makers.some((n,i,a)=>!Number.isInteger(n)||n<1||n>l.added.length||i>0&&n<=a[i-1]!)):l.makers!==undefined)
   throw new JournalError('Invalid maker lots');
 if(r.rule.growth){
   const throttle=r.sizing.throttle;
   const initialPlan=arm(r,r.rule);
   const diff=l.max-initialPlan.ladder!.max*throttle;
   if(![1,.5,.25].includes(throttle)||(r.wallet?diff>1e-10||l.max<.05:Math.abs(diff)>1e-10))
     throw new JournalError('Inconsistent growth allocation');
 }
 for(const name of Object.keys(expected) as (keyof typeof expected)[])
   if(Math.abs(expected[name]-r.sizing[name])>1e-10)throw new JournalError('Inconsistent ladder');
}
export function blocked(rows:Order[],market:Market,highRisk=false){
 const {coverage,active,oi,now}=market;
 if(coverage<15||active<3)return '跨所记录不足';
 if(oi<-.02)return '持仓量急降';
 const limit=highRisk?growth.pause:.02;
 if(suspended(rows,now,limit))return '24 小时已实现净亏损达到 '+limit*100+'%';
 return '';
}
export function update(j:Journal,bars:Candle[],frames:Frame[],fees:Funding[],market:Market,allowEntry=true):Journal{
 if(j.account?.equity===0)return j;
 const end=bars.at(-1)![0]+MIN;
 const retry=j.cursor===end;
 if(retry&&(j.rows.some(active)||!frames.some(f=>end%(f.rule.tf*MIN)===0)))return j;
 if(j.cursor>end)throw new JournalError('Journal ahead of candles');
 let account=j.account??initial;
 const rows=retry?j.rows:j.rows.filter(r=>active(r)||r.end>end-(r.rule.kind==='sweep'?365:90)*day).map(order=>{
   if(!active(order))return order;
   const f=frames.find(x=>x.rule.tf===order.rule.tf)!;
   const tf=order.rule.tf*MIN;
   if(j.cursor<f.b[0]![0]+10*tf)throw new JournalError('Missing recovery candles');
   let r=order;
   for(let k=(j.cursor-bars[0]![0])/MIN;k<bars.length;k++){
     const m=bars[k]!;
     r=crossStep(r,m,fees,true,market.marks?.get(m[0]));
     if(!active(r))break;
     const next=m[0]+MIN;
     if(next%tf===0)r=confirm(r,f.b,f.s,(next-f.b[0]![0])/tf);
   }
   account=realize(account,r.sizing,r.net);
   if(r.state==='margin'&&r.net!<=-1/r.sizing.exposure)account.equity=0;
   return r;
 });
 const result=retry?j:{rows,cursor:end,account};
 const last=rows.at(-1);
 if(!allowEntry||!account.equity||market.now<end||market.now>=end+MIN-5000||blocked(rows,market,frames[0]?.rule.growth)||
   last&&(active(last)||end<last.end+MIN+(last.filled?cooldown(last.rule.tf):0)))return result;
 for(const {rule,b,s,requireLarge} of frames){
   if(end%(rule.tf*MIN)!==0)continue;
   const raw=setup(rule,b,s,b.length,rule.range?frames.find(f=>f.rule.tf===60):undefined);
   if(!raw||raw.time!==end)continue;
   const p=boundToVenue(raw,rule,b.at(-1)![4],bars.at(-1)![4]);
   if(!p)continue;
   if(market.balance*p.side<-.6||market.rate*p.side>.0005)continue;
   if(requireLarge&&market.large*p.side<=0)continue;
   const ticket=arm(p,rule,account);
   if(rule.kind==='sweep')ticket.observed={at:market.now,large:market.large};
   return {rows:[...rows,ticket],cursor:end,account};
 }
 return result;
}
