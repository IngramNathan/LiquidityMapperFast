/** History comes from the mapper's Binance readers. Only the current bar is
 * polled for execution. The mapper recorder supplies live confirmation, never
 * backfilled as a historical filter. All timestamps are exchange UTC ms. */
import { fetchCandles, fetchOiHistory, webGetWithin } from '../../shared/history.ts';
import { parseRange, parseSizes } from '../../shared/footprint.ts';
import { fromWire } from '../../shared/liquidations.ts';
import { pointOfControl } from '../../shared/profile.ts';
import { HOUR, validate, type Funding } from './model.mts';
import type { Candle, OiRow } from '../../shared/series.ts';
import {marksBetween} from './cross.mts';

const get = webGetWithin(9000);
const api = 'https://fapi.binance.com/fapi/v1/';
export const markHistory=(from:number,to:number)=>marksBetween(from,to,get);
const local = 'http://127.0.0.1:8787/api/v2/';
const perp = 'binance:BTCUSDT', spot = 'binancespot:BTCUSDT';
const ids = [perp, 'bybit:BTCUSDT', 'okx:BTC-USDT-SWAP', 'bitget:BTCUSDT', 'hyperliquid:BTC-PERP', 'deribit:BTC-PERPETUAL'];
const day = 24 * HOUR;

function number(v: unknown): number {
  if (!(typeof v === 'number' || (typeof v === 'string' && v.trim())) || !Number.isFinite(Number(v)))
    throw new Error('Invalid exchange number');
  return Number(v);
}
function fresh(time: unknown, now: number) {
  if (Math.abs(number(time) - now) > 30000) throw new Error('Stale exchange snapshot');
}
export function liveBook(value: unknown, now: number) {
  const book = value as {T?:unknown; bids?:unknown; asks?:unknown};
  fresh(book?.T, now);
  function side(rows: unknown) {
    if (!Array.isArray(rows) || !rows.length) throw new Error('Empty depth');
    let sum = 0;
    for (const row of rows) {
      if (!Array.isArray(row) || number(row[0]) <= 0 || number(row[1]) <= 0) throw new Error('Invalid level');
      sum += number(row[1]);
    }
    return { price: number(rows[0][0]), sum };
  }
  const bid = side(book.bids), ask = side(book.asks);
  if (bid.price >= ask.price || ask.price / bid.price > 1.003) throw new Error('Invalid spread');
  return { balance: (bid.sum - ask.sum) / (bid.sum + ask.sum), mid: (bid.price + ask.price) / 2 };
}

export function fundingRows(value: unknown): Funding[] {
  if (!Array.isArray(value) || !value.length) throw new Error('Missing funding history');
  const fees: Funding[] = [];
  for (const row of value) {
    const time = Math.floor(number(row?.fundingTime) / HOUR) * HOUR;
    const mark = number(row.markPrice), rate = number(row.fundingRate);
    const gap = time - (fees.at(-1)?.time ?? time - HOUR);
    if (row.symbol !== 'BTCUSDT' || mark <= 0 || Math.abs(rate) >= 1 || gap <= 0 || gap > 8 * HOUR)
      throw new Error('Invalid funding history');
    fees.push({time, cost: mark * rate});
  }
  return fees;
}

interface History { end: number; bars: Candle[]; cash: Candle[]; fees: Funding[] }
export async function history(end: number, previous?: History): Promise<History> {
  if (previous?.end === end && end-previous.fees.at(-1)!.time<8*HOUR) return previous;
  const start = Math.floor(end / day) * day - 400 * day;
  const from = Math.max(start, previous?.end ?? start);
  async function read(id: string, existing: Candle[] = []) {
    const tail = await fetchCandles(id, HOUR, from, end - 1, get, undefined, 14, { strict:true, buy:true, pageSize:1000 });
    const rows = existing.filter(b => b[0] >= start).concat(tail.filter(b => b[0] >= from));
    validate(rows, start, end);
    return rows;
  }
  const fees = previous?.fees.filter(f => f.time >= start) ?? [];
  const feeEnd=Math.min(Date.now(),end+HOUR);
  for (let t = fees.length ? fees.at(-1)!.time + HOUR : start; t < feeEnd; t += 210 * day) {
    const rows = await get(`${api}fundingRate?symbol=BTCUSDT&limit=1000&startTime=${t}&endTime=${Math.min(t + 210 * day,feeEnd)-1}`);
    if (!Array.isArray(rows)) throw new Error('Funding response missing');
    if (!rows.length) continue;
    const part = fundingRows(rows);
    if (fees.length && part[0]!.time - fees.at(-1)!.time > 8 * HOUR) throw new Error('Funding gap');
    fees.push(...part);
  }
  if (!fees.length || fees[0]!.time - start >= 8 * HOUR || end - fees.at(-1)!.time >= 8 * HOUR)
    throw new Error('Funding history incomplete');
  const [bars,cash] = await Promise.all([read(perp, previous?.bars),read(spot, previous?.cash)]);
  return {end,bars,cash,fees};
}

