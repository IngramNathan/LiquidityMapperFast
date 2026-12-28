import {annual} from './annual.ts';
import {crossHistory} from './cross-history.ts';
import {extensionHistory} from './extension-history.ts';

const main = document.querySelector('main')!;
const feedStatus = document.querySelector('#status')!;
const warning = document.querySelector<HTMLElement>('#warning')!;
const research=new URLSearchParams(location.search).get('research')==='1';
document.querySelector<HTMLElement>('#guide')!.hidden=!research;
document.querySelector<HTMLElement>('#validation')!.hidden=!research;
document.querySelector<HTMLElement>('#swing')!.hidden=!research;
document.querySelector<HTMLElement>('#book-guide')!.hidden=research;
document.querySelector(research?'#research':'#home')!.setAttribute('aria-current','page');
let expiry = 0;
const notify=document.querySelector<HTMLButtonElement>('#notify')!;
const notice=document.querySelector<HTMLElement>('#notice')!;
const supportsAlerts=!research&&'Notification' in window;
notify.hidden=!supportsAlerts;
let watching=false;
let lastFill=0;
const capital=document.querySelector<HTMLInputElement>('#capital')!;
const key='btc.simulation.capital';
const fragment=new URLSearchParams(location.hash.slice(1)).get('capital');
let storage:Storage|undefined;
try{
  storage=window.sessionStorage;
}catch(error){
  if(!(error instanceof DOMException&&error.name==='SecurityError'))throw error;
  notice.textContent='浏览器未允许此标签页保存本金';
}
if(fragment!==null)history.replaceState(null,'',location.pathname+location.search);
capital.value=fragment??storage?.getItem(key)??capital.defaultValue;
if(!capital.validity.valid)capital.value=capital.defaultValue;
const cashFormat=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
function priceAmounts(container:ParentNode){
  for(const el of container.querySelectorAll<HTMLElement>('[data-cash]')){
    const amount=Number(el.dataset.cash)*capital.valueAsNumber;
    el.textContent=capital.validity.valid&&Number.isFinite(amount)?
      (el.hasAttribute('data-signed')&&amount>0?'+':'')+cashFormat.format(amount):'—';
  }
}
const periods=Array.from(document.querySelectorAll<HTMLButtonElement>('.cycle-picker button'));
let selectedPeriod=1;
for(const button of periods)button.addEventListener('click',()=>{
  selectedPeriod=Number(button.dataset.period);
  showYear();
});
function showYear(){
  const start=capital.valueAsNumber;
  const exact=annual[(start-1000)/100];
  const rows=exact??[
    [182,120,55.90,5.28,55.9010604176998*start],
    [154,113,27.69,5.34,27.6851784157398*start],
    [175,127,39.29,5.34,39.2884278424912*start],
    [175,127,41,6.28,40.9954117119061*start],
    [1357,846,13.16,13.42,0,1.78],
  ];
  const valid=capital.validity.valid;
  const fmt=(n:number)=>valid?cashFormat.format(n)+'%':'—';
  const rate=(row:number[])=>fmt(100*row[1]/row[0]);
  const money=(row:number[])=>valid?cashFormat.format(row[4]/100):'—';
  const current=rows[0],long=rows[4];
  document.querySelector('#gain')!.textContent=valid?'+'+fmt(current[2]):'—';
  document.querySelector('#wins')!.textContent=rate(current);
  document.querySelector('#drop')!.textContent=fmt(current[3]);
  document.querySelector('#count')!.textContent=valid?current[0]+' 单赢了 '+current[1]+' 单':'—';
  document.querySelector('#earned')!.textContent=money(current);
  document.querySelectorAll<HTMLTableRowElement>('#partial tbody tr').forEach((tr,i)=>{
    tr.cells[1].textContent=rate(rows[i]);
    tr.cells[2].textContent=fmt(rows[i][2]);
    tr.cells[3].textContent=money(rows[i]);
  });
  document.querySelector('#horizon')!.textContent=valid?
    '少平方案一年最大回撤约 '+fmt(rows[3][3])+'。从 2020 年起连续运行 2,551 天，年化 '+fmt(long[5])+'，胜率 '+rate(long)+'，最大回撤约 '+fmt(long[3])+'。':'';
  document.querySelector('#annualMode')!.textContent=!valid?'请输入有效本金':exact?
    '按 0.001 BTC 逐笔取整。已扣双边成本和资金费。':'按本金等比例估算，未按交易所最小下单量取整。';
  document.querySelector<HTMLElement>('#crossStudy')!.hidden=!valid;
  document.querySelector<HTMLElement>('#cycleSummary')!.hidden=!valid;
  document.querySelector('#cycleCapital')!.textContent='请输入有效本金';
  if(!valid)return;
  const index=Math.max(0,Math.min(crossHistory.length-1,Math.round((start-1000)/100)));
  const study=crossHistory[index];
  const balance=1000+100*index;
  const cycles=extensionHistory[index];
  document.querySelector('#cycleCapital')!.textContent=(balance===start?'本金 ':'最近的已测本金 ')+cashFormat.format(balance)+' USDT · 截至 2026.12.25';
  document.querySelectorAll<HTMLTableRowElement>('#cycleTable tbody tr').forEach((tr,i)=>{
    const key=Number(periods[i].dataset.period);
    const row=cycles[key];
    tr.cells[1].textContent=rate(row);
    tr.cells[2].textContent=fmt(row[2]);
    tr.cells[3].textContent=fmt(row[3]);
    periods[i].setAttribute('aria-pressed',String(key===selectedPeriod));
  });
  const selected=cycles[selectedPeriod];
  const [n,,apy,dd,,net,hours,overnight,medium,large,extra,,flowCents,flat]=selected;
  const days=[1461,1096,365][selectedPeriod];
  document.querySelector('#cycleAnnual')!.textContent=fmt(apy);
  document.querySelector('#cycleRate')!.textContent=rate(selected);
  document.querySelector('#cycleDraw')!.textContent=fmt(dd);
  document.querySelector('#flowResult')!.textContent='其中小波段有 '+extra+' 笔，合计'+(flowCents<0?'亏损 ':'盈利 ')+cashFormat.format(Math.abs(flowCents)/100)+' USDT，已计入总收益。';
  document.querySelector('#cycleMonthly')!.textContent=(n/[48,36,12][selectedPeriod]).toFixed(1)+' 笔';
  document.querySelector('#goalStatus')!.textContent=apy<300?'该段低于目标':apy>500?'该段高于目标区间':'仅该段回测落在目标区间';
  document.querySelector('#cycleProfit')!.textContent=money(selected);
  document.querySelector('#cycleCount')!.textContent=String(n);
  document.querySelector('#cycleGap')!.textContent=flat.toFixed(2)+' 小时';
  document.querySelector('#cycleDetail')!.textContent='累计收益 '+fmt(net)+'。平均每 '+(days*24/n).toFixed(1)+' 小时平一笔，持仓中位数 '+hours+' 小时，'+overnight+' 单持有至少一天。整单抓到 1,000 美元以上价差的有 '+medium+' 单，其中 '+large+' 单达到 2,000 美元。';
  document.querySelector('#crossCapital')!.textContent=(balance===start?'试验本金 ':'最接近的试验本金 ')+cashFormat.format(balance)+' USDT · 逐笔取整';
  document.querySelectorAll<HTMLTableRowElement>('#crossTable tbody tr').forEach((tr,i)=>{
    const row=study[i];
    tr.cells[1].textContent=rate(row);
    tr.cells[2].textContent=fmt(row[2]);
    tr.cells[2].className=row[2]<0?'down':'';
    tr.cells[3].textContent=fmt(row[3]);
    tr.cells[3].className=row[3]>=30?'down':'';
  });
  const [one,,,two,all]=study;
  document.querySelector('#crossResult')!.textContent='全仓 5× 一年赢了 '+one[1]+' / '+one[0]+' 单，净赚 '+money(one)+' USDT。平均持仓金额为开仓前本金的 '+fmt(one[5])+'。724 天累计收益 '+fmt(two[6])+'，2,551 天累计收益 '+fmt(all[6])+'。';
}
function updateCapital(){
  priceAmounts(document);
  if(research)showYear();
  if(!capital.validity.valid||!storage)return;
  try{
    storage.setItem(key,capital.value);
  }catch(error){
    if(!(error instanceof DOMException&&error.name==='QuotaExceededError'))throw error;
    storage=undefined;
    notice.textContent='浏览器空间不足，本金仅在当前页面生效';
  }
}
capital.addEventListener('input',updateCapital);
updateCapital();

