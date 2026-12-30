// Synthetic-regime simulator: Monte-Carlo hourly paths per coin (correlated
// market factor + idiosyncratic noise, regime drift), run the real
// targetWeights/guard logic on UTC-day splits, report MPPM(gamma=10)
// distribution. Sanity check for sizing, not a promise: live markets differ.
import { CONFIG, targetWeights, guardScale, mppm, UNIVERSE } from './strategy.mjs';

let seed = 1234567;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const gauss = () => (rand() + rand() + rand() + rand() - 2) * 1.4;

function runWeek(regime) {
  const bases = UNIVERSE.map((u) => u.base);
  const history = Object.fromEntries(bases.map((b) => [b, Array(200).fill(100)]));
  // Warm history with the regime so momentum has something to read.
  for (let h = 0; h < 200; h++) {
    const mkt = gauss() * 0.004;
    for (const b of bases) {
      const prev = history[b][history[b].length - 1];
      history[b].push(prev * Math.exp(regime.drift + 0.7 * mkt + gauss() * 0.006));
    }
  }
  let equity = 100000;
  let peak = equity;
  const daily = [];
  for (let day = 0; day < 8; day++) {
    const dayStart = equity;
    let halted = false;
    for (let hour = 0; hour < 24; hour += 4) {
      const dayPnl = equity / dayStart - 1;
      const { scale, phase } = guardScale({ dayPnlFrac: dayPnl, peakDrawdownFrac: 1 - equity / peak });
      if (phase === 'halt') halted = true;
      const weights = targetWeights(history, CONFIG, halted ? 0 : scale);
      // Next 4 hours of market.
      for (let h = 0; h < 4; h++) {
        const mkt = gauss() * 0.0075;
        let portRet = 0;
        for (const b of bases) {
          const r = regime.drift + 0.75 * mkt + gauss() * 0.004;
          const prev = history[b][history[b].length - 1];
          history[b].push(prev * Math.exp(r));
          portRet += (weights[b] ?? 0) * r;
        }
        equity *= 1 + portRet;
        peak = Math.max(peak, equity);
      }
    }
    daily.push(equity / dayStart - 1);
  }
  return { mppm: mppm(daily), totalReturn: equity / 100000 - 1, daily };
}

const regimes = [
  { name: 'steady-rally', drift: 0.00045 },
  { name: 'calm-drift', drift: 0.00012 },
  { name: 'choppy-flat', drift: 0 },
  { name: 'steady-decline', drift: -0.00045 },
];
for (const regime of regimes) {
  const runs = Array.from({ length: 120 }, () => runWeek(regime));
  const scores = runs.map((r) => r.mppm).sort((a, b) => a - b);
  const rets = runs.map((r) => r.totalReturn).sort((a, b) => a - b);
  const q = (xs, p) => xs[Math.floor(p * (xs.length - 1))];
  console.log(
    `${regime.name.padEnd(16)} MPPM median ${q(scores, 0.5).toFixed(3)} p25 ${q(scores, 0.25).toFixed(3)} p75 ${q(scores, 0.75).toFixed(3)}` +
    ` | week return median ${(q(rets, 0.5) * 100).toFixed(2)}% | P(MPPM>0) ${(scores.filter((s) => s > 0).length / scores.length).toFixed(2)}`,
  );
}
