// Cloudflare Worker: one cron trigger (free plan: 50 outbound requests per run).
//   */5     -> Form 4 queue + scoring/alerts
import { cfg } from './config.js';
import { runForm4 } from './form4.js';
import { runScore, logged } from './alerts.js';

export default {
  async scheduled(_event, env) {
    const c = cfg(env);
    const db = env.DB;
    await logged(db, 'form4', () => runForm4(db, c));
    await logged(db, 'score', () => runScore(env, db, c));
  },
  async fetch() {
    return new Response('invest-alert: read-only monitor. No public endpoints.', { status: 404 });
  },
};
