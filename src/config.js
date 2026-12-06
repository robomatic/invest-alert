// Settings come from wrangler.toml [vars] (Worker) or the same file parsed by scripts/lib/env.mjs (GitHub Actions).
export function cfg(env = {}) {
  return {
    minInsiderUsd: Number(env.MIN_INSIDER_USD || 250000),
    sectors: String(env.PRIORITY_SECTORS || 'defense,tech,energy')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    cutoff: Number(env.SCORE_CUTOFF || 80),
    ua: env.SEC_USER_AGENT || 'InvestAlert admin@example.com',
    whaleMin: Number(env.WHALE_MIN_WALLETS || 3),
    whaleWindowSec: Number(env.WHALE_WINDOW_MIN || 15) * 60,
    form4Batch: Number(env.FORM4_BATCH || 20),
  };
}
