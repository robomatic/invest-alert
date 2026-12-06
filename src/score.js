// Bot 4 — convergence score 0–100. Edit the numbers here to tune; anything below SCORE_CUTOFF is dropped.
import { committeeSectors } from './sectors.js';
import { parseJson } from './events.js';
import { daysBetween } from './http.js';

const near = (a, b, days) => a && b && Math.abs(daysBetween(a.slice(0, 10), b.slice(0, 10))) <= days;
const fmtUsd = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);

export function scoreEvent(ev, ctx, c) {
  let s = 0;
  const why = [];
  const signals = [];
  const add = (pts, reason) => { s += pts; why.push(`${pts >= 0 ? '+' : ''}${pts} ${reason}`); };
  const others = ctx.filter((o) => o.id !== ev.id && o.ticker && o.ticker === ev.ticker);
  const priority = ev.sector && c.sectors.includes(ev.sector);

  if (ev.kind === 'insider') {
    add(40, 'insider open-market buy');
    if (/CEO/.test(ev.role)) add(15, 'CEO');
    else if (/CFO/.test(ev.role)) add(12, 'CFO');
    else add(8, 'director');
    const usd = ev.usd_low || 0;
    if (usd >= 5e6) add(20, '≥$5M');
    else if (usd >= 1e6) add(12, '≥$1M');
    else add(5, '≥ threshold');
    const peers = new Set([ev.person]);
    for (const o of others) if (o.kind === 'insider' && near(o.trade_date, ev.trade_date, 7)) peers.add(o.person);
    if (peers.size >= 3) { add(30, `cluster ${peers.size}`); signals.push(`Cluster: ${peers.size} insiders bought in 7 days (${[...peers].join(', ')})`); }
    else if (peers.size === 2) { add(25, 'cluster 2'); signals.push(`Cluster: 2 insiders bought in 7 days (${[...peers].join(', ')})`); }
    const congress = others.filter((o) => o.kind === 'congress' && near(o.trade_date, ev.trade_date, 30));
    if (congress.length) { add(15, 'congress also bought'); signals.push(`Congress also bought: ${congress.map((o) => o.person).join(', ')}`); }
    if (priority) { add(5, `${ev.sector} sector`); }
  } else if (ev.kind === 'congress') {
    add(35, 'congress purchase');
    const lo = ev.usd_low || 0;
    if (lo >= 1e6) add(30, '≥$1M');
    else if (lo >= 250001) add(20, '≥$250K');
    else if (lo >= 50001) add(10, '≥$50K');
    else if (lo >= 15001) add(5, '≥$15K');
    const ids = (parseJson(ev.committees, []) || []).map((x) => x.id);
    if (priority && committeeSectors(ids).includes(ev.sector)) {
      add(30, `committee oversees ${ev.sector}`);
      signals.push(`Committee-sector match: ${ev.sector}`);
    }
    const members = new Set(others.filter((o) => o.kind === 'congress' && o.person !== ev.person && near(o.trade_date, ev.trade_date, 14)).map((o) => o.person));
    if (members.size) { add(20, `${members.size} other member(s)`); signals.push(`Also bought by: ${[...members].join(', ')}`); }
    const insiders = new Set(others.filter((o) => o.kind === 'insider' && near(o.trade_date, ev.trade_date, 30)).map((o) => o.person));
    if (insiders.size) { add(20, 'insider buying too'); signals.push(`Insiders buying: ${[...insiders].join(', ')}`); }
  } else if (ev.kind === 'whale') {
    const x = parseJson(ev.extra, {}) || {};
    add(70, 'whale consensus');
    if (x.n > 3) add(Math.min(20, 5 * (x.n - 3)), `${x.n} wallets`);
    const usd = ev.usd_low || 0;
    if (usd >= 100000) add(15, `${fmtUsd(usd)} combined`);
    else if (usd >= 25000) add(10, `${fmtUsd(usd)} combined`);
    signals.push(`Whale consensus: ${x.n} wallets on "${x.outcome}" within ${x.spanMin} min`);
  }
  if (ev.sector && !signals.some((t) => t.includes(ev.sector))) signals.push(`Sector: ${ev.sector}${priority ? ' (priority)' : ''}`);
  return { score: Math.max(0, Math.min(100, s)), why, signal: signals.join(' · ') || 'No convergence' };
}
