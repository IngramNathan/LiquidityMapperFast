import {lanes,lossLimit,netAt,type Price,type Trade} from './book.mts';
import {HOUR,returns,type Funding} from './model.mts';
const fmt=(x:number,n=1)=>x.toLocaleString('en-US',{minimumFractionDigits:n,maximumFractionDigits:n});
const sign=(x:number)=>x>0?'up':x<0?'down':'';
const pct=(x:number,n=2)=>(x>0?'+':'')+fmt(x*100,n)+'%';
const clock=(ms:number,date=false)=>new Date(ms+8*HOUR).toISOString().slice(date?5:11,19).replace('T',' ');
const duration=(n:number)=>n<120000?n/1000+' 秒':n<HOUR?n/60000+' 分钟':n<24*HOUR?n/HOUR+' 小时':n/24/HOUR+' 天';
const timeLeft=(n:number)=>n<=0?'结算中':n<HOUR?Math.floor(n/60000)+'分'+Math.floor(n%60000/1000)+'秒':Math.floor(n/HOUR)+'时'+Math.floor(n%HOUR/60000)+'分';
const badge=(r:Trade)=>`<b class="side ${sign(r.side)}">${r.side>0?'↗ 多仓':'↘ 空仓'}</b>`;
const reasons={
 burst:'8 秒放量 · 多所主动成交与现货同向',lead:'现货净量占优 · 永续从反向转为跟随',
 absorb:'主动成交未能推价 · 反向资金接力',pivot:'放量越过成交密集区 · 大单确认',
 drift:'连续收在均价同侧 · 小时净量确认',pull:'回踩均价后收回 · OBV 确认',
 swing:'4 小时量价同向 · 现货与永续确认',day:'24 小时量价同向 · 现货与永续确认',
 week:'7 天量价同向 · 现货与永续确认'
};
const kind=(r:Trade)=>lanes[r.id].group==='秒级'?'高频实验':lanes[r.id].group;
const value=(name:string,v:string,cls='')=>`<div><small>${name}</small><strong class="${cls}">${v}</strong></div>`;
function card(r:Trade,now:number,price:number,fees:Funding[]){
 const lane=lanes[r.id],floating=netAt(r,price,now,fees);
 const plan={...r,time:r.filled};
 const win=returns(plan,r.target),loss=returns(plan,r.stop);
 const pos=Math.min(100,Math.max(0,100*(price-r.stop)/(r.target-r.stop)));
 const start=100*(r.entry-r.stop)/(r.target-r.stop);
 return `<section class="holding">
 <div class="line"><div class="position-title">${badge(r)}<h2>${lane.name}</h2><small>${kind(r)} · ${duration(lane.hold)}</small></div>
 <div class="profit ${sign(floating)}"><small>浮动净收益</small>${pct(floating,3)}</div></div>
 <small class="basis">${reasons[r.id]}</small>
 <div class="position-grid">
 ${value('开仓价',fmt(r.entry))}
 ${value('止盈 '+pct(win),fmt(r.target),'up')}
 ${value('止损 '+pct(loss),fmt(r.stop),'down')}
 ${value('净盈亏比',fmt(win/-loss,2)+' : 1')}
 ${value('最晚平仓',clock(r.deadline,lane.hold>=24*HOUR),'deadline')}
 </div>
 <div class="meter"><span style="left:${start}%"></span><i style="left:${pos}%"></i></div>
 <div class="line tail"><small>${clock(r.filled,lane.hold>=24*HOUR)} 开仓 · 本金 ${fmt(lane.weight*100,1)}% · 1×</small><small>剩余 ${timeLeft(r.deadline-now)}</small></div>
 </section>`;
}
export function positionsView(book:Trade[],now:number,price:Price,fees:Funding[],healthy:boolean){
 const open=book.filter(t=>t.state==='open').sort((a,b)=>a.deadline-b.deadline);
 const pending=book.filter(t=>t.state==='pending');
 const closed=book.filter(t=>t.net!==null).sort((a,b)=>b.end-a.end);
 const gaps=book.filter(t=>t.state==='gap').length;
 const weighted=(rows:Trade[])=>rows.reduce((s,t)=>s+t.net!*lanes[t.id].weight,0);
 const groups=['秒级','短线','长线'];
 const total=weighted(closed);
 const count=(d:number)=>open.filter(t=>t.side===d).length;
 const limit=lossLimit(book,now);
 const recent=closed.slice(0,12).map(r=>`<tr><td>${clock(r.end)}</td><td>${lanes[r.id].name}</td><td>${badge(r)}</td><td>${fmt(r.entry)}</td><td>${fmt(r.exit)}</td><td>${r.state==='stop'?'止损':r.state==='target'?'止盈':'到期'}</td><td class="${sign(r.net!)}">${pct(r.net!,3)}</td></tr>`).join('');
 return `<article class="portfolio" data-at="${now}" data-until="${now+10000}">
 <div class="line instrument"><div class="position-title"><strong class="coin">₿</strong><b>BTC / USDT</b><span class="tag">永续</span><strong>${fmt(price.value)}</strong></div><small>北京时间 ${clock(now)} · 逐秒模拟</small></div>
 <div class="line headline"><div class="position-title"><h1>当前持仓 <strong>${open.length}</strong></h1><b class="up">${count(1)} 多</b><b class="down">${count(-1)} 空</b></div>
 <div class="net"><small>24H 平仓 · ${closed.length} 笔</small><b class="${sign(total)}">${pct(total,Math.abs(total)<.00001?5:3)}</b></div></div>
 ${!healthy||limit?`<p class="amber">${limit?'24 小时累计净亏损触及本金 1%':'行情复核中'}，暂停新开仓</p>`:''}
 ${open.map(t=>card(t,now,price.value,fees)).join('')}
 ${pending.map(t=>`<div class="line queued">${badge(t)}<b>${lanes[t.id].name}</b><small>等待成交 · ${clock(t.at+8000)} 后撤销</small></div>`).join('')}
 ${!open.length&&!pending.length?`<section class="empty"><h2>当前空仓</h2><small>${healthy&&!limit?'逐秒检查入场条件':'暂停新开仓'}</small></section>`:''}
 <div class="line summary-line"><small>触价或到期平仓 · 白点为最新价，竖线为开仓价</small><small>高频实验回放亏损 · 仅模拟，已扣交易成本</small></div>
 <details id="recent"><summary>最近平仓${closed.length?'　'+clock(closed[0]!.end)+' · '+lanes[closed[0]!.id].name+'　'+pct(closed[0]!.net!,3):''}</summary>
 ${recent?`<div class="scroll"><table><thead><tr><th>平仓</th><th>策略</th><th>方向</th><th>入场</th><th>退出</th><th>原因</th><th>净收益</th></tr></thead><tbody>${recent}</tbody></table></div>`:'<p>暂无平仓记录</p>'}
 </details>
 <details id="totals"><summary>24 小时分组表现</summary>
 <div class="scroll"><table><thead><tr><th>组别</th><th>持仓</th><th>已平仓</th><th>胜率</th><th>本金净收益</th></tr></thead><tbody>
 ${groups.map(g=>{
   const rows=closed.filter(t=>lanes[t.id].group===g),sum=weighted(rows);
   return `<tr><td>${g==='秒级'?'高频实验':g}</td><td>${open.filter(t=>lanes[t.id].group===g).length}</td><td>${rows.length}</td><td>${rows.length?fmt(100*rows.filter(t=>t.net!>0).length/rows.length)+'%':'—'}</td><td class="${sign(sum)}">${pct(sum,4)}</td></tr>`;
 }).join('')}</tbody></table></div>
 <p>已按每笔本金占比加权，未复利。${gaps} 笔因记录缺失无法确认，未计盈亏。</p></details>
 </article>`;
}
