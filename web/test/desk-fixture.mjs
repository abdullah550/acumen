/* A small risk model with round numbers, so tests can be checked by hand. Factors: market, rupee, one sector (banks). */
export const F = [[1.44, -0.05, 0.1], [-0.05, 0.09, 0], [0.1, 0, 0.5]];
export const FS = [[1.44, -0.2, 0.1], [-0.2, 1.0, 0], [0.1, 0, 0.5]];

const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const full = s => [s.b[0], s.b[1], s.sf >= 0 ? s.b[2] : 0];
function responses(B, Fm) {
  const col = j => Fm.map(r => r[j]);
  const gm = col(0).map(v => v / Fm[0][0]);
  const gx = col(1).map(v => v / Fm[1][1]);
  // joint: solve the 2x2 system on the first two factors
  const [a, b, c, d] = [Fm[0][0], Fm[0][1], Fm[1][0], Fm[1][1]];
  const det = a * d - b * c;
  const inv = [[d / det, -b / det], [-c / det, a / det]];
  const G = [0, 1, 2].map(k => [Fm[k][0] * inv[0][0] + Fm[k][1] * inv[1][0], Fm[k][0] * inv[0][1] + Fm[k][1] * inv[1][1]]);
  return { sm: dot(B, gm), sx: dot(B, gx), jm: dot(B, G.map(r => r[0])), jx: dot(B, G.map(r => r[1])) };
}
const mk = (id, sym, sec, b, sf, iv, adv, px, extra = {}) => {
  const s = { id: `PSX:${sym}`, sym, name: `${sym} Ltd`, sec, px, adv, b, sf, iv, rv: 1, rs: sec === 'Banks' ? 2.5 : 0, ret: [0.5, 1, 2, 3, 4, 5, 6], sig: {}, pe: 6, ...extra };
  return { ...s, ...Object.fromEntries(Object.entries(responses(full(s), FS)).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6])) };
};
export const shares = [
  mk(0, 'AAA', 'Banks', [1.0, -0.1, 0.8], 2, 1.0, 50e6, 100),
  mk(1, 'BBB', 'Banks', [0.9, 0.0, 0.7], 2, 1.2, 30e6, 200),
  mk(2, 'CCC', 'Cement', [1.2, -0.2, null], -1, 1.5, 2e6, 50),
  mk(3, 'DDD', 'Food', [0.6, 0.1, null], -1, 0.9, 80e6, 400),
];
const T = 300;
const lcg = seed => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const rnd = lcg(7);
export const series = { dates: Array.from({ length: T }, (_, i) => `d${i}`), f: [0, 1, 2].map(k => Array.from({ length: T }, () => Math.round((rnd() - 0.5) * (k === 0 ? 400 : k === 1 ? 120 : 200)))) };

export const R = {
  ready: true, asof: '2026-10-30',
  model: { trading_days: 250, n_shares: shares.length, n_factors: 3, quality: {} },
  factors: { names: ['Market', 'USD/PKR', 'Banks'], cov: F, cov_stress: FS },
  market: { vol_now: 20, vol_year: 22, vol_ratio: 0.9, worst: { '1d': -5, '5d': -9, '21d': -20, '63d': -17 }, dd_pct: -5 },
  shares, series,
  scen: { rate: { valuation_pct_per_pp: 2.0, sector_pp: { Banks: 2.5 } }, presets: [], replays: [] },
  defaults: { rules: { max_position_pct: 10, max_sector_pct: 30, min_cash_pct: 5, max_cash_pct: 50, min_positions: 3, max_vol_pct: 25, max_var_pct: 2.5, max_beta: 1.2, max_stress_loss_pct: 25, max_days_to_sell: 5, min_adv_value: 1000000, warn_at: 0.9 }, liquidity: { participation_pct: 20 } },
  events: [],
};
export { dot, full };
