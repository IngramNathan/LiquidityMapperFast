/** Intraday research and forward simulator. Signal at completed UTC boundary,
 * one full minute of latency before the stop entry. No leveraged fills. */
import type { Candle } from '../../shared/series.ts';
import { returns, type Plan, type Funding, type Result } from './model.mts';

export const MIN = 60000;
export interface Mode {
  tf: number;
  kind: 'break' | 'fade';
  volume: number;
  width: number;
  reward: number;
  hold: number;
}
export const modes:Mode[]=[
  {tf:1,kind:'break',volume:2,width:6,reward:2,hold:120},
  {tf:5,kind:'break',volume:1.5,width:3,reward:1,hold:180},
  {tf:15,kind:'fade',volume:4,width:3,reward:1.6,hold:240}
];
export interface Fill extends Result { exit?:number; filled?:number }
export function validateMinutes(rows:Candle[],start:number,end:number) {
  if (rows.length*MIN!==end-start || rows.some((b,i)=>!Array.isArray(b) || b[0]!==start+i*MIN ||
    ![b[1],b[2],b[3],b[4],b[5],b[7]].every(Number.isFinite) || b[3]<=0 || b[2]<Math.max(b[1],b[4]) ||
    b[3]>Math.min(b[1],b[4]) || b[5]<0 || b[7]!<0 || b[7]!>b[5])) throw new Error('Invalid 1m series');
}
export function group(rows:Candle[],tf:number) {
  if (tf===1) return rows;
  const out:Candle[]=[];
  for(let i=(tf-rows[0]![0]/MIN%tf)%tf;i+tf<=rows.length;i+=tf){
    const [t,o,h,l]=rows[i]!;
    const b:Candle=[t,o,h,l,rows[i+tf-1]![4],0,tf,0];
    for(let k=i;k<i+tf;k++){
      const r=rows[k]!;
      b[2]=Math.max(b[2],r[2]); b[3]=Math.min(b[3],r[3]); b[5]+=r[5]; b[7]!+=r[7]!;
    }
    out.push(b);
  }
  return out;
}
const tick=(p:number)=>Math.round(p*10)/10;
export function signal(m:Mode,bars:Candle[],cash:Candle[],i:number){
  const [t,o,h,l,price,v,,buy]=bars[i-1]!, time=t+m.tf*MIN;
  let high=-Infinity,low=Infinity,pv=0,vol=0,atr=0,obv=0;
  for(let j=i-21;j<i-1;j++){
    const b=bars[j]!,prev=bars[j-1]![4];
    high=Math.max(high,b[2]);low=Math.min(low,b[3]);
    vol+=b[5];pv+=b[5]*(b[2]+b[3]+b[4])/3;
    obv+=Math.sign(b[4]-prev)*b[5];
    if(j>=i-15)atr+=Math.max(prev,b[2])-Math.min(prev,b[3]);
  }
  atr/=14;
  const vwap=vol?pv/vol:price, ratio=vol?v*20/vol:0;
  const flow=2*buy!-v,spot=2*cash[i-1]![7]!-cash[i-1]![5];
  const impulse=Math.sign(price-vwap), side=m.kind==='fade'?-impulse:impulse;
  const pattern=impulse>0?price>high:price<low;
  const floor=m.tf===1?.004:m.tf===5?.007:0;
  let perpHour=0,cashHour=0;
  if(m.kind==='break' && pattern && ratio>=m.volume && h-l>=price*floor || i===bars.length){
    for(let k=i-60/m.tf;k<i;k++){
      perpHour+=2*bars[k]![7]!-bars[k]![5];
      cashHour+=2*cash[k]![7]!-cash[k]![5];
    }
  }
  const checks=[pattern && (price-o)*impulse>0,ratio>=m.volume,flow*impulse>0,spot*impulse>0,
    atr>0 && h-l>=price*floor && (h-l)/price<.035];
  if(m.kind==='break')checks.push(perpHour*cashHour<0);
  const entry=tick(m.kind==='fade'?o:side>0?h+atr*.2:l-atr*.2);
  const risk=Math.max(price*(m.tf===1?.006:.007),atr*m.width);
  const plan:Plan|null=checks.every(Boolean)?{time,side,entry,stop:tick(entry-side*risk),target:tick(entry+side*risk*m.reward)}:null;
  return {time,price,side,perpHour,cashHour,vwap,atr,ratio,flow,spot,high,low,obv,checks,plan,range:(h-l)/price};
}
export const expiry=(m:Mode,p:Plan)=>p.time+MIN*(1+Math.max(3,m.tf*2));
export function execute(m:Mode,p:Plan,rows:Candle[],fees:Funding[],now:number):Fill{
  const {entry,stop,target,side,time}=p;
  const cancel=expiry(m,p), deadline=time+m.hold*MIN;
  let filled:number|undefined;
  for(const [t,o,h,l,c] of rows){
    if(t<time+MIN)continue;
    if(t>=now || t>=deadline || (!filled && t>=cancel))break;
    if(!filled){
      if((o-entry)*side>=0)return {...p,end:cancel,state:'expired',net:null};
      if(side>0?h<entry:l>entry)continue;
      filled=t;
    }
    const end=t+MIN;
    const loss=side>0?l<=stop:h>=stop;
    const win=t===filled? end<=now && (c-target)*side>=0:side>0?h>=target:l<=target;
    if(!loss && !win && (end!==deadline || end>now))continue;
    const exit=loss?(side>0?Math.min(stop,o):Math.max(stop,o)):win?target:c;
    let cost=0;
    for(const f of fees)if(f.time>filled && f.time<end)cost+=f.cost;
    return {...p,filled,end,exit,state:loss?'stop':win?'target':'timeout',net:returns(p,exit,cost)};
  }
  return {...p,filled,state:filled?'open':now>=cancel?'expired':'pending',end:filled?deadline:cancel,net:null};
}
export function run(m:Mode,bars:Candle[],cash:Candle[],minutes:Candle[],fees:Funding[],now:number){
  const trades:Fill[]=[];
  let busy=0;
  for(let i=Math.max(22,60/m.tf);i<=bars.length;i++){
    const time=bars[i-1]![0]+m.tf*MIN;
    if(time<busy)continue;
    const p=signal(m,bars,cash,i).plan;
    if(!p)continue;
    const offset=(time-minutes[0]![0])/MIN;
    const r=execute(m,p,minutes.slice(offset,offset+m.hold),fees,now);
    if(r.state!=='expired')trades.push(r);
    busy=r.end;
  }
  return trades;
}
