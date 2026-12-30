import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIG, momentumSignal, targetWeights, guardScale, planOrders, mppm, hourlyVol,
} from '../node/strategy.mjs';

const ramp = (n, drift, vol = 0.002, seed = 7) => {
  let x = 100; let s = seed; const out = [x];
  for (let i = 1; i < n; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const noise = (s / 2147483648 - 0.5) * 2 * vol;
    x *= Math.exp(drift + noise); out.push(x);
  }
  return out;
};

test('uptrend gives positive signal, downtrend negative', () => {
  assert.ok(momentumSignal(ramp(300, 0.0012)) > 0.3);
  assert.ok(momentumSignal(ramp(300, -0.0012)) < -0.3);
});

test('flat noisy series stays near zero signal', () => {
  assert.ok(Math.abs(momentumSignal(ramp(300, 0, 0.004))) < 0.6);
});

test('hourlyVol positive and scales with noise', () => {
  assert.ok(hourlyVol(ramp(300, 0, 0.01)) > hourlyVol(ramp(300, 0, 0.001)));
});

test('weights respect per-coin, gross and net caps', () => {
  const series = {
    BTC: ramp(300, 0.002), ETH: ramp(300, 0.002), SOL: ramp(300, 0.002),
    XRP: ramp(300, -0.002), DOGE: ramp(300, 0.002), LINK: ramp(300, -0.002),
    AVAX: ramp(300, 0.002),
  };
  const w = targetWeights(series);
  const gross = Object.values(w).reduce((a, x) => a + Math.abs(x), 0);
  const net = Object.values(w).reduce((a, x) => a + x, 0);
  assert.ok(gross <= CONFIG.grossCap + 1e-9, `gross ${gross}`);
  assert.ok(Math.abs(net) <= CONFIG.netCap + 1e-9, `net ${net}`);
  for (const x of Object.values(w)) assert.ok(Math.abs(x) <= CONFIG.perCoinCap + 1e-9);
  assert.ok(w.BTC > 0 && w.XRP < 0);
});

test('guard: halt, lock, drawdown halve', () => {
  assert.equal(guardScale({ dayPnlFrac: -0.03, peakDrawdownFrac: 0 }).scale, 0);
  assert.equal(guardScale({ dayPnlFrac: 0.06, peakDrawdownFrac: 0 }).scale, CONFIG.lockScale);
  assert.equal(guardScale({ dayPnlFrac: 0, peakDrawdownFrac: 0.08 }).scale, 0.5);
  assert.equal(guardScale({ dayPnlFrac: 0.01, peakDrawdownFrac: 0.01 }).scale, 1);
});

test('planOrders chunks under 24% and skips dust', () => {
  const orders = planOrders({
    equity: 100000,
    targets: { BTC: 0.85, ETH: 0.01 },
    currentNotional: {},
    prices: { BTC: 90000, ETH: 3000 },
  });
  assert.ok(orders.length >= 4);
  assert.ok(orders.every((o) => o.notional <= 24000 + 1e-6));
  assert.ok(orders.every((o) => o.symbol !== 'ETH-PERP.HYPERLIQUID'));
});

test('mppm rewards steady gains over volatile equal-mean', () => {
  const steady = mppm(Array(8).fill(0.01));
  const volatile = mppm([0.06, -0.04, 0.06, -0.04, 0.06, -0.04, 0.06, -0.04]);
  assert.ok(steady > volatile);
  assert.ok(mppm(Array(8).fill(0)) === 0);
});
