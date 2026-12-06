// One-time test: replays the last N days of real filings through the same parse + score code,
// stores them (status 'replayed', so they never alert live), and sends a TEST summary to Telegram.
import { get } from '../src/http.js';
import { parseForm4, toInsiderEvent, submissionUrl } from '../src/form4.js';
import { issuerByCik } from '../src/issuers.js';
import { eventRow, EVENT_COLS } from '../src/events.js';
import { scoreEvent } from '../src/score.js';
import { buildBrief } from '../src/brief.js';
import { sendTelegram } from '../src/telegram.js';
import { runCongress } from './congress.mjs';
import { pool } from './lib/env.mjs';

async function form4Accessions(days, ua) {
  const accs = new Map();
  for (let d = 0; d < days; d++) {
    const dt = new Date(Date.now() - d * 86400000);
    const dow = dt.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const ymd = dt.toISOString().slice(0, 10).replace(/-/g, '');
    const q = Math.floor(dt.getUTCMonth() / 3) + 1;
    try {
      const txt = await (await get(`https://www.sec.gov/Archives/edgar/daily-index/${dt.getUTCFullYear()}/QTR${q}/form.${ymd}.idx`, { ua, retries: 2 })).text();
      for (const line of txt.split('\n')) {
        const m = line.match(/^4\s+.*?\s(\d+)\s+\d{8}\s+edgar\/data\/\d+\/(\d{10}-\d{2}-\d{6})\.txt\s*$/);
        if (m) accs.set(m[2], submissionUrl(m[1], m[2]));
      }
    } catch { /* holiday or not yet published */ }
  }
  return accs;
}

export async function replay(db, c, env, { days = 7 } = {}) {
  const t0 = Date.now();
  const accs = await form4Accessions(days, c.ua);
  const entries = [...accs];
  const skips = {};
  const insiders = [];
  await pool(entries, async ([acc, url]) => {
    const txt = await (await get(url, { ua: c.ua, retries: 1 })).text();
    const ev = toInsiderEvent(parseForm4(txt), acc, c.minInsiderUsd);
    if (ev.skip) skips[ev.skip] = (skips[ev.skip] || 0) + 1;
    else insiders.push(ev);
  }, { conc: 6, perSec: 8 });
  for (const ev of insiders) {
    const iss = await issuerByCik(db, ev.issuer_cik, c.ua);
    ev.sector = iss?.sector || null;
    if (!ev.ticker && iss?.ticker) ev.ticker = iss.ticker;
    ev.status = 'replayed';
  }
  await db.bulkInsert('events', EVENT_COLS, insiders.map(eventRow));
  await db.bulkInsert('filings', ['id', 'source', 'url', 'done', 'added_at'],
    entries.map(([acc, url]) => [`f4:${acc}`, 'form4', url, 1, Date.now()]));

  const congress = await runCongress(db, c, { days, status: 'replayed' });

  // Score everything replayed with full context.
  const { results: all } = await db.prepare("SELECT * FROM events WHERE status='replayed'").all();
  const scored = all.map((ev) => ({ ev, s: scoreEvent(ev, all, c) })).sort((a, b) => b.s.score - a.s.score);
  for (const { ev, s } of scored) {
    await db.prepare('UPDATE events SET score=?, reasons=? WHERE id=?').bind(s.score, s.why.join('; '), ev.id).run();
  }
  const passing = scored.filter((x) => x.s.score >= c.cutoff);
  const summary = [
    `🧪 <b>invest-alert replay — last ${days} days (TEST, not live)</b>`,
    `Form 4 filings checked: ${entries.length.toLocaleString('en-US')} → ${insiders.length} CEO/CFO/director open-market buys ≥ $${c.minInsiderUsd.toLocaleString('en-US')}`,
    `Congress PTRs: House ${congress.housePtrs}, Senate ${congress.senatePtrs} → ${congress.events} stock purchases${congress.errors.length ? ` (⚠️ ${congress.errors.length} errors)` : ''}`,
    `Would have alerted (score ≥ ${c.cutoff}): <b>${passing.length}</b> of ${scored.length}`,
    scored.length ? 'Top examples follow, labelled TEST.' : 'Nothing qualified this week.',
  ].join('\n');
  await sendTelegram(env, summary);
  for (const { ev, s } of scored.slice(0, 3)) {
    await sendTelegram(env, await buildBrief(ev, s, { tag: `🧪 <i>TEST replay · ${s.score >= c.cutoff ? 'would alert' : `below cutoff ${c.cutoff}`}</i>` }));
  }
  return {
    minutes: Math.round((Date.now() - t0) / 60000), form4Checked: entries.length, insiderBuys: insiders.length,
    skips, congress, scored: scored.length, passing: passing.length,
    top: scored.slice(0, 5).map(({ ev, s }) => `${s.score} ${ev.kind} ${ev.ticker} ${ev.person}`),
  };
}
