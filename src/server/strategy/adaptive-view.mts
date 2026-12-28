import {nodeContext,protection,cadence,active,expires,pnl,average,addPrice,addUntil,firstPct,addPct,cooldown,crossLeverage,minimumMove,rangeWindow,type Regime,type Order,type Rule} from './adaptive.mts';
import {crossStep} from './cross.mts';
import {settleMinute,accountReturn,unlockAt,remainingBudget} from './portfolio.mts';
import {initial,scale,cap,stagedCap,policy,growth,growthBrake,type Account} from './risk.mts';
import {blocked,day,type Frame} from './positions.mts';
import {MIN} from './fast.mts';
import {HOUR,stats,type Funding} from './model.mts';
import type {Live} from './market.mts';
import type {Study} from './forward.mts';
import type {Candle} from '../../shared/series.ts';

type Snapshot=Parameters<typeof blocked>[1]&Pick<Live,'mid'>&{mark?:number;minute:Live['minute']|undefined};
const fmt=(x:number,n=1)=>x.toLocaleString('en-US',{minimumFractionDigits:n,maximumFractionDigits:n});
const sign=(x:number)=>x>0?'up':x<0?'down':'';
const pct=(x:number,n=2)=>(x>0?'+':'')+fmt(x*100,n)+'%';
const clock=(t:number,date=false)=>new Date(t+8*HOUR).toISOString().slice(date?5:11,19).replace('T',' ');
const levels={prior:'前日高低收回',middle:'穿越日内中线',edge:'突破日内区间'};
const title=(rule:Rule)=>rule.micro?rule.micro+' 分钟 · 小波段'+(rule.flow==='split'?'背离':'震荡'):rule.level?'5 分钟 · '+levels[rule.level]:rule.range?'5 分钟 · 震荡反转':rule.tf===5?'5 分钟 · 放量反转':'1 小时 · 密集区回踩';
const regimes:Record<Regime,string>={bull:'偏多',bear:'偏空',range:'震荡'};
function ticket(r:Order){
 if(!r.hour)return title(r.rule);
 const {regime,pattern}=r.hour;
 const counter=regime!=='range'&&regime!==(r.side===1?'bull':'bear');
 const name=pattern==='reclaim'?(r.side===1?'扫低收回':'扫高回落'):counter?'逆势回踩':'密集区回踩';
 return '1 小时 · '+regimes[regime]+' · '+name;
}
const badge=(r:Order)=>`<b class="side ${sign(r.side)}">${r.side>0?'↗ 做多':'↘ 做空'}</b>`;
const labels={pending:'待触发',open:'持仓中',expired:'撤销',protect:'利润回撤',reverse:'结构失效',target:'目标止盈',stop:'硬止损',margin:'全仓风险退出'};
const mode=(r:Order)=>(r.rule.bybit?'Bybit ':'币安 ')+(r.rule.cross?'全仓 ':'逐仓 ')+r.sizing.leverage+'×';
const value=(name:string,v:string,cls='')=>`<div><small>${name}</small><strong class="${cls}">${v}</strong></div>`;
const metric=(n:number)=>`<b class="${sign(n)}">${pct(n,3)}</b>`;

