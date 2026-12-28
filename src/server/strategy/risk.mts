/** Fractions of equity. Freeze the allocation when accepting a plan.
 * Exposure is notional/equity. Leverage sets the initial margin requirement.
 * The stop estimate includes two-sided friction and a 5 bp execution buffer.
 * Gaps and future funding can exceed this estimate. */
import {returns,type Plan} from './model.mts';
export interface Account {equity:number; peak:number; history?:number[]}
export const initial:Account={equity:1,peak:1};
export const cap=.6;
export const stagedCap=1.5;
export const policy={risk:.0175,throttle:true};
// Higher-risk paper model. Margin, stop and daily loss limits are separate.
export const growth={leverage:10,cap:3,risk:.10,pause:.15};
export function growthBrake(account:Account){
 const dd=1-account.equity/account.peak;
 return dd>=.35-1e-12 ? .25 : dd>=.20-1e-12 ? .5 : 1;
}
export function scale(account:Account,throttle=true,staged=false){
 const dd=1-account.equity/account.peak;
 const brake=!throttle?1:dd>=.1-1e-12?.15:dd>=.07-1e-12?.35:dd>=.04-1e-12?.7:1;
 const prior=account.history??[];
 const reduced=prior.length<40||prior.reduce((s,t)=>s+t,0)<=0;
 return {reduced,brake,factor:brake*(reduced?(staged?.4:.25):1)};
}
export function size(plan:Plan,account:Account,config=policy,staged=false){
 const loss=-returns(plan,plan.stop);
 const rr=returns(plan,plan.target)/loss;
 const {factor,brake:throttle}=scale(account,config.throttle,staged);
 const budget=config.risk;
 const exposure=Math.min(staged?stagedCap:cap,budget/(loss+.0005))*factor*Math.min(1,Math.max(0,rr)/1.05);
 const leverage=Math.max(1,Math.ceil(exposure/.3));
 return {rr,exposure,leverage,margin:exposure/leverage,risk:exposure*loss,throttle};
}
export type Sizing=ReturnType<typeof size>;
export function realize(account:Account,sizing:Sizing,net:number|null):Account{
 if(net===null)return account;
 const equity=account.equity*(1+sizing.exposure*net);
 return {equity,peak:Math.max(account.peak,equity),history:[...(account.history??[]),net].slice(-40)};
}
export function suspended(rows:{end:number;net:number|null;sizing:Sizing;wallet?:{basis:number;before?:number}}[],time:number,limit=.02){
 let change=1;
 for(let i=rows.length-1;i>=0;i--){
   const r=rows[i]!;
   if(r.net===null)continue;
   if(r.end<=time-86400000){
     if(!r.wallet)break;
     continue; // Two orders may settle in the opposite order.
   }
   change*=1+r.net*r.sizing.exposure*(r.wallet?r.wallet.basis/r.wallet.before!:1);
 }
 return change<=1-limit;
}
