import { analyse, HOUR, replay, returns, stats, type Plan, type Result } from './model.mts';
import { blockReasons, type history, type Live } from './market.mts';
import { MIN } from './fast.mts';
import { guards, type forward, type Study } from './intraday.mts';
import type { Candle } from '../../shared/series.ts';

const fmt = (x: number, decimals = 1) => x.toLocaleString('en-US',{ minimumFractionDigits:decimals,maximumFractionDigits:decimals });
const pct = (x: number, decimals = 2) => (x > 0 ? '+' : '') + fmt(x * 100, decimals) + '%';
const usd = (x: number) => Math.abs(x) >= 1e6 ? fmt(x/1e6,2)+'M' : Math.abs(x)>=1000 ? fmt(x/1000)+'K' : fmt(x,0);
const clock = (t: number, day = false) => new Date(t + 8*HOUR).toISOString().slice(day ? 5 : 11,16).replace('T',' ');
const tone = (x: number) => x > 0 ? 'up' : x < 0 ? 'down' : '';
const side = (x: number) => x > 0 ? '多' : x < 0 ? '空' : '中性';
const metric = (label:string, value:string, dir=0) => `<div><small>${label}</small><b class="${tone(dir)}">${value}</b></div>`;

function chart(bars:Candle[], plan:Plan | null, vwap:number, mid:number) {
  const levels: [string,number,string][] = [['VWAP',vwap,'#85a5ff'],['最新',mid,'#f6f9ff']];
  if (plan) levels.push(['止盈',plan.target,'#40dcaf'],['入场',plan.entry,'#f6bf67'],['止损',plan.stop,'#ff7888']);
  const min = Math.min(...bars.map(b=>b[3]),...levels.map(l=>l[1]));
  const max = Math.max(...bars.map(b=>b[2]),...levels.map(l=>l[1]));
  const y = (v:number) => 23 + (max-v) / Math.max(1,max-min) * 193;
  const maxVol = Math.max(1,...bars.map(b=>b[5]));
  const x = (i:number) => 7 + i*610/bars.length;
  if(!plan){
    if(levels.every(l=>y(l[1])>46))levels.push(['高',max,'#92a7bd']);
    if(levels.every(l=>y(l[1])<193))levels.push(['低',min,'#92a7bd']);
  }
  const labels:number[] = [];
  return `<svg class="candles" viewBox="0 0 750 290" role="img" aria-label="最近 48 根永续价格与成交量">
    ${[23,71,119,167,216,263].map(v=>`<path d="M0 ${v}H617" stroke="#273447"/>`).join('')}
    ${bars.map(([t,o,h,l,c,v],i)=>{
      const color = c >= o ? '#44cfaa' : '#f16e82';
      return `<g fill="${color}"><title>${clock(t,true)} 开 ${o} 高 ${h} 低 ${l} 收 ${c}</title><path d="M${x(i)} ${y(h)}V${y(l)}" stroke="${color}"/><rect x="${x(i)-4}" width="8" y="${y(Math.max(o,c))}" height="${Math.max(1.4,Math.abs(y(c)-y(o)))}"/><rect x="${x(i)-4}" width="8" y="${263-35*v/maxVol}" height="${35*v/maxVol}" opacity=".42"/></g>${i%10===0?`<text x="${x(i)-6}" y="284" fill="#a4b2c7">${clock(t)}</text>`:''}`;
    }).join('')}
    ${levels.sort((a,b)=>b[1]-a[1]).map(([name,p,color])=>{
      const pos = Math.max(y(p), (labels.at(-1) ?? -30)+21);
      labels.push(pos);
      return `<path stroke="${color}" stroke-dasharray="4 5" opacity=".74" d="M0 ${y(p)}H617L630 ${pos}"/><text x="634" y="${pos+5}" fill="${color}">${name} ${fmt(p)}</text>`;
    }).join('')}</svg>`;
}

