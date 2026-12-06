// Entry point for GitHub Actions: node scripts/cli.mjs <congress|seed-whales|replay|status>
import { readFileSync } from 'node:fs';
import { cfg } from '../src/config.js';
import { logged } from '../src/alerts.js';
import { sendTelegram } from '../src/telegram.js';
import { loadEnv, d1 } from './lib/env.mjs';
import { runCongress } from './congress.mjs';
import { seedWhales } from './seed-whales.mjs';
import { replay } from './replay.mjs';

const env = loadEnv();
const db = d1(env);
const c = cfg(env);
const cmd = process.argv[2];

async function ensureSchema() {
  const sql = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  for (const st of sql.split(';').map((s) => s.trim()).filter(Boolean)) await db.query(st);
}

// Warns on Telegram (at most every 6h) if a Worker job has not succeeded for 30+ minutes.
async function health() {
  const { results } = await db.prepare('SELECT job, MAX(started_at) t FROM runs WHERE ok=1 GROUP BY job').all();
  const last = Object.fromEntries(results.map((r) => [r.job, r.t]));
  const stale = ['form4', 'score', 'whales0', 'whales1'].filter((j) => !last[j] || Date.now() - last[j] > 30 * 60000);
  const warned = Number((await db.prepare("SELECT v FROM kv WHERE k='health_warned'").first())?.v || 0);
  if (stale.length && Date.now() - warned > 6 * 3600000) {
    await sendTelegram(env, `⚠️ invest-alert: no successful run in 30+ min for: ${stale.join(', ')}. Check the Cloudflare Worker.`);
    await db.prepare("INSERT OR REPLACE INTO kv(k,v) VALUES ('health_warned',?)").bind(String(Date.now())).run();
  }
  await db.prepare('DELETE FROM runs WHERE started_at<?').bind(Date.now() - 14 * 86400000).run();
  await db.prepare('DELETE FROM whale_trades WHERE ts<?').bind(Math.floor(Date.now() / 1000) - 3 * 86400).run();
  return { stale };
}

const jobs = {
  congress: async () => {
    await logged(db, 'congress', () => runCongress(db, c, { days: 7 }));
    await logged(db, 'health', health);
  },
  'seed-whales': () => logged(db, 'seed-whales', () => seedWhales(db)),
  replay: async () => {
    await logged(db, 'seed-whales', () => seedWhales(db));
    await logged(db, 'replay', () => replay(db, c, env, { days: Number(process.env.REPLAY_DAYS || 7) }));
  },
  status: async () => {
    const { results } = await db.prepare('SELECT job, ok, ms, info, datetime(started_at/1000,"unixepoch") at FROM runs ORDER BY id DESC LIMIT 20').all();
    console.table(results);
  },
};

if (!jobs[cmd]) { console.error(`Usage: node scripts/cli.mjs <${Object.keys(jobs).join('|')}>`); process.exit(2); }
await ensureSchema();
const res = await jobs[cmd]();
console.log(JSON.stringify(res ?? {}, null, 2));
if (res && res.ok === 0) process.exit(1);
