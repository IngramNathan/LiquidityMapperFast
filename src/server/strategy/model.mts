/** BTCUSDT linear perpetual. Rows before end only. At most one simulated position.
 * The hourly limit expires after one hour. Ambiguous stop/target order favours the stop.
 * Returns are fractions of notional, with 5 bp fees and 2 bp slippage each way. */
import type { Candle } from '../../shared/series.ts';

export const HOUR = 3600000;
export const HOLD = 24;
export interface Plan { time: number; side: number; entry: number; stop: number; target: number }
export interface Funding { time: number; cost: number }
export interface Result extends Plan {
  state: 'pending' | 'expired' | 'open' | 'stop' | 'target' | 'timeout';
  net: number | null;
  end: number;
}
export function validate(rows: Candle[], start: number, end: number) {
  if (rows.length * HOUR !== end - start || rows.some((b, i) =>
    b[0] !== start + i * HOUR || !(b[5] > 0) || !Number.isFinite(b[7]) || b[7]! < 0 || b[7]! > b[5]))
    throw new Error('Missing hourly candle or taker volume');
}

const tick = (x: number) => Math.round(x * 10) / 10;

export function analyse(bars: Candle[], cash: Candle[], end: number) {
  const last = bars[end - 1]!, price = last[4], time = last[0] + HOUR;
  const closed = end - (time / HOUR) % 4;
  // Fixed seed for reproducible 4h EMAs even as older history rolls off.
  let fast = bars[closed - 197]![4], slow = fast;
  for (let j = closed - 193; j < closed; j += 4) {
    fast += (bars[j]![4] - fast) * 2 / 21;
    slow += (bars[j]![4] - slow) * 2 / 51;
  }
  let flow = 0, spot = 0, obv = 0, pv = 0, volume = 0, atr = 0, gains = 0, losses = 0;
  for (let j = end - 24; j < end; j++) {
    const b = bars[j]!, prev = bars[j - 1]![4], diff = b[4] - prev;
    volume += b[5];
    pv += (b[2] + b[3] + b[4]) * b[5] / 3;
    if (j >= end - 14) {
      atr += Math.max(prev,b[2]) - Math.min(prev,b[3]);
      gains += Math.max(0,diff);
      losses += Math.max(0,-diff);
    }
    if (j >= end - 12) obv += Math.sign(diff) * b[5];
    if (j >= end - 4) {
      flow += 2 * b[7]! - b[5];
      spot += 2 * cash[j]![7]! - cash[j]![5];
    }
  }
  atr /= 14;
  const rsi = gains + losses ? 100 * gains / (gains + losses) : 50;
  const vwap = pv / volume, side = Math.sign(fast - slow);
  const checks = [
    side !== 0 && (price - fast) * side > 0,
    (price - vwap) * side > 0,
    flow * side > 0, spot * side > 0,
    Math.abs(fast - slow) > 2 * atr,
    atr / price >= .003 && atr / price < .035,
  ];
  const entry = tick(price - side * atr * .3);
  const plan: Plan | null = checks.every(Boolean) ? {
    time, side, entry, stop: tick(entry - side * 2.5 * atr), target: tick(entry + side * 2.5 * atr)
  } : null;
  return { time, price, side, fast, slow, flow, spot, obv, vwap, rsi, atr, checks, plan };
}

export function returns(plan: Plan, exit: number, funding = 0) {
  return ((exit - plan.entry - funding) * plan.side - (plan.entry + exit) * .0007) / plan.entry;
}

export function settle(plan: Plan, next: Candle[], fees: Funding[], now: number): Result {
  const { side, time, entry, target, stop } = plan;
  const filled = next.length && (side > 0 ? next[0]![3] <= entry : next[0]![2] >= entry);
  if (!filled) return { ...plan, state: now < time + HOUR ? 'pending' : 'expired', net: null, end: time + HOUR };
  for (let i = 0; i < Math.min(HOLD, next.length); i++) {
    const [t, open, high, low, close] = next[i]!;
    const hitStop = side > 0 ? low <= stop : high >= stop;
    // On the fill bar a wick may have occurred before entry. Only the close proves a subsequent profit.
    const hitTarget = side > 0 ? (i ? high : close) >= target : (i ? low : close) <= target;
    const end = t + HOUR;
    if (!hitStop && !(hitTarget && (i || end <= now)) && (i + 1 < HOLD || end > now)) continue;
    const exit = hitStop ? (side > 0 ? Math.min(stop, open) : Math.max(stop, open)) : hitTarget ? target : close;
    let cost = 0;
    for (const f of fees) if (f.time > time && f.time < end && f.time <= now) cost += f.cost;
    return { ...plan, state: hitStop ? 'stop' : hitTarget ? 'target' : 'timeout', net: returns(plan, exit, cost), end };
  }
  return { ...plan, state: 'open', net: null, end: time + HOLD * HOUR };
}

export function replay(bars: Candle[], cash: Candle[], fees: Funding[], now: number) {
  const trades: Result[] = [];
  for (let i = 200; i < bars.length; i++) {
    const { plan } = analyse(bars, cash, i);
    if (!plan) continue;
    const trade = settle(plan, bars.slice(i, i + HOLD), fees, now);
    trades.push(trade);
    i += (trade.end - trade.time) / HOUR - 1;
  }
  return trades;
}

export function stats(rows: Pick<Result,'net'>[]) {
  let count = 0, wins = 0, sum = 0, equity = 1, peak = 1, drawdown = 0;
  const curve = [equity];
  for (const { net } of rows) {
    if (net === null) continue;
    count++;
    if (net > 0) wins++;
    sum += net;
    equity *= 1 + net;
    curve.push(equity);
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, 1 - equity / peak);
  }
  return { count, wins, mean: count ? sum / count : 0, total: equity - 1, drawdown, curve };
}