function report(rows:Result[],days:number) {
  const {count,wins,total,drawdown,mean,curve} = stats(rows);
  const lo = Math.min(...curve), hi = Math.max(...curve);
  const path = curve.map((v,i)=>`${i?'L':'M'}${i*700/Math.max(count,1)} ${5+(hi-v)*68/Math.max(hi-lo,.0001)}`).join('');
  return `<div class="report d${days}">
    <div class="numbers">${metric('胜率',count?fmt(100*wins/count)+'%':'—') + metric('盈利 / 已平仓',`${wins} / ${count}`) + metric('累计净收益',pct(total),total)+metric('最大回撤',pct(-drawdown),-drawdown)+metric('平均每笔',pct(mean),mean)}</div>
    <svg viewBox="0 0 700 78" preserveAspectRatio="none" class="curve" role="img" aria-label="按平仓次序的模拟净值"><path d="M0 ${5+(hi-1)*68/Math.max(hi-lo,.0001)}h700" stroke="#53627a" stroke-dasharray="4 5"/><path d="${path}" stroke="${total>=0?'#44cfaa':'#fb7689'}" stroke-width="2" fill="none" vector-effect="non-scaling-stroke"/></svg>
    <div class="edge"><span>起始净值 1.000</span><span>期末 ${fmt(1+total,3)}</span></div></div>`;
}


type Journal=ReturnType<typeof forward>;
const names:Record<number,string>={1:'急速突破',5:'放量延续',15:'突破反转',60:'趋势回踩'};
const period=(tf:number)=>tf===60?'1H':tf+'m';
const outcomes={stop:'止损',target:'止盈',timeout:'到期平仓',pending:'待触发',expired:'撤单',open:'持仓中'};