function watch(on:boolean){
  watching=on;
  notify.setAttribute('aria-pressed',String(on));
  notify.textContent=on?'取消开仓提醒':'开仓提醒';
}
notify.addEventListener('click',async()=>{
  notice.textContent='';
  if(watching){watch(false);return;}
  const permission=await Notification.requestPermission();
  if(permission!=='granted'){notice.textContent='浏览器未允许通知';return;}
  watch(true);
  notice.textContent='保留此标签页，下一笔模拟开仓确认后提醒一次';
});

function pause() {
  main.hidden=true;
  warning.hidden=false;
  feedStatus.textContent='暂停';
}
function check(){
  if(performance.now()>=expiry){pause();return;}
  feedStatus.textContent='在线';
}
async function update() {
  let delay=2500;
  try {
    const start=performance.now();
    const res=await fetch(research?'panel.html':'positions.html',{cache:'no-store',signal:AbortSignal.timeout(7000)});
    if(!res.ok)throw new Error('Snapshot HTTP '+res.status);
    const page=new DOMParser().parseFromString(await res.text(),'text/html');
    const article=page.querySelector('article');
    const serverTime=Date.parse(res.headers.get('Date')??'')+1000;
    const at=Number(article?.dataset.at);
    const remaining=Number(article?.dataset.until)-serverTime;
    const left=remaining;
    if(!article || !(left>0 && left<=21000)){pause();return;}

    expiry=start+left;
    if(supportsAlerts&&navigator.onLine&&performance.now()<expiry){
      const fill=Number(article.dataset.fill??0);
      if(watching&&fill>lastFill&&article.dataset.summary){
        watch(false);
        const title='BTC 模拟开仓已确认';
        notice.textContent=title+' · '+article.dataset.summary;
        try{
          new Notification(title,{body:article.dataset.summary,tag:'btc-'+fill});
        }catch(error){
          if(!(error instanceof TypeError))throw error;
          notice.textContent+=' · 此浏览器仅支持页内提示';
        }
      }
      lastFill=Math.max(lastFill,fill);
      notify.disabled=false;
    }
    if(research&&remaining<5000)delay=1300;
    if(main.firstElementChild?.getAttribute('data-at')!==String(at)){
      for(const d of main.querySelectorAll('details[open]')){
        const el=article.querySelector<HTMLDetailsElement>('#'+d.id);
        if(el)el.open=true;
      }
      const focused=document.activeElement;
      const scroll=Array.from(main.querySelectorAll('.scroll'),e=>e.scrollLeft);
      priceAmounts(article);
      main.replaceChildren(article);
      main.querySelectorAll('.scroll').forEach((e,i)=>e.scrollLeft=scroll[i]??0);
      if(focused?.matches('summary'))main.querySelector<HTMLElement>('#'+focused.parentElement!.id+' summary')?.focus({preventScroll:true});
    }
    if(!navigator.onLine||document.hidden){expiry=0;pause();return;}
    main.hidden=false;
    warning.hidden=true;
    check();
  } catch(error){
    expiry=0;
    console.error('Strategy unavailable',error);
    pause();
  } finally{
    window.setTimeout(update,delay);
  }
}
window.setInterval(check,300);
window.addEventListener('offline',()=>{expiry=0;pause();});
document.addEventListener('visibilitychange',()=>{if(document.hidden){expiry=0;pause();}});
void update();
