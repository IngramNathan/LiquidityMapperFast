/** Two isolated forward accounts. Both take only the first valid snapshot
 * per minute. Freeze large-order flow at decision time and never reconstruct
 * a missing signal. No output from here is used by the primary journal. */
import type {Rule} from './adaptive.mts';
import {MIN} from './fast.mts';
import {update,restore,JournalError,type Frame,type Journal} from './positions.mts';

export const sweep:Rule={tf:5,kind:'sweep',volume:1.5,flow:'none',reward:1.5,exit:'structure',staged:true};
export interface Study {started:number;control:Journal;filtered:Journal}
export function newStudy():Study{
 return {started:0,control:{rows:[],cursor:0},filtered:{rows:[],cursor:0}};
}
export function readStudy(value:unknown):Study{
 const data=value as Study;
 if(!data||!Number.isSafeInteger(data.started)||data.started<=0||data.started%MIN)
   throw new JournalError('Invalid study start');
 const control=restore(data.control,[sweep]),filtered=restore(data.filtered,[sweep]);
 if(control.cursor!==filtered.cursor||control.cursor<data.started)throw new JournalError('Invalid study cursors');
 for(const book of [control,filtered]){
   for(const r of book.rows){
     const point=r.observed;
     if(r.time<data.started||!point||!Number.isSafeInteger(point.at)||point.at<r.time||
       point.at>=r.time+MIN-5000||!Number.isFinite(point.large)||book===filtered&&point.large*r.side<=0)
       throw new JournalError('Invalid study observation');
   }
 }
 return data;
}
export function observe(study:Study,bars:Parameters<typeof update>[1],fast:Frame,
 fees:Parameters<typeof update>[3],market:Parameters<typeof update>[4]):Study{
 const end=bars.at(-1)![0]+MIN;
 if(study.control.cursor===end)return study;
 const frame={b:fast.b,s:fast.s,rule:sweep};
 return {
   started:study.started||end,
   control:update(study.control,bars,[frame],fees,market),
   filtered:update(study.filtered,bars,[{...frame,requireLarge:true}],fees,market)
 };
}