function ledger(rows:(Result & {tf?:number;exit?:number;filled?:number})[]){
  if(!rows.length)return '<p>暂无记录</p>';
  return `<div class="scroll"><table><thead><tr><th>信号时间</th><th>周期</th><th>方向</th><th>触发价</th><th>止损</th><th>止盈</th><th>结果</th><th>退出价</th><th>净收益</th></tr></thead>
    <tbody>${rows.slice(-15).reverse().map(r=>`<tr><td>${clock(r.time,true)}</td><td>${r.tf?period(r.tf):'1H'}</td><td class="${tone(r.side)}">做${side(r.side)}</td><td>${fmt(r.entry)}</td><td>${fmt(r.stop)}</td><td>${fmt(r.target)}</td><td>${outcomes[r.state]}</td><td>${r.exit?fmt(r.exit):'—'}</td><td class="${tone(r.net??0)}">${r.net===null?'—':pct(r.net)}</td></tr>`).join('')}</tbody></table></div>`;
}
export function render(h:Awaited<ReturnType<typeof history>>,live:Live,studies:Study[]=[],journal:Journal=[]){
  const {now,mid,delta,total,large,coverage,balance,oi,rate,poc,liquidations,venues}=live;
  const hour=analyse(h.bars,h.cash,h.bars.length);
  const historyRows=replay([...h.bars,live.current],h.cash,h.fees,now);
  const last=journal.at(-1);
  const active=last && (last.state==='pending'||last.state==='open')?last:null;
  const change=mid/h.bars.at(-24)![1]-1;
  const volume=Math.max(...venues.map(v=>Math.abs(v.delta)),1);
  const split=total>0?Math.min(100,Math.max(0,50+50*delta/total)):null;
  const end=live.minute[0]+MIN;
  const range=(live.minute[2]-live.minute[3])/live.minute[4];
  const panels=[...studies,undefined].map(s=>{
    const tf=s?.m.tf??60;
    const a=s?.a??hour;
    const trades=s?.trades??historyRows;
    const recent=(days:number)=>trades.filter(r=>r.time>=now-days*24*HOUR && r.end<=now && r.net!==null);
    const perf=stats(recent(90));
    const blocks=s?guards(s,live):blockReasons(hour.side,perf,live);
    const plan=active?.tf===tf?active:null;
    const direction=plan?.side??a.side;
    const action=plan?(plan.state==='open'?'持有模拟':'等待触发做')+side(direction)+(plan.state==='open'?'仓':''):
      active?'其他周期占用':blocks.length?'暂停开仓':!s?'仅复盘':a.plan?'回测信号':'未触发';
    const reason=plan?(plan.state==='open'?'触及任一出场价即平仓':'从 '+clock(plan.time+MIN)+' 起，'+(direction===1?'上穿':'下破')+'触发，跳空放弃'):
      active?'不重复开仓':blocks.length?blocks.slice(0,2).join(' · '):!s?'小时策略只作对照':a.plan?'仅供研究，持仓以首页为准':'分钟模型对照 · 不联动持仓';
    const rules=s?['突破前 20 根高低点','量比 ≥ '+s.m.volume+'×','永续净量顺突破','现货净量顺突破',
      tf===1?'振幅 0.4% – 3.5%':tf===5?'振幅 0.7% – 3.5%':'振幅 < 3.5%','1H 现货与永续分歧']:
      ['价格顺应 4H 趋势','收盘在均价趋势侧','永续主动成交同向','现货主动成交同向','均线间距 > 2 ATR','波动率 0.3% – 3.5%'];
    const values=s?[fmt(s.a.low,0)+' / '+fmt(s.a.high,0),fmt(s.a.ratio,2)+'×',fmt(a.flow)+' BTC',fmt(a.spot)+' BTC',fmt(s.a.range*100,2)+'%',
      fmt(s.a.cashHour,0)+' / '+fmt(s.a.perpHour,0)]:
      [fmt(hour.fast)+' / '+fmt(hour.slow),fmt(hour.vwap),fmt(a.flow)+' BTC',fmt(a.spot)+' BTC',fmt(Math.abs(hour.fast-hour.slow)/Math.max(a.atr,.01),2)+'×',fmt(a.atr/a.price*100,2)+'%'];
    const next=a.time+tf*MIN;
    const band=s?.chart.slice(-20)??[];
    const watch=s?`<div class="pair">${metric('上破观察位',fmt(Math.max(...band.map(b=>b[2]))),1)}${metric('下破观察位',fmt(Math.min(...band.map(b=>b[3]))),-1)}</div>
      <small>${tf===15?'放量突破后，反向穿越信号 K 线开盘价':'确认突破后，再越过信号高低点 0.2 ATR'} · ${s.m.hold} 分钟到期</small>`:
      `<div class="pair">${metric('4H 快线',fmt(hour.fast))}${metric('4H 慢线',fmt(hour.slow))}</div><small>回踩 0.3 ATR · 止盈止损各 2.5 ATR · 24 小时到期</small>`;
    const prices=plan?`<div class="zone">${fmt(plan.entry)}</div><small>${plan.state==='open'?'模拟成交 · 最晚平仓':'触发价 · 撤单'} ${clock(plan.end,true)}</small>
      <div class="pair">${metric('止盈 · '+pct(returns(plan,plan.target)),fmt(plan.target),1)}${metric('止损 · '+pct(returns(plan,plan.stop)),fmt(plan.stop),-1)}</div>`:watch;
    const badge=plan?action:!s?'对照':blocks.some(b=>b.includes('天'))?'风控暂停':a.checks.filter(Boolean).length+' / '+a.checks.length+' 条件';
    const tab=`<button data-mode="${tf}"><strong>${period(tf)}</strong><b>${names[tf]}</b><small class="${plan?'up':''}">${badge}</small></button>`;
    const body=`<div class="desk" data-desk="${tf}">
      <div class="grid top">
      <section class="plan"><div class="line"><h2>${names[tf]} · ${period(tf)}</h2><small>下次收盘 ${clock(next)}</small></div>
      <div class="call"><strong class="${plan?tone(direction):'amber'}">${action}</strong>${!plan?`<span>${tf===15?'反转观察':'价格偏'}${side(direction)}</span>`:''}</div>
      <div class="reason">${reason}</div>
      <div class="line sub"><b>${plan?'模拟计划':s?'观察区间 · 未下单':'趋势参考'}</b><small>${plan?clock(plan.time,true):'收盘 '+fmt(a.price)}</small></div>
      ${prices}
      <div class="line base"><span>${plan?'模拟杠杆':'新开仓'} <b>${plan?'1×':'0×'}</b></span><small>${s?'止盈 / 止损距离 '+s.m.reward+' : 1':'4H 定向 · 1H 入场'}</small></div></section>
      <section class="plot"><div class="line"><h2>价格与成交量</h2><small>${period(tf)} · 48 根已收盘</small></div>
      ${chart(s?.chart??h.bars.slice(-48),plan,a.vwap,mid)}
      <div class="line caption"><span>${clock(a.time,true)} 收盘 · 北京时间</span><span>VWAP ${fmt(a.vwap)}　ATR ${fmt(a.atr)}</span></div></section></div>
      <div class="grid signals">
      <section><div class="line"><h2>入场条件</h2><small>${a.checks.filter(Boolean).length} / ${a.checks.length} 满足</small></div>
      ${a.checks.map((ok,i)=>`<div class="row"><span><i class="${ok?'up':'amber'}">${ok?'✓':'–'}</i>${rules[i]}</span><b>${values[i]}</b></div>`).join('')}
      <div class="pair">${metric('OBV 变化 · '+(s?'前 20 根':'12H'),fmt(a.obv,0)+' BTC',a.obv)}${metric('RSI · 14H',fmt(hour.rsi))}</div></section>
      <section><div class="line"><h2>永续订单流</h2><small>${coverage} / 15 分钟 · USD</small></div>
      <div class="line flow"><b class="${tone(delta)}">${delta>0?'+':''}${usd(delta)}</b><small>主动买入 ${split===null?'—':fmt(split)+'%'}</small></div>
      <div class="bar"><em style="width:${split??0}%"></em></div>
      ${venues.map(v=>`<div class="venue"><span>${v.name}</span><div><em class="${tone(v.delta)}" style="width:${Math.abs(v.delta)*50/volume}%"></em></div><b class="${tone(v.delta)}">${v.minutes?usd(v.delta):'—'}</b></div>`).join('')}
      <div class="line base"><span>≥ 10 万美元大单净额</span><b class="${tone(large)}">${usd(large)}</b></div></section>
      <section><div class="line"><h2>新开仓风控</h2><small>实时过滤</small></div>
      <div class="risk">${metric('持仓量变化 · 1H',pct(oi),oi)+metric('资金费率',pct(rate,4))+metric('盘口失衡 · 100 档',pct(balance,1),balance)+metric('成交密集区 · 15m',poc===null?'—':fmt(poc,0)+'–'+fmt(poc+25,0))+metric('多头清算 · 15m',usd(liquidations.long)+' USD')+metric('空头清算 · 15m',usd(liquidations.short)+' USD')}</div>
      <div class="alerts">${blocks.length?blocks.join(' · '):'实时与回测风控通过'}</div></section></div>
      <section class="back"><div class="line"><h2>${period(tf)} 核心回测</h2><div class="tabs">${[7,30,90].map(d=>`<button type="button" data-days="${d}">${d} 天</button>`).join('')}</div></div>
      ${[7,30,90].map(d=>report(recent(d),d)).join('')}
      <small>1× 复利 · 已扣双边手续费、滑点和历史资金费 · 不含实时过滤 · 部分历史用于选参</small>
      </section><details id="ledger${tf}"><summary>${period(tf)} 最近模拟平仓 · 90 天</summary>${ledger(recent(90).map(r=>({...r,tf})))}</details></div>`;
    return {tab,body};
  });
  const f=stats(journal);
  return `<article data-at="${now}" data-until="${end}" data-default="${active?.tf??1}">
  <p class="amber">历史模型对照 · 不代表当前持仓</p><div class="line ticker"><div><strong class="coin">₿</strong><h1>BTC<span> / USDT</span></h1><span class="tag">币安永续</span></div>
  <div><b>${fmt(mid)}</b><span class="${tone(change)}">${pct(change)} <small>较 24 根 1H 线前</small></span></div>
  <span class="pulse ${range>=.004?'amber':''}">1m 盘中振幅 <b>${fmt(range*100,2)}%</b>${range>=.004?' · 剧烈波动':''}</span>
  <small class="time">北京时间 ${clock(now,true)}:${String(new Date(now).getSeconds()).padStart(2,'0')}</small></div>
  ${active?`<button class="notice" data-mode="${active.tf}">${period(active.tf)} · ${outcomes[active.state]} · 模拟做${side(active.side)}　${fmt(active.entry)}　查看计划 →</button>`:''}
  <div class="modes">${panels.map(p=>p.tab).join('')}</div>${panels.map(p=>p.body).join('')}
  <details id="forward"><summary>旧模型记录 · 已平仓 ${f.count} 笔 ${f.count?' · '+pct(f.total):''}</summary>${ledger(journal)}</details></article>`;
}
