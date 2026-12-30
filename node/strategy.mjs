// Banda Sea Crypto Desk — pure strategy math (no I/O, unit-tested).
//
// Objective: annualized MPPM(gamma=10) over UTC calendar-day splits.
// MPPM(g=10) ~= 365 * (mean daily return - 5 * daily variance), so the desk
// wants a *steady* positive day, repeated: variance is taxed five times
// harder than return is rewarded, and one liquidation scores the floor.
// Sizing is therefore brave in gross terms (leveraged perps, long AND short)
// but shaped: volatility-targeted per coin, gross/net capped, a daily
// drawdown guard that flattens and halts, and a profit lock that de-risks
// after a strong day instead of giving the split back.

export const UNIVERSE = [
  { base: 'BTC', symbol: 'BTC-PERP.HYPERLIQUID', kraken: 'BTC/USD' },
  { base: 'ETH', symbol: 'ETH-PERP.HYPERLIQUID', kraken: 'ETH/USD' },
  { base: 'SOL', symbol: 'SOL-PERP.HYPERLIQUID', kraken: 'SOL/USD' },
  { base: 'XRP', symbol: 'XRP-PERP.HYPERLIQUID', kraken: 'XRP/USD' },
  { base: 'DOGE', symbol: 'DOGE-PERP.HYPERLIQUID', kraken: 'DOGE/USD' },
  { base: 'LINK', symbol: 'LINK-PERP.HYPERLIQUID', kraken: 'LINK/USD' },
  { base: 'AVAX', symbol: 'AVAX-PERP.HYPERLIQUID', kraken: 'AVAX/USD' },
];

export const CONFIG = {
  // Multi-horizon momentum (hours) with weights; shorter horizons react,
  // longer horizons confirm. A signal must agree across horizons to size up.
  horizons: [
    { hours: 6, weight: 0.30 },
    { hours: 24, weight: 0.35 },
    { hours: 72, weight: 0.20 },
    { hours: 168, weight: 0.15 },
  ],
  grossCap: 3.0, // sum |weights| ceiling (x equity); perp margin cap is 5x
  netCap: 2.6, // |sum weights| ceiling: never a one-way 3x bet
  perCoinCap: 1.0, // single-coin |weight| ceiling
  volTargetDaily: 0.028, // aim ~2.8% daily portfolio vol before guards
  minSignal: 0.15, // |signal| below this = flat for that coin
  rebalanceBand: 0.035, // trade only if |target-current| > 3.5% of equity
  maxOrderFrac: 0.24, // venue caps one opening order at 25% of equity
  dayStop: -0.025, // UTC-day PnL <= -2.5%: flatten, halt to next UTC day
  dayLock: 0.055, // UTC-day PnL >= +5.5%: cut gross to lockScale
  lockScale: 0.35,
  peakDrawdownHalve: 0.07, // equity 7% below peak: halve gross
};

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function logReturns(closes) {
  const out = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > 0 && closes[i - 1] > 0) out.push(Math.log(closes[i] / closes[i - 1]));
  }
  return out;
}

