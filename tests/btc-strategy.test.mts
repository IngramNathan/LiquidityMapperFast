import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../src/shared/series.ts';
import { analyse, settle, stats, validate, HOUR, type Plan } from '../src/server/strategy/model.mts';

function market(dir: number): Candle[] {
  return Array.from({ length: 240 }, (_, i) => {
    const c = 50000 + dir * i * 40;
    return [i * HOUR, c - dir * 20, c + 150, c - 150, c, 100, 1, 50 + dir * 8];
  });
}
for (const dir of [1, -1]) test('trend and both taker flows agree ' + dir, () => {
  const bars = market(dir);
  const a = analyse(bars, bars, bars.length);
  assert.equal(a.side, dir);
  assert.equal(a.flow, dir * 64);
  assert.equal(a.obv, dir * 1200);
  assert.ok(a.plan);
  assert.ok((a.plan.target - a.plan.entry) * dir > 0 && (a.plan.entry - a.plan.stop) * dir > 0);
  assert.equal(analyse(bars, market(-dir), bars.length).plan, null);
  assert.deepEqual(analyse([...bars, ...market(-dir)], bars, bars.length), a);
});

test('missing hours and missing taker volumes invalidate history', () => {
  const bars = market(1);
  validate(bars, 0, bars.length * HOUR);
  assert.throws(() => validate(bars.slice(1), 0, bars.length * HOUR));
  delete bars[45]![7];
  assert.throws(() => validate(bars, 0, bars.length * HOUR));
});

const plan: Plan = { time: 0, side: 1, entry: 100, stop: 98, target: 103 };
const candle = (low: number, high: number, i = 0): Candle => [i * HOUR,101,high,low,101,10,1,6];
test('no fill, no profit before entry and stop first on ambiguous bars', () => {
  assert.equal(settle(plan, [candle(100.5, 104)], [], HOUR).state, 'expired');
  assert.equal(settle(plan, [candle(99, 104)], [], HOUR).state, 'open');
  assert.equal(settle(plan, [candle(99, 104), candle(97, 104, 1)], [], HOUR * 2).state, 'stop');
  assert.equal(settle(plan, [candle(97, 104)], [], HOUR).state, 'stop');
});
test('net includes friction and funding and excludes unfinished positions', () => {
  const r = settle(plan, [candle(99, 101), candle(100, 104, 1)], [{time:HOUR, cost:0.1}], HOUR * 2);
  assert.equal(r.state, 'target');
  assert.ok(r.net! < .029 && r.net! > .027);
  assert.equal(stats([r, settle(plan, [candle(99,101)], [], HOUR)]).count, 1);
});

import { blockReasons, fundingRows, liveBook } from '../src/server/strategy/market.mts';
test('stale or crossed book fails closed', () => {
  const book = { T: 1, bids: [['100','3']], asks: [['100.1','1']] };
  assert.ok(liveBook(book, 22).balance > .45);
  assert.throws(() => liveBook(book, 50000));
  assert.throws(() => liveBook({ ...book, asks:[['98','1']] }, 11));
});
test('funding is aligned to the settlement hour, missing rates invalidate history', () => {
  const f = {symbol:'BTCUSDT', fundingTime:8*HOUR+1, fundingRate:'0.001', markPrice:'100'};
  assert.deepEqual(fundingRows([f]), [{time:8*HOUR, cost:0.1}]);
  assert.throws(() => fundingRows([{ ...f, fundingRate:'' }]));
  assert.throws(() => fundingRows([f, {...f, fundingTime:24*HOUR}]));
});
test('negative returns, drawdown or incomplete flows veto new entries', () => {
  const live = { coverage:15, active:5, delta:200, large:40, balance:0, rate:.0001, oi:.01 };
  const risk = { count:35, total:.02, drawdown:.08 };
  assert.deepEqual(blockReasons(1, risk, live), []);
  assert.ok(blockReasons(1,{ ...risk, total:-.02 }, live).length);
  assert.ok(blockReasons(1,{ ...risk, drawdown:.21 }, live).length);
  assert.ok(blockReasons(1,risk,{ ...live, coverage:4 }).length);
  assert.ok(blockReasons(-1,risk,live).length);
});

import { render } from '../src/server/strategy/view.mts';
test('a losing or empty history must label the plan as a simulation and block execution', () => {
  const bars = market(1);
  const current: Candle = [240*HOUR,59600,59610,59590,59600,4,1,2];
  const html = render({end:240*HOUR,bars,cash:bars,fees:[]}, {
    now:240*HOUR+1500, current, minute:current, oi:0, rate:0, balance:0, mid:59600, delta:1, large:1, total:5, poc:59600,
    liquidations:{long:0,short:0}, venues:[],active:4,coverage:15
  });
  assert.match(html,/暂停开仓/);
  assert.match(html,/模拟/);
  assert.match(html,/样本不足/);
  assert.doesNotMatch(html,/NaN|Infinity|undefined/);
});
