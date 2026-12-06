// Node-side environment for GitHub Actions: reads wrangler.toml [vars] and talks to D1 over Cloudflare's HTTP API.
import { readFileSync } from 'node:fs';

export function loadEnv() {
  const toml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
  const vars = {};
  let section = '';
  for (const line of toml.split('\n')) {
    const s = line.trim();
    if (s.startsWith('[')) { section = s; continue; }
    const m = s.match(/^([A-Za-z_]+)\s*=\s*"([^"]*)"/);
    if (m && section === '[vars]') vars[m[1]] = m[2];
    if (m && m[1] === 'database_id') vars.DATABASE_ID = m[2];
  }
  return { ...vars, ...process.env };
}

class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...p) { return new Stmt(this.db, this.sql, p); }
  async all() { return { results: (await this.db.query(this.sql, this.params)).results || [] }; }
  async first() { return (await this.all()).results[0] || null; }
  async run() { return this.db.query(this.sql, this.params); }
}

export function d1(env) {
  const { CLOUDFLARE_ACCOUNT_ID: acct, CLOUDFLARE_API_TOKEN: token, DATABASE_ID: id } = env;
  if (!acct || !token || !id) throw new Error('Missing CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN / database_id');
  const url = `https://api.cloudflare.com/client/v4/accounts/${acct}/d1/database/${id}/query`;
  const db = {
    async query(sql, params = []) {
      for (let attempt = 0; ; attempt++) {
        const r = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ sql, params }),
        });
        const j = await r.json().catch(() => ({}));
        if (j.success) return j.result[0];
        if (attempt < 2 && (r.status === 429 || r.status >= 500)) { await sleep(1000 * (attempt + 1)); continue; }
        throw new Error(`D1 ${r.status}: ${JSON.stringify(j.errors || j).slice(0, 300)}`);
      }
    },
    prepare(sql) { return new Stmt(db, sql); },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
    // Multi-row insert, respecting D1's 100 bound-parameter limit.
    async bulkInsert(table, cols, rows, verb = 'INSERT OR IGNORE') {
      const per = Math.max(1, Math.floor(100 / cols.length));
      for (let i = 0; i < rows.length; i += per) {
        const chunk = rows.slice(i, i + per);
        const ph = chunk.map(() => `(${cols.map(() => '?').join(',')})`).join(',');
        await db.query(`${verb} INTO ${table}(${cols.join(',')}) VALUES ${ph}`, chunk.flat());
      }
    },
  };
  return db;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Simple rate limiter: at most `perSec` starts per second, `conc` in flight.
export async function pool(items, fn, { conc = 6, perSec = 8 } = {}) {
  const out = new Array(items.length);
  let i = 0, last = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      const wait = Math.max(0, last + 1000 / perSec - Date.now());
      last = Date.now() + wait;
      if (wait) await sleep(wait);
      try { out[idx] = await fn(items[idx], idx); } catch (e) { out[idx] = { error: String(e.message || e) }; }
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  return out;
}