export function stdev(xs) {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

/** Hourly volatility from the most recent `window` hourly closes. */
export function hourlyVol(closes, window = 168) {
  return stdev(logReturns(closes.slice(-window - 1)));
}

/**
 * Momentum signal in [-1, 1]: each horizon's log return is z-scored by its
 * own volatility scale (sigma_h * sqrt(hours)), squashed with tanh, then
 * blended. Agreement across horizons pushes |signal| toward 1; a lone spike
 * on one horizon stays small — exactly the shape gamma=10 rewards.
 */
export function momentumSignal(closes, cfg = CONFIG) {
  const sigmaH = hourlyVol(closes);
  if (!(sigmaH > 0) || closes.length < 25) return 0;
  const last = closes[closes.length - 1];
  let signal = 0;
  let wsum = 0;
  for (const { hours, weight } of cfg.horizons) {
    if (closes.length <= hours) continue;
    const past = closes[closes.length - 1 - hours];
    if (!(past > 0)) continue;
    const z = Math.log(last / past) / (sigmaH * Math.sqrt(hours));
    signal += weight * Math.tanh(z / 1.6);
    wsum += weight;
  }
  return wsum > 0 ? clamp(signal / wsum, -1, 1) : 0;
}

/**
 * Target weights (fraction of equity, signed) per base coin.
 * Raw weight = signal scaled so a full-conviction coin contributes roughly
 * volTargetDaily/sqrt(N) of daily vol; then per-coin, gross and net caps.
 * `scale` applies the guard multiplier (day lock / drawdown / halt = 0).
 */
export function targetWeights(seriesByBase, cfg = CONFIG, scale = 1) {
  const bases = Object.keys(seriesByBase);
  const raw = {};
  for (const base of bases) {
    const closes = seriesByBase[base];
    const signal = momentumSignal(closes, cfg);
    if (Math.abs(signal) < cfg.minSignal) {
      raw[base] = 0;
      continue;
    }
    const dailyVol = Math.max(hourlyVol(closes) * Math.sqrt(24), 0.008);
    const unit = (cfg.volTargetDaily / Math.sqrt(Math.max(bases.length, 1))) / dailyVol;
    // Signal shaping: moderate-but-agreeing signals size up (exponent < 1),
    // full conviction still caps — brave gross, shaped variance.
    const shaped = Math.sign(signal) * Math.pow(Math.abs(signal), 0.7);
    raw[base] = clamp(shaped * unit * 2.6, -cfg.perCoinCap, cfg.perCoinCap);
  }
  // Gross cap.
  let gross = Object.values(raw).reduce((a, w) => a + Math.abs(w), 0);
  if (gross > cfg.grossCap) {
    const f = cfg.grossCap / gross;
    for (const b of bases) raw[b] *= f;
    gross = cfg.grossCap;
  }
  // Net cap: shrink the majority side proportionally.
  let net = Object.values(raw).reduce((a, w) => a + w, 0);
  if (Math.abs(net) > cfg.netCap) {
    const excess = Math.abs(net) - cfg.netCap;
    const side = Math.sign(net);
    const sideGross = bases.reduce((a, b) => a + (Math.sign(raw[b]) === side ? Math.abs(raw[b]) : 0), 0);
    if (sideGross > 0) {
      const f = Math.max(0, 1 - excess / sideGross);
      for (const b of bases) if (Math.sign(raw[b]) === side) raw[b] *= f;
    }
    net = Object.values(raw).reduce((a, w) => a + w, 0);
  }
  for (const b of bases) raw[b] *= scale;
  return raw;
}

/** Guard multiplier + phase from UTC-day PnL and peak drawdown. */
export function guardScale({ dayPnlFrac, peakDrawdownFrac }, cfg = CONFIG) {
  if (dayPnlFrac <= cfg.dayStop) return { scale: 0, phase: 'halt' };
  let scale = 1;
  let phase = 'trade';
  if (dayPnlFrac >= cfg.dayLock) {
    scale *= cfg.lockScale;
    phase = 'lock';
  }
  if (peakDrawdownFrac >= cfg.peakDrawdownHalve) {
    scale *= 0.5;
    phase = phase === 'lock' ? 'lock+dd' : 'dd';
  }
  return { scale, phase };
}

/**
 * Orders to move current notionals (signed USD by symbol) to target weights.
 * Skips dust inside the rebalance band; chunks opening orders under the
 * venue's 25%-of-equity single-order cap. Closing/reducing orders are sent
 * as qty when the caller supplies prices, else notional (bot decides).
 */
export function planOrders({ equity, targets, currentNotional, prices, cfg = CONFIG }) {
  const orders = [];
  for (const { base, symbol } of UNIVERSE) {
    const target = (targets[base] ?? 0) * equity;
    const current = currentNotional[symbol] ?? 0;
    let delta = target - current;
    if (Math.abs(delta) < cfg.rebalanceBand * equity) continue;
    // Chunk: each order at most maxOrderFrac of equity.
    while (Math.abs(delta) > 1) {
      const chunk = clamp(delta, -cfg.maxOrderFrac * equity, cfg.maxOrderFrac * equity);
      orders.push({
        symbol,
        base,
        side: chunk > 0 ? 'buy' : 'sell',
        notional: Math.abs(chunk),
        price: prices[base] ?? null,
        closing: Math.sign(chunk) !== Math.sign(current) && Math.abs(chunk) <= Math.abs(current) + 1,
      });
      delta -= chunk;
      if (orders.length > 60) break;
    }
  }
  return orders;
}

/** Annualized MPPM(gamma) over daily returns — the race objective. */
export function mppm(dailyReturns, gamma = 10, periodsPerYear = 365) {
  if (!dailyReturns.length) return 0;
  const mean = dailyReturns.reduce((a, r) => {
    const g = Math.pow(Math.max(1 + r, 1e-12), 1 - gamma);
    return a + g;
  }, 0) / dailyReturns.length;
  return (periodsPerYear / (1 - gamma)) * Math.log(mean);
}