const amount=(fraction:number,signed=true)=>`<span data-cash="${fraction}"${signed?' data-signed':''}>${signed&&fraction>0?'+':''}${fmt(fraction*10000,2)}</span>`;
function entryCondition(r:Order,now:number){
 const buy=r.side===1;
 if(r.rule.kind!=='node')return '等价格'+(buy?'向上':'向下')+'触及 '+fmt(r.entry)+'，跳过触发价不追价';
 if(now<r.time+MIN)return '生效时须'+(buy?'高于 ':'低于 ')+fmt(r.entry)+' 才能挂单';
 return '等价格'+(buy?'向下':'向上')+'穿过限价 0.01%';
}
function cancelled(r:Order){
 if(r.rule.kind!=='node')return '开盘已到或越过触发价，不追价';
 return '只挂单模式，会立即'+(r.side===1?'买入':'卖出')+'，已撤销';
}
function card(r:Order,market:Snapshot,fees:Funding[],provisional:boolean,equity:number,funds:number){
 const {mid:price,now}=market;
 const avg=average(r);
 const floating=pnl(r,price,now,fees),pending=r.state==='pending';
 const win=pnl(r,r.target,now,pending?[]:fees),loss=pnl(r,r.stop,now,pending?[]:fees);
 const pos=Math.min(100,Math.max(0,100*(price-r.stop)/(r.target-r.stop)));
 const start=100*(avg-r.stop)/(r.target-r.stop);
 const risk=Math.abs(r.entry-r.stop);
 const threshold=r.entry-r.side*risk*.7;
 const guard=protection(r.rule);
 const trigger=(r.peak-r.entry)*r.side>=risk*guard.start;
 const watch=trigger?r.peak-r.side*risk*guard.giveback:r.entry+r.side*risk*guard.start;
 const basis=(r.wallet?.basis??equity)/equity;
 const {leverage}=r.sizing;
 const exposure=r.sizing.exposure*basis,margin=r.sizing.margin*basis,planned=r.sizing.risk*basis;
 const cash=(net:number)=>amount(net*exposure*equity);
 const reason=r.rule.micro?(r.rule.flow==='split'?'穿越成交密集区 · 现货主动量支持方向，永续反向':'30 分钟震荡 · 成交密集区回踩'):r.rule.level?'现货主动量支持方向 · 永续反向 · 回踩限价':r.rule.range?'小时震荡 · 振幅至少 3 ATR · 反穿开盘价':r.rule.tf===5?'放量突破后反穿开盘价 · 现货与永续主动量同向':
   r.hour?.pattern==='reclaim'?'顺势 · 扫过 24 小时极值后收回并越过 K 线中点':'穿越 24 小时成交密集区 · 永续主动净量未逆向 · 回踩限价';
 const n=r.ladder?.added.length??0;
 const finished=r.action||!pending&&now>=addUntil(r)+MIN;
 return `<section class="holding">
 <div class="line"><div class="position-title">${badge(r)}<h2>${ticket(r)}</h2></div>
 ${pending?`<b class="amber">${now<r.time+MIN?'等待生效':'等待触发'}</b>`:`<div class="profit ${sign(floating)}"><small>${r.wallet?'本单浮盈亏':'账户浮盈亏'}</small>${pct(floating*exposure,3)}</div>`}</div>
 <small class="basis"><span title="首仓目标 ${fmt(Math.abs(r.target-r.entry)/risk)}R">目标价差 ${fmt(Math.abs(r.target-avg))} 美元</span> · ${reason}${provisional?' · <b class="amber">盘中触价，待收盘复核</b>':''}</small>
 <div class="position-grid">
 ${value(pending?r.rule.kind==='node'?'挂单价':'触发价':r.ladder?'持仓均价':'开仓价',fmt(avg))}
 ${value('止盈价',fmt(r.target),'up')}
 ${value('硬止损价',fmt(r.stop),'down')}
 ${value('净盈亏比',win>0&&loss<0?fmt(win/-loss,2)+' : 1':'—')}
 ${value(pending?'撤单时间':'开仓分钟',clock(pending?expires(r):r.filled,true).slice(0,-3),'deadline')}
 </div>
 <div class="cash-view">
 <small>按${pending?'首仓成交':'当前仓位'}估算 · USDT</small>
 ${value(pending?'首仓保证金':'现在平仓',pending?amount(margin*equity,false):cash(floating),pending?'':sign(floating))}
 ${value('到止盈价',cash(win),sign(win))}
 ${value('到止损价',cash(loss),sign(loss))}
 </div>
 <div class="allocation">
 ${value(pending?'首仓名义仓位':'名义仓位',fmt(exposure*100,2)+'%')}
 ${value(r.rule.cross?'保证金模式':'逐仓杠杆',r.rule.cross?mode(r):leverage+'×')}
 ${value('保证金占比',fmt(margin*100,2)+'%')}
 ${value('止损风险',fmt(planned*100,2)+'%','amber')}
 </div>
 ${r.rule.cross?`<div class="cash-view">
 <small>${pending?'计划首仓':'按成交均价'} · USDT${market.mark?'　标记价 '+fmt(market.mark!):''}</small>
 ${value('持仓金额',amount(exposure*equity,false))}
 ${value('初始保证金',amount(margin*equity,false))}
 ${value('账户权益估计',amount(funds,false))}
 </div>`:''}
 ${r.ladder?`<div class="line stages"><b>加仓 ${n} / 3</b>
 <small>计划上限 ${fmt(100*r.ladder.max*basis,2)}%</small>
 ${[0,1,2,3].map(i=>`<span class="${!pending&&i<=n?'up':finished?'':i===n+1&&!pending?'amber':''}">${i?'第 '+i+' 档':'首仓'}　${fmt(i?addPrice(r,i):r.entry)} · ${i?addPct(r):firstPct(r)}%${!pending&&i<=n?' ✓':finished?' 已撤':''}</span>`).join('')}</div>
 ${!pending&&!finished&&n<3?`<small>下档最早 ${clock((r.ladder.added.at(-1)??r.filled)+MIN)} · 加仓截止 ${clock(addUntil(r)+MIN)}</small>`:''}`:''}
 <div class="meter"><span style="left:${start}%"></span><i style="left:${pos}%"></i></div>
 <div class="line tail"><small>${pending?'生效 '+clock(r.time+MIN)+' · '+entryCondition(r,now):r.rule.exit==='fixed'?'固定止盈止损':r.action?labels[r.action]+' · '+clock(r.execute)+' 执行':'动态退出 · 失效观察位 '+fmt(threshold)+' · '+(trigger?'回撤观察位 ':'保护启动位 ')+fmt(watch)}</small>
 <small>${pending?'目标账户净收益 '+pct(win*exposure):'合约净收益 '+pct(floating,3)}</small></div></section>`;
}
function ledger(rows:Order[]){
 if(!rows.length)return '<p>暂无已确认平仓</p>';
 return `<div class="scroll"><table><thead><tr><th>开仓分钟</th><th>平仓分钟</th><th>策略</th><th>方向</th><th>持仓均价</th><th>加仓次数</th><th>退出</th><th>持有</th><th>原因</th><th>名义仓位</th><th>模式与杠杆</th><th>止损风险</th><th>合约净收益</th><th>账户净收益</th></tr></thead><tbody>${rows.slice().reverse().map(r=>
 `<tr><td>${clock(r.filled,true).slice(0,-3)}</td><td>${clock(r.end,true).slice(0,-3)}</td><td>${ticket(r)}</td><td>${badge(r)}</td><td>${fmt(average(r))}</td><td>${r.ladder?.added.length??0}</td><td>${fmt(r.exit)}</td><td>${(r.end-r.filled)/MIN} 分</td><td>${labels[r.state]}</td><td>${fmt(100*r.sizing.exposure,2)}%</td><td>${mode(r)}</td><td>${fmt(100*r.sizing.risk,2)}%</td><td>${metric(r.net!)}</td><td>${metric(accountReturn(r)!)}</td></tr>`).join('')}</tbody></table></div>`;
}
const article=(now:number,fill?:Order)=>`<article class="portfolio" data-at="${now}" data-until="${now+18000}"${fill?` data-fill="${fill.filled}" data-summary="${clock(fill.filled,true).slice(0,-3)} · ${fill.side>0?'多':'空'} · 首仓 ${fmt(fill.entry)} · ${labels[fill.state]}"`:''}>`;
const accountStats=(rows:Order[])=>stats(rows.slice().sort((a,b)=>a.end-b.end).map(r=>({net:accountReturn(r)})));
type Prices={bybit:Candle[];binance:Candle[]};
function missedOrders(rows:Order[],now:number,prices:Prices){
 const missed=rows.filter(r=>r.state==='expired'&&r.end>now-day);
 if(!missed.length)return '';
 return `<details id="missed"><summary>近 24 小时未成交 · ${missed.length} 笔</summary>
 <div class="scroll"><table><thead><tr><th>信号</th><th>生效</th><th>撤销</th><th>市场</th><th>方向</th><th>计划价</th><th>未成交原因</th></tr></thead><tbody>${missed.reverse().map(r=>{
   const bars=r.rule.bybit?prices.bybit:prices.binance;
   const start=r.time+MIN,first=bars[0]![0],end=(r.end-first)/MIN;
   const limit=r.rule.kind==='node';
   let why:string;
   if(r.end<expires(r)){
     const open=bars[end]![1];
     const relation=open===r.entry?'等于':open>r.entry?'高于':'低于';
     const price=limit?r.side===1?'买入限价':'卖出限价':'触发价';
     why='开盘 '+fmt(open)+' '+relation+price+'，'+(limit?cancelled(r):'不追价');
   }else{
     // The observation minute and the opening print at expiry are ineligible.
     const high=(r.side===1)!==limit;
     const values=bars.slice((start-first)/MIN,end).map(b=>b[high?2:3]);
     const best=high?Math.max(...values):Math.min(...values);
     const gap=(r.entry-best)*(high?1:-1);
     why=(high?'最高 ':'最低 ')+fmt(best)+(gap>0?'，还差 '+fmt(gap):'，未穿过挂单价 0.01%');
   }
   return `<tr><td>${clock(r.time,true).slice(0,-3)}</td><td>${clock(start).slice(0,-3)}</td><td>${clock(r.end).slice(0,-3)}</td><td>${r.rule.bybit?'Bybit':'币安'}</td><td>${badge(r)}</td><td>${fmt(r.entry)}</td><td>${why}</td></tr>`;
 }).join('')}</tbody></table></div></details>`;
}
export function dashboard(rows:Order[],market:Snapshot,fees:Funding[],frames:Frame[],account:Account=initial,prices?:Prices){
 const {now,minute,mid}=market;
 const orders=rows.filter(active),accepted=orders[0];
 if(!minute&&orders.some(r=>now>=r.time+MIN))throw Error('Missing live order minute');
 const mark=market.mark?{low:market.mark,high:market.mark}:undefined;
 const preview=!minute?orders:accepted?.wallet?settleMinute(orders,minute,fees,account,mark,false).rows:
   orders.map(r=>crossStep(r,minute,fees,false,mark));
 const open=preview.filter(r=>r.state==='open');
 const funds=open.reduce((v,r)=>v+(r.wallet?.basis??account.equity)*r.sizing.exposure*pnl(r,market.mark??mid,now,fees),account.equity);
 const cross=frames.some(f=>f.rule.cross);
 const closed=rows.filter(t=>t.net!==null).sort((a,b)=>a.end-b.end);
 const recent=closed.filter(t=>t.end>now-day);
 const total=accountStats(recent).total;
 const highRisk=frames.some(f=>f.rule.growth);
 const bybit=frames.some(f=>f.rule.bybit);
 const pause=account.equity===0?'模拟本金已耗尽':blocked(rows,market,highRisk);
 const staged=frames.some(f=>f.rule.staged);
 const previous=scale(account,true,staged);
 const brake=highRisk?growthBrake(account):previous.brake;
 const factor=highRisk?brake:previous.factor;
 const limit=highRisk?growth.cap:staged?stagedCap:cap;
 const budget=frames.some(f=>f.rule.extension)?.075:bybit?.05:highRisk?growth.risk:policy.risk;
 const count=account.history?.length??0;
 const phase=highRisk?'波段':count<40?'起步 '+count+' / 40':previous.reduced?'近 40 笔减仓':'常规仓位';
 const last=rows.at(-1);
 const paired=frames.some(f=>f.rule.micro);
 const status=(slot:number)=>{
   const order=orders.find(r=>(r.wallet?.slot??0)===slot);
   if(order)return labels[order.state];
   const prev=rows.filter(r=>(r.wallet?.slot??0)===slot).at(-1);
   if(prev&&unlockAt(prev)>now)return '冷却至 '+clock(unlockAt(prev));
   if(pause)return '暂停';
   const {size,risk}=remainingBudget(account,orders);
   if(size<.05||risk<=.05*.0019)return '等待额度';
   return '监测中';
 };
 const unlock=!paired&&last?.filled&&last.end?last.end+MIN+cooldown(last.rule.tf):0;
 const next=Math.min(...frames.map(f=>f.b.at(-1)![0]+2*f.rule.tf*MIN));
 const wait=pause?'暂停新开仓':unlock>now?'冷却至 '+clock(unlock):'下次检查 '+clock(next)+' · 无有效挂单';
 const fill=rows.filter(r=>r.filled).sort((a,b)=>b.filled-a.filled)[0];
 const since=closed.at(-1)?.end;
 const flatMinutes=since?Math.floor((now-since)/MIN):0;
 return `${article(now,fill)}
 <div class="line instrument"><div class="position-title"><strong class="coin">₿</strong><b>BTC / USDT</b><span class="tag">${bybit&&(!accepted||accepted.rule.bybit)?'Bybit ':''}永续</span><strong>${fmt(mid)}</strong></div><small>${cross?'新单 · 全仓 '+(highRisk?growth.leverage:crossLeverage)+'×　':''}北京时间 ${clock(now)} · ${highRisk?'<b class="amber">高风险模拟</b>':'模拟盘'}</small></div>
 <div class="line headline"><div class="position-title"><h1>当前持仓 <strong>${open.length}</strong></h1></div>
 <div class="net"><small>24H 本金 · ${recent.length} 笔</small>${metric(total)}</div></div>
 ${pause?`<p class="amber">${pause}，暂停新开仓</p>`:''}
 ${paired||orders.length>1?`<div class="line watch"><b>原策略 · ${status(0)}　小波段 · ${status(1)}</b><small>共用本金 · 最多 2 笔${orders.length?'　账户权益估计 '+amount(funds,false)+' USDT':''}</small></div>`:''}
 ${preview.length?preview.map((r,i)=>active(r)?card(r,market,fees,r!==orders[i],account.equity,funds):`<section class="empty"><h2>${labels[r.state]} · 待收盘复核</h2>${r.exit?fmt(r.exit):''}</section>`).join(''):
 `<section class="empty"><h2>当前空仓${flatMinutes?' · '+Math.floor(flatMinutes/60)+' 小时 '+flatMinutes%60+' 分':''}</h2><small>${wait}</small>${last?.state==='expired'?`<small class="basis">上次挂单 ${clock(last.time,true).slice(0,-3)} · ${last.side===1?'做多':'做空'} ${fmt(last.entry)} · ${last.end>=expires(last)?'到期未成交':cancelled(last)}</small>`:''}</section>`}
 ${prices?missedOrders(rows,now,prices):''}
 <div class="line realized"><span>累计已实现 <b class="${sign(account.equity-1)}">${amount(account.equity-1)} USDT</b> ${metric(account.equity-1)}</span><span>已实现余额 <b>${amount(account.equity,false)} USDT</b></span></div>
 <div class="line summary-line"><small>已实现回撤 ${fmt(100*(1-account.equity/account.peak),2)}%</small><small>下单上限 · ${phase}${brake<1?' · 回撤降仓':''}　名义仓位 ${fmt(100*limit*factor)}%　风险预算 ${fmt(100*budget*factor,2)}%</small></div>
 <section>${frames.some(f=>f.rule.swing)?'<div class="line watch"><b>波段优先</b><small>按现价最小目标约 '+fmt(minimumMove(mid))+' 美元</small></div>':''}
 ${paired?'<div class="line watch"><b>小波段 · 回踩限价</b><small>15 / 30 / 60 分钟背离 · 30 分钟震荡</small></div>':''}
 ${frames.some(f=>f.rule.range&&!f.rule.micro)?'<div class="line watch"><b>震荡反转 · '+(rangeWindow(frames.find(f=>f.rule.tf===60),now)?'监测中':'等待震荡')+'</b><small>每 5 分钟检查</small></div>':''}
 ${highRisk?'<div class="line watch"><b>现货与永续反向</b><small>前日高低点 · 24 小时中线和边界</small></div>':''}
 ${bybit?'<div class="line watch"><b>币安信号</b><small>按收盘价差换算到 Bybit · 价差超过 0.2% 暂停新单</small></div>':''}
 ${frames.filter(f=>!f.rule.range&&!f.rule.level).reverse().map(({rule,b,s})=>{
   const last=b.at(-1)!,spot=s.at(-1)!;
   const ratio=last[5]?2*last[7]!/last[5]-1:0;
   const next=last[0]+rule.tf*2*MIN;
   if(rule.tf===60){
     const {poc,spot:cash,perp,regime}=nodeContext(b,s,b.length+1);
     return `<div class="line watch"><b>1 小时 · ${regimes[regime]}行情</b><small>下次收盘 ${clock(next)}</small>
     <small>24 小时成交密集区中心　<b>${poc?fmt(poc):'—'}</b></small></div>
     <div class="line watch"><small>上根收盘　${fmt(last[4])}</small>
     <small>4 小时主动净量　现货 <b class="${sign(cash)}">${fmt(cash)}</b>　永续 <b class="${sign(perp)}">${fmt(perp)}</b> BTC</small></div>`;
   }
   const prior=b.slice(-21,-1),mean=prior.reduce((n,k)=>n+k[5],0)/20;
   const high=Math.max(...prior.map(k=>k[2])),low=Math.min(...prior.map(k=>k[3]));
   const range=(last[2]-last[3])/last[4],volume=mean?last[5]/mean:0;
   return `<div class="line watch"><b>${title(rule)}</b><small>下次收盘 ${clock(next)}</small><small>永续净量占比 <b class="${sign(ratio)}">${pct(ratio,1)}</b>　现货净量 ${fmt(2*spot[7]!-spot[5])} BTC</small></div>
   <div class="line watch"><small>前 20 根区间　${fmt(low)} – ${fmt(high)}</small><small>收盘 ${fmt(last[4])}</small>
   <small>振幅 ${fmt(range*100,2)}%　量比 ${fmt(volume,2)}×</small></div>`;
 }).join('')}</section>
 <details id="recent"><summary>新版模拟平仓 · 近 90 天 ${closed.length} 笔</summary>${ledger(closed)}</details>
 <details id="totals"><summary>跨所订单流 · 15 分钟</summary><p>永续净主动成交 ${fmt(market.delta,0)} USD　≥ 10 万美元大单净额 ${fmt(market.large,0)} USD　覆盖 ${market.active} 家　持仓量 1 小时 ${pct(market.oi)}　盘口失衡 ${pct(market.balance)}</p></details></article>`;
}
function studyView(study:Study){
 const books=[study.control,study.filtered];
 const names=['价格对照','大单确认'];
 const since=Math.max(study.started,study.control.cursor-365*day);
 const date=new Date(since+8*HOUR).toISOString().slice(0,16).replace('T',' ');
 return `<details id="forward"><summary>大单能提高胜率吗？查看实验记录</summary><small>北京时间 ${date} 起 · 不计入主策略</small>
 <div class="scroll"><table><thead><tr><th>开仓条件</th><th>状态</th><th>胜 / 平仓</th><th>胜率</th><th>净收益</th><th>平仓回撤</th></tr></thead><tbody>
 ${books.map((book,i)=>{
   const a=accountStats(book.rows);
   const order=book.rows.find(active);
   return `<tr><td>${names[i]}</td><td>${order?labels[order.state]:'空仓'}</td><td>${a.wins} / ${a.count}</td><td>${a.count?fmt(100*a.wins/a.count,2)+'%':'—'}</td><td>${a.count?metric(a.total):'—'}</td><td>${a.count?fmt(a.drawdown*100,2)+'%':'—'}</td></tr>`;
 }).join('')}</tbody></table></div>
 <small class="basis">只统计实验开始后近 365 天已平仓的模拟交易。</small>
 <details id="flowRules"><summary>对照条件与成交记录</summary>
 <p>5 分钟放量扫过前 20 根高低点后收回，等待价格向反转方向突破信号 K 线。两组均使用首个有效快照、相同风控和三档加仓。确认组还要求跨所近 15 分钟单笔 ≥ 10 万美元的主动成交净额与入场同向。</p>
 <p>仅看价格的规则在 2,551 天回测中亏损 49.11%。大单数据从实验开始时记录，不补历史交易，不触发开仓提醒。</p>
 ${books.map((book,i)=>{
   const closed=book.rows.filter(r=>r.net!==null).slice(-20).reverse();
   if(!closed.length)return '';
   return `<h2>${names[i]} · 最近 ${closed.length} 笔</h2><div class="scroll"><table><thead><tr><th>观察时间</th><th>大单净额 USD</th><th>方向</th><th>开仓分钟</th><th>均价</th><th>退出</th><th>账户净收益</th></tr></thead><tbody>
   ${closed.map(r=>`<tr><td>${clock(r.observed!.at,true)}</td><td>${fmt(r.observed!.large,0)}</td><td>${badge(r)}</td><td>${clock(r.filled,true).slice(0,-3)}</td><td>${fmt(average(r))}</td><td>${fmt(r.exit)}</td><td>${metric(r.net!*r.sizing.exposure)}</td></tr>`).join('')}</tbody></table></div>`;
 }).join('')}</details></details>`;
}
export function research(rows:Order[],now:number,study?:Study,bybit=false){
 const fills=rows.filter(r=>r.filled>=now-90*day);
 const closed=fills.filter(r=>r.net!==null);
 const freq=cadence(fills,90);
 return `${article(now)}<div class="line headline"><h1>策略回测</h1><small>BTCUSDT · ${bybit?'共用本金，最多 2 笔':'单仓运行'}</small></div>
 <section class="holding"><h2>${bybit?'Bybit 永续 · 币安信号':'波段优先 · 震荡反转与订单流背离'}</h2>
 <div class="scroll"><table><thead><tr><th>区间</th><th>开仓</th><th>平均间隔¹</th><th>胜 / 平仓</th><th>胜率</th><th>账户净收益</th><th>账户最大回撤</th><th>满仓 1× 回撤</th></tr></thead><tbody>
 ${[30,90].map(n=>{
   const sub=fills.filter(r=>r.filled>=now-n*day);
   const a=stats(sub),freq=cadence(sub,n),book=accountStats(sub);
   return `<tr><td>近 ${n} 天</td><td>${sub.length}</td><td>${freq.meanDays?fmt(freq.meanDays,2)+' 天':'—'}</td><td>${a.wins} / ${a.count}</td><td>${a.count?fmt(a.wins/a.count*100)+'%':'—'}</td><td>${a.count?metric(book.total):'—'}</td><td>${a.count?fmt(book.drawdown*100,2)+'%':'—'}</td><td>${a.count?fmt(a.drawdown*100,2)+'%':'—'}</td></tr>`;
 }).join('')}</tbody></table></div>
 <small class="basis">¹ 区间天数 ÷ 开仓次数　·　近 90 天相邻开仓在 48 小时内的比例 ${freq.within48===null?'—':fmt(freq.within48*100)+'%'}　·　最长间隔 ${freq.maxHours===null?'—':fmt(freq.maxHours/24,2)+' 天'}</small>
 <details id="ledgerBook"><summary>近 90 天回测明细 · ${closed.length} 笔平仓</summary>${ledger(closed)}</details></section>
 <small>按动态仓位复利 · 回撤按已平仓计算 · 已扣双边成本和历史资金费 · 近 30 / 90 天未重建实时盘口过滤</small>
 ${study?studyView(study):''}</article>`;
}
