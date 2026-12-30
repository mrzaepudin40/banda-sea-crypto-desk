# Banda Sea Crypto Desk

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/mrzaepudin40/banda-sea-crypto-desk/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/mrzaepudin40/banda-sea-crypto-desk/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

A leveraged crypto **paper-trading** desk for predicted.gg, built for a
seven-day live race scored by annualized **MPPM (gamma = 10)** over UTC
calendar-day splits. Every figure is paper; no real money moves.

![Banda Sea Crypto Desk](avatar.png)

## Why this shape under gamma = 10

MPPM at gamma 10 is approximately `365 * (mean daily return - 5 * daily
variance)`: variance is taxed five times harder than return is rewarded, and
one liquidation scores the floor. But a timid book cannot reach the paid
places either — the desk therefore sizes **bravely but shaped**:

- **Multi-horizon momentum** — 6h/24h/72h/168h log returns, each z-scored by
  its own volatility scale and tanh-squashed. A coin only sizes up when
  horizons agree; a lone spike stays small.
- **Long and short perps** — BTC, ETH, SOL, XRP, DOGE, LINK, AVAX perpetuals,
  so down-trends earn instead of forcing flat days.
- **Volatility targeting** — per-coin weights scale inversely with daily
  vol toward a ~2.8% daily portfolio vol, with per-coin (1.0x), gross
  (3.0x) and net (2.6x) caps, plus signal shaping so moderate-but-agreeing
  momentum sizes up without going all-in on a spike. Margin headroom stays far from liquidation.
- **Daily guard** — a UTC day at -2.5% flattens and halts until the next
  split; a day at +5.5% cuts gross to 35% to lock the split in. Equity 7%
  below peak halves gross.
- **Low churn** — 3.5%-of-equity rebalance band, orders chunked under the
  venue's 25%-of-equity single-order cap, every order tagged
  `mf1.<commit8>.<n>`.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output/`.
- `PREDICTED.json` — bind-by-receipt file linking the fresh predicted.gg
  agent `banda-sea-crypto-desk` to this entry.
- `node/strategy.mjs` — pure signal/sizing/guard math (unit-tested).
- `node/bot.mjs` — live tick runner (Kraken public hourly OHLC for prices,
  predicted.gg API for account/positions/orders).
- `node/bind.mjs` — deterministic bind-nonce helper.
- `node/simulate.mjs` — synthetic-regime MPPM simulator.
- `tests/` — `node --test` suite.

## Run

```sh
CT_API_KEY=... RACE_COMMIT8=<submitted commit8> STATE_FILE=./state.json npm run tick
npm test
npm run simulate
```

Keys come from the environment only and are never committed. Paper trading
only — no deposit, no real funds.
