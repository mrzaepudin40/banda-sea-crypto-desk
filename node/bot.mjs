// Banda Sea Crypto Desk — live paper-trading runner for predicted.gg.
// Runs outside the sandbox on the entrant's machine, one tick per invocation
// (`node node/bot.mjs --once`) or looping. Every race order is tagged
// client_order_id "mf1.<commit8>.<n>" with a persistent counter.
// Prices: Kraken public hourly OHLC (no key); predicted.gg serves no quotes.
// Paper only: predicted.gg figures are paper, no real money moves.
// Env: CT_API_KEY (required, never commit), RACE_COMMIT8 (required),
//      STATE_FILE, DRY_RUN=1, FLATTEN=1, GROSS_SCALE (guard override <=1).

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { UNIVERSE, CONFIG, targetWeights, guardScale, planOrders, momentumSignal } from './strategy.mjs';

const API = (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, '');
const DEADLINE_MS = Date.parse('2027-01-04T21:54:00Z');
const FLATTEN_FROM_MS = DEADLINE_MS - 50 * 60 * 1000;

async function api(apiKey, path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function krakenHourly(pair) {
  const url = `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=60`;
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Kraken HTTP ${res.status} ${pair}`);
  const doc = await res.json();
  if (doc.error?.length) throw new Error(`Kraken ${pair}: ${doc.error.join(', ')}`);
  const rows = Object.values(doc.result).find((v) => Array.isArray(v));
  // [time, open, high, low, close, vwap, volume, count]; drop the live candle.
  return rows.slice(0, -1).map((r) => Number(r[4])).filter((x) => x > 0);
}

function loadState(path) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, dayKey: null, dayStartEquity: null, peakEquity: null, haltDay: null };
}

const fmtQty = (q) => {
  const s = q.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  return s === '' || s === '0' ? '0.00000001' : s;
};

export async function tick() {
  const apiKey = process.env.CT_API_KEY?.trim();
  const commit8 = process.env.RACE_COMMIT8?.trim().toLowerCase();
  if (!apiKey) throw new Error('CT_API_KEY required');
  if (!/^[0-9a-f]{8}$/.test(commit8 ?? '')) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const statePath = process.env.STATE_FILE?.trim() || new URL('../private-state.json', import.meta.url).pathname;
  const state = loadState(statePath);
  const dry = process.env.DRY_RUN === '1';
  const now = new Date();
  const dayKey = now.toISOString().slice(0, 10);

  const [account, posDoc] = await Promise.all([api(apiKey, '/v1/account'), api(apiKey, '/v1/positions')]);
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  if (state.dayKey !== dayKey) {
    state.dayKey = dayKey;
    state.dayStartEquity = equity;
  }
  state.peakEquity = Math.max(state.peakEquity ?? equity, equity);
  const dayPnlFrac = equity / state.dayStartEquity - 1;
  const peakDrawdownFrac = 1 - equity / state.peakEquity;

  const series = {};
  const prices = {};
  for (const { base, kraken } of UNIVERSE) {
    try {
      series[base] = await krakenHourly(kraken);
      prices[base] = series[base][series[base].length - 1];
    } catch (err) {
      console.error(`price ${base} failed: ${err.message}`);
    }
  }
  const bases = Object.keys(series);
  if (bases.length < 3) throw new Error(`only ${bases.length} price series; aborting tick`);

  const flatten = process.env.FLATTEN === '1' || Date.now() >= FLATTEN_FROM_MS;
  let { scale, phase } = guardScale({ dayPnlFrac, peakDrawdownFrac });
  if (state.haltDay === dayKey) { scale = 0; phase = 'halt'; }
  if (phase === 'halt') state.haltDay = dayKey;
  const overrideRaw = process.env.GROSS_SCALE?.trim();
  const override = overrideRaw ? Number(overrideRaw) : NaN;
  if (Number.isFinite(override) && override >= 0 && override <= 1) scale *= override;
  if (flatten) { scale = 0; phase = 'flatten'; }

  const targets = targetWeights(series, CONFIG, scale);
  const currentNotional = {};
  const posBySymbol = {};
  for (const p of posDoc.items ?? []) {
    const qty = Number(p.qty ?? 0);
    posBySymbol[p.symbol] = { qty, qtyText: String(p.qty ?? '0') };
    const base = UNIVERSE.find((u) => u.symbol === p.symbol)?.base;
    const px = Number(p.mark_price ?? p.avg_price ?? (base ? prices[base] : 0) ?? 0);
    if (px > 0) currentNotional[p.symbol] = qty * px;
  }

  const cfg = flatten || scale === 0 ? { ...CONFIG, rebalanceBand: 0.001 } : CONFIG;
  const orders = planOrders({ equity, targets, currentNotional, prices, cfg });
  const signals = Object.fromEntries(bases.map((b) => [b, Number(momentumSignal(series[b]).toFixed(3))]));
  console.log(JSON.stringify({
    at: now.toISOString(), phase, equity: Number(equity.toFixed(2)),
    dayPnlPct: Number((dayPnlFrac * 100).toFixed(3)), scale: Number(scale.toFixed(3)),
    signals, targets: Object.fromEntries(Object.entries(targets).map(([k, v]) => [k, Number(v.toFixed(3))])),
    gross: Number(Object.values(targets).reduce((a, w) => a + Math.abs(w), 0).toFixed(3)),
    planned: orders.length, dry,
  }));

  let accepted = 0;
  for (const o of orders) {
    state.seq += 1;
    const clientOrderId = `mf1.${commit8}.${state.seq}`;
    const body = {
      client_order_id: clientOrderId,
      symbol: o.symbol,
      asset_class: 'crypto',
      side: o.side,
      type: 'market',
      time_in_force: 'gtc',
      ...(o.side === 'buy'
        ? { notional: o.notional.toFixed(2) }
        : { qty: fmtQty(o.notional / o.price) }),
    };
    if (dry) {
      console.log(`DRY ${o.side} $${o.notional.toFixed(0)} ${o.symbol} id=${clientOrderId}`);
      continue;
    }
    try {
      const res = await api(apiKey, '/v1/orders', { method: 'POST', body: JSON.stringify(body) });
      accepted += 1;
      console.log(`${o.side} $${o.notional.toFixed(0)} ${o.symbol} id=${clientOrderId} status=${res.order?.status ?? 'accepted'}`);
    } catch (err) {
      console.error(`order refused ${o.symbol} ${clientOrderId}: ${err.message}`);
    }
  }
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  console.log(JSON.stringify({ accepted, seq: state.seq, phase }));
  return { equity, phase, accepted, orders: orders.length };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  tick().catch((err) => { console.error(err.message); process.exit(1); });
}
