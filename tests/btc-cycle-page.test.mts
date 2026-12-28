import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cycleHistory} from '../src/strategy/cycle-history.ts';
import {bybitHistory} from '../src/strategy/bybit-history.ts';
import {extensionHistory} from '../src/strategy/extension-history.ts';
test('the shared Bybit balance includes small waves, idle hours and adverse execution comparisons',()=>{
 assert.equal(extensionHistory.length,91);
 for(const row of extensionHistory)for(const series of row)assert.ok(series.length===14&&series.every(Number.isFinite));
 assert.deepEqual(extensionHistory[45]!.map(row=>row.slice(0,5)),[
   [1935,1186,258.47,35.34,90590747],[1493,915,407.88,35.31,71824650],[476,299,787.41,32.92,4330772]
 ]);
 assert.deepEqual(extensionHistory[45]!.map(row=>row[13]),[10.4,10,10.58]);
 const page=readFileSync('src/strategy/index.html','utf8');
 for(const label of ['407.88%','113.20%','227.37%','288.03%','268','35.31%','70%','7.5%','已挂出的限价单','49,300','共用本金','平均空仓'])assert.ok(page.includes(label),label);
 assert.doesNotMatch(page,/同时只保留一个挂单或仓位/);
});
test('Bybit history shows the selected venue, risk and trading cadence separately from Binance',()=>{
 assert.equal(bybitHistory.length,91);
 for(const row of bybitHistory){
   assert.equal(row.length,3);
   for(const series of row)assert.ok(series.length===13&&series.every(Number.isFinite));
 }
 assert.deepEqual(bybitHistory[45]!.map(row=>row.slice(0,5)),[
   [995,596,94.7,30.97,7368006],[789,475,146.22,28.1,7679675],[248,153,212,28.09,1166001]
 ]);
 const page=readFileSync('src/strategy/index.html','utf8');
 for(const label of ['Bybit','5.04%','1,097','0.055%','69.27%','146.22%','币安旧版','cycleMonthly'])assert.ok(page.includes(label),label);
});
test('the dated swing comparison uses the 3 and 4 year ledgers and the latest year for each balance',()=>{
 assert.equal(cycleHistory.length,91);
 for(const row of cycleHistory){
   assert.equal(row.length,3);
   for(const [n,w,annual,drawdown,cents,net,hours,day,medium,large,small,won,rangeProfit] of row){
     assert.ok(n>=w&&w>=medium&&medium>=large&&n>=day&&hours>0);
     assert.ok(n>=small&&small>=won&&Number.isFinite(rangeProfit));
     assert.ok([annual,drawdown,cents,net].every(Number.isFinite));
   }
 }
 assert.deepEqual(cycleHistory[45]!.map(r=>r.slice(0,5)),[
   [981,596,154.67,40.08,22646028],[771,477,310.2,39.6,37559358],[243,158,1015.71,28.42,5586395],
 ]);
 const page=readFileSync('src/strategy/index.html','utf8');
 assert.match(page,/300%–500%/);
 assert.doesNotMatch(page,/目标 ≥ 75%|200%–300%/);
 assert.match(page,/id="flowResult"/);
 assert.match(page,/168.19%/);
 assert.match(page,/全仓 10×/);
 assert.deepEqual(cycleHistory[45]![1]!.slice(-3),[198,111,-409311]);
 assert.doesNotMatch(page,/100%–150%/);
 assert.match(page,/id="cycleTable"/);
 assert.match(page,/id="archiveCycle"/);
});