interface Interest {at:number;oi:number}
let lastInterest:Interest|undefined;
export async function interestChange(now:number,read:()=>Promise<OiRow[]>,previous?:Interest):Promise<Interest>{
  // The exchange samples OI every five minutes. Avoid polling 500 identical
  // readings at each tick and the load spike at the top of the hour.
  if(previous&&previous.at<=now&&now-previous.at<320000)return previous;
  const interest=await read();
  const recent = interest.at(-1), prior = interest.at(-13);
  if (!recent || !prior || now - number(recent.sourceTimestamp) > 600000 ||
    number(recent.sourceTimestamp)>now||number(prior.base)<=0||number(recent.base)<=0||
    number(recent.sourceTimestamp) - number(prior.sourceTimestamp) !== HOUR) throw new Error('Open interest unavailable');
  return {at:number(recent.sourceTimestamp),oi:number(recent.base) / number(prior.base) - 1};
}
export async function snapshot(now: number) {
  const end = Math.floor(now / HOUR) * HOUR, from = Math.floor(now / 60000) * 60000 - 14 * 60000;
  const [book, premium, open, minuteRows, interest, rangeRaw, sizesRaw, liqRaw, state] = await Promise.all([
    get(api + 'depth?symbol=BTCUSDT&limit=100'),
    get(api + 'premiumIndex?symbol=BTCUSDT'),
    fetchCandles(perp,HOUR,end,now,get,undefined,1,{strict:true,buy:true,pageSize:3}),
    fetchCandles(perp,60000,from+840000,now,get,undefined,1,{strict:true,buy:true,pageSize:3}),
    interestChange(now,()=>fetchOiHistory(perp,300000,now - 2 * HOUR,now,get),lastInterest),
    get(`${local}range?inst=${ids}&from=${from}&to=${from+900000}&step=25`),
    get(`${local}sizes?inst=${ids}&minutes=15&cuts=100000`),
    get(`${local}liquidations?from=${from}&to=${now}`),
    get(local + 'state'),
  ]);
  if (!state || typeof state !== 'object' || !('dataMode' in state) || state.dataMode !== 'live' || !('asOf' in state))
    throw new Error('Mapper not live');
  fresh(state.asOf, now);
  const { balance,mid } = liveBook(book, now);
  if (!premium || typeof premium !== 'object' || !('lastFundingRate' in premium) || !('time' in premium)|| !('markPrice' in premium))
    throw new Error('Premium response missing');
  fresh(premium.time,now);
  const rate = number(premium.lastFundingRate),mark=number(premium.markPrice);
  if(mark<=0)throw Error('Invalid mark price');
  const current = open.at(-1);
  if(current?.[0]===end-HOUR&&now-end<10000)return null;
  if (!current || current[0] !== end || Math.abs(current[4] / mid - 1) > .003) throw new Error('Stale perpetual candle');
  const minute=minuteRows.at(-1);
  if(minute && minute[0]===from+780000 && now-(from+840000)<10000)return null;
  if(!minute || minute[0]!==from+840000 || Math.abs(minute[4]/mid-1)>.003)throw new Error('Stale minute candle');
  const {oi}=interest;
  lastInterest=interest;
  const range = parseRange(rangeRaw,ids), sizes = parseSizes(sizesRaw,[15],1)?.windows[0];
  if (!range || !sizes) throw new Error('Invalid mapper footprint');
  const venues = range.instruments.map(i => ({name:i.id.split(':')[0]!, delta:i.all.buy-i.all.sell, minutes:i.minutes}));
  const active = venues.filter(v => v.minutes >= 13).length;
  const delta = venues.reduce((sum,v) => sum+v.delta,0);
  const total = range.rows.reduce((sum,r) => sum+r[1]+r[2],0);
  const index = pointOfControl(range.rows.map(r=>r[1]+r[2]));
  const poc = index < 0 ? null : range.rows[index]![0];
  const large = sizes.buy.slice(3).reduce((sum,b,i)=>sum+b-sizes.sell[i+3]!,0);
  if (!liqRaw || typeof liqRaw !== 'object' || !('liquidations' in liqRaw) || !Array.isArray(liqRaw.liquidations))
    throw new Error('Invalid liquidations');
  const liquidations = {long:0,short:0};
  for (const row of liqRaw.liquidations) {
    const event = fromWire(row);
    if (!event) throw new Error('Invalid liquidation');
    liquidations[event.side] += event.usd;
  }
  return {now,current,minute,oi,rate,balance,mid,mark,delta,large,total,poc,liquidations,venues,active,coverage:sizes.stats};
}

export type Live = Omit<NonNullable<Awaited<ReturnType<typeof snapshot>>>,'mark'>;
export function blockReasons(side: number, risk: {count:number;total:number;drawdown:number},
  data: Pick<Live,'coverage'|'active'|'delta'|'large'|'balance'|'rate'|'oi'>) {
  const reasons: string[] = [];
  if (risk.count < 20) reasons.push('90 天样本不足 20 笔');
  if (risk.total <= 0) reasons.push('90 天净收益未转正');
  if (risk.drawdown > .15) reasons.push('90 天回撤超过 15%');
  if (data.coverage < 15 || data.active < 3) reasons.push('交易所记录不完整');
  if (data.delta * side <= 0 || data.large * side < 0) reasons.push('跨所成交或大单未确认');
  if (data.balance * side < -.5) reasons.push('盘口反向倾斜');
  if (data.rate * side > .0005) reasons.push('资金费率过高');
  if (data.oi < -.02) reasons.push('持仓量快速下降');
  return reasons;
}
