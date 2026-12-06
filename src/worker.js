// Cloudflare Worker: three cron triggers, each a separate invocation (free plan: 50 outbound requests per run).
//   */5     -> Form 4 queue + scoring/alerts
//   1-59/5  -> whales, first half of the watchlist
//   2-59/5  -> whales, second half
import { cfg } from './config.js';
import { runForm4 } from './form4.js';
import { runWhales } from './whales.js';
import { runScore, logged } from './alerts.js';

export default {
  async scheduled(event, env) {
    const c = cfg(env);
    const db = env.DB;
    if (event.cron === '1-59/5 * * * *') return void (await logged(db, 'whales0', () => runWhales(db, c, 0)));
    if (event.cron === '2-59/5 * * * *') return void (await logged(db, 'whales1', () => runWhales(db, c, 1)));
    await logged(db, 'form4', () => runForm4(db, c));
    await logged(db, 'score', () => runScore(env, db, c));
  },
  async fetch() {
    return new Response('invest-alert: read-only monitor. No public endpoints.', { status: 404 });
  },
};
