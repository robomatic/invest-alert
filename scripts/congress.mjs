// Bot 2 — House PTRs (clerk PDFs) and Senate eFD periodic transaction reports. Runs hourly in GitHub Actions.
import { unzipSync, strFromU8 } from 'fflate';
import * as cheerio from 'cheerio';
import { get, today } from '../src/http.js';
import { insertEvent } from '../src/events.js';
import { issuerByCik } from '../src/issuers.js';
import { sleep } from './lib/env.mjs';

const LEG = 'https://unitedstates.github.io/congress-legislators';

export async function loadLegislators() {
  const [legs, members, comms] = await Promise.all(
    ['legislators-current.json', 'committee-membership-current.json', 'committees-current.json']
      .map((f) => get(`${LEG}/${f}`, { retries: 2 }).then((r) => r.json())),
  );
  const names = Object.fromEntries(comms.map((c) => [c.thomas_id, c.name.replace(/^(House|Senate) Committee on /, '')]));
  const byBio = {};
  for (const [cid, list] of Object.entries(members)) {
    if (cid.length !== 4 || !names[cid]) continue; // top-level committees only
    for (const m of list) (byBio[m.bioguide] ||= []).push({ id: cid, name: names[cid] });
  }
  const house = {}, senate = [];
  for (const l of legs) {
    const t = l.terms[l.terms.length - 1];
    const info = {
      bioguide: l.id.bioguide,
      first: l.name.first, last: l.name.last, nick: l.name.nickname,
      full: l.name.official_full || `${l.name.first} ${l.name.last}`,
      party: (t.party || '?')[0], state: t.state, type: t.type, district: t.district ?? 0,
      committees: byBio[l.id.bioguide] || [],
    };
    if (t.type === 'rep') house[`${t.state}${Number(t.district) || 0}`] = info;
    else senate.push(info);
  }
  return { house, senate };
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
function matchSenator(senate, first, last) {
  const c = senate.filter((s) => norm(s.last) === norm(last) || norm(last).endsWith(norm(s.last)));
  if (c.length <= 1) return c[0] || null;
  return c.find((s) => norm(first).startsWith(norm(s.first).slice(0, 3)) || norm(first).startsWith(norm(s.nick).slice(0, 3))) || c[0];
}

const mdyToIso = (s) => {
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
};
export function parseAmount(s) {
  const nums = (String(s).match(/\$[\d,]+/g) || []).map((x) => Number(x.replace(/[$,]/g, '')));
  if (!nums.length) return { low: null, high: null };
  if (/over/i.test(s)) return { low: nums[0] + 1, high: null };
  return { low: nums[0], high: nums[1] ?? nums[0] };
}

// --- SEC ticker -> CIK map (for sector lookups) ---
let tickerMap;
async function cikForTicker(ticker, ua) {
  if (!tickerMap) {
    const j = await (await get('https://www.sec.gov/files/company_tickers.json', { ua, retries: 2 })).json();
    tickerMap = Object.fromEntries(Object.values(j).map((r) => [r.ticker.toUpperCase(), r]));
  }
  return tickerMap[ticker.toUpperCase().replace('.', '-')] || tickerMap[ticker.toUpperCase()] || null;
}

async function enrich(db, ev, ua) {
  const hit = await cikForTicker(ev.ticker, ua).catch(() => null);
  if (!hit) return ev;
  const iss = await issuerByCik(db, hit.cik_str, ua);
  ev.issuer_cik = String(hit.cik_str);
  ev.issuer = ev.issuer || iss?.name || hit.title;
  ev.sector = iss?.sector || null;
  return ev;
}

// --- House ---
export function parseHouseIndex(xml) {
  return [...xml.matchAll(/<Member>([\s\S]*?)<\/Member>/g)].map(([, m]) => {
    const f = (t) => ((m.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1] || '').trim();
    return { first: f('First'), last: f('Last'), type: f('FilingType'), stateDst: f('StateDst'), year: f('Year'), filed: mdyToIso(f('FilingDate')), docId: f('DocID') };
  });
}

// Electronic House PTR text -> purchases of stock with a ticker.
export function parseHousePtrText(text) {
  const t = text.replace(/\s+/g, ' ');
  const re = /\(([A-Z][A-Z0-9.\-]{0,9})\)\s*\[([A-Z]{2})\]\s*(P|S \(partial\)|S|E)\s+(\d{1,2}\/\d{1,2}\/\d{4})\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*((?:\$[\d,]+\s*-\s*\$[\d,]+)|(?:Over \$[\d,]+)|(?:\$[\d,]+))/g;
  const out = [];
  let m, prevEnd = 0;
  while ((m = re.exec(t))) {
    const before = t.slice(prevEnd, m.index).trim();
    prevEnd = re.lastIndex;
    if (m[3] !== 'P' || !['ST'].includes(m[2])) continue;
    const owner = (before.match(/\b(SP|JT|DC)\b\s/) || [])[1] || 'Self';
    out.push({ ticker: m[1], owner, tradeDate: mdyToIso(m[4]), amount: parseAmount(m[6]) });
  }
  return out;
}

async function pdfText(buf) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), verbosity: 0, isEvalSupported: false }).promise;
  let s = '';
  for (let p = 1; p <= doc.numPages; p++) {
    const c = await (await doc.getPage(p)).getTextContent();
    s += c.items.map((i) => i.str + (i.hasEOL ? '\n' : ' ')).join('') + '\n';
  }
  return s;
}

async function house({ db, c, leg, days, status, seen, stats, events }) {
  const now = new Date();
  const years = now.getUTCMonth() === 0 ? [now.getUTCFullYear() - 1, now.getUTCFullYear()] : [now.getUTCFullYear()];
  const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  for (const y of years) {
    const zip = new Uint8Array(await (await get(`https://disclosures-clerk.house.gov/public_disc/financial-pdfs/${y}FD.zip`, { retries: 2, timeoutMs: 60000 })).arrayBuffer());
    const files = unzipSync(zip);
    const xmlName = Object.keys(files).find((n) => n.toLowerCase().endsWith('.xml'));
    const rows = parseHouseIndex(strFromU8(files[xmlName])).filter((r) => r.type === 'P' && r.filed && r.filed >= cutoff);
    for (const r of rows) {
      const fid = `house:${r.docId}`;
      if (seen.has(fid)) continue;
      const url = `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${r.year || y}/${r.docId}.pdf`;
      stats.housePtrs++;
      try {
        const text = await pdfText(await (await get(url, { retries: 1, timeoutMs: 30000 })).arrayBuffer());
        const txs = parseHousePtrText(text);
        if (text.replace(/\s/g, '').length < 200) stats.paper++;
        const st = r.stateDst.slice(0, 2), dst = Number(r.stateDst.slice(2)) || 0;
        const m = leg.house[`${st}${dst}`];
        const person = m ? `Rep. ${m.full} (${m.party}-${st})` : `Rep. ${r.first} ${r.last} (${r.stateDst})`;
        for (const [i, t] of txs.entries()) {
          events.push(await enrich(db, {
            id: `congress:${fid}:${i}`, kind: 'congress', ticker: t.ticker, person, role: 'Representative',
            committees: m?.committees || [], usd_low: t.amount.low, usd_high: t.amount.high,
            trade_date: t.tradeDate, filed_date: r.filed, url, status,
            extra: { chamber: 'house', owner: t.owner, docId: r.docId },
          }, c.ua));
        }
        stats.houseBuys += txs.length;
        seen.add(fid);
        stats.done.push(fid);
      } catch (e) {
        stats.errors.push(`house ${r.docId}: ${e.message}`);
      }
      await sleep(300);
    }
  }
}

// --- Senate eFD (requires accepting the site's terms each session) ---
class Jar {
  constructor() { this.c = {}; }
  take(res) { for (const s of res.headers.getSetCookie?.() || []) { const [kv] = s.split(';'); const i = kv.indexOf('='); this.c[kv.slice(0, i)] = kv.slice(i + 1); } }
  get header() { return Object.entries(this.c).map(([k, v]) => `${k}=${v}`).join('; '); }
}

async function senate({ db, c, leg, days, status, seen, stats, events }) {
  const base = 'https://efdsearch.senate.gov';
  const jar = new Jar();
  const H = (extra = {}) => ({ 'User-Agent': 'Mozilla/5.0 (InvestAlert read-only monitor)', Cookie: jar.header, Referer: `${base}/search/home/`, ...extra });
  let r = await fetch(`${base}/search/home/`, { headers: H(), redirect: 'manual' });
  jar.take(r);
  const html = await r.text();
  const token = (html.match(/name="csrfmiddlewaretoken" value="([^"]+)"/) || [])[1];
  if (!token) throw new Error(`no csrf token (HTTP ${r.status})`);
  r = await fetch(`${base}/search/home/`, {
    method: 'POST', redirect: 'manual',
    headers: H({ 'content-type': 'application/x-www-form-urlencoded' }),
    body: new URLSearchParams({ prohibition_agreement: '1', csrfmiddlewaretoken: token }),
  });
  jar.take(r);
  const start = new Date(Date.now() - days * 86400000);
  const mdy = `${String(start.getUTCMonth() + 1).padStart(2, '0')}/${String(start.getUTCDate()).padStart(2, '0')}/${start.getUTCFullYear()} 00:00:00`;
  r = await fetch(`${base}/search/report/data/`, {
    method: 'POST',
    headers: H({ 'content-type': 'application/x-www-form-urlencoded', 'X-CSRFToken': jar.c.csrftoken || token, Referer: `${base}/search/` }),
    body: new URLSearchParams({
      start: '0', length: '200', report_types: '[11]', filer_types: '[]', submitted_start_date: mdy, submitted_end_date: '',
      candidate_state: '', senator_state: '', office_id: '', first_name: '', last_name: '', csrfmiddlewaretoken: jar.c.csrftoken || token,
    }),
  });
  if (!r.ok) throw new Error(`report search HTTP ${r.status}`);
  const rows = (await r.json()).data || [];
  for (const [first, last, , link, filedMdy] of rows) {
    const href = (String(link).match(/href="([^"]+)"/) || [])[1];
    if (!href) continue;
    const fid = `senate:${href.split('/').filter(Boolean).pop()}`;
    if (seen.has(fid)) continue;
    stats.senatePtrs++;
    const url = base + href;
    if (href.includes('/paper/')) { stats.paper++; seen.add(fid); stats.done.push(fid); continue; }
    try {
      const page = await fetch(url, { headers: H() });
      if (!page.ok) throw new Error(`HTTP ${page.status}`);
      const $ = cheerio.load(await page.text());
      const m = matchSenator(leg.senate, first, last);
      const person = m ? `Sen. ${m.full} (${m.party}-${m.state})` : `Sen. ${first} ${last}`;
      let i = 0;
      $('table tbody tr').each((_, tr) => {
        const td = $(tr).find('td').map((__, d) => $(d).text().replace(/\s+/g, ' ').trim()).get();
        if (td.length < 8) return;
        const [, date, owner, ticker, asset, type, kind, amount] = td;
        if (!/purchase/i.test(kind) || !/stock/i.test(type) || !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(ticker)) return;
        const a = parseAmount(amount);
        events.push({
          id: `congress:${fid}:${i++}`, kind: 'congress', ticker, issuer: asset, person, role: 'Senator',
          committees: m?.committees || [], usd_low: a.low, usd_high: a.high,
          trade_date: mdyToIso(date), filed_date: mdyToIso(filedMdy) || today(), url, status,
          extra: { chamber: 'senate', owner },
        });
      });
      stats.senateBuys += i;
      seen.add(fid);
      stats.done.push(fid);
    } catch (e) {
      stats.errors.push(`senate ${fid}: ${e.message}`);
    }
    await sleep(500);
  }
}

export async function runCongress(db, c, { days = 7, status = 'new' } = {}) {
  const leg = await loadLegislators();
  const { results } = await db.prepare("SELECT id FROM filings WHERE source IN ('house','senate') AND added_at>?")
    .bind(Date.now() - 60 * 86400000).all();
  const seen = new Set(results.map((r) => r.id));
  const stats = { housePtrs: 0, houseBuys: 0, senatePtrs: 0, senateBuys: 0, paper: 0, errors: [], done: [] };
  const events = [];
  const ctx = { db, c, leg, days, status, seen, stats, events };
  try { await house(ctx); } catch (e) { stats.errors.push(`house: ${e.message}`); }
  try { await senate(ctx); } catch (e) { stats.errors.push(`senate: ${e.message}`); }
  for (const ev of events) {
    if (ev.extra?.chamber === 'senate' && ev.ticker) await enrich(db, ev, c.ua);
    await insertEvent(db, ev).run();
  }
  if (stats.done.length) {
    await db.bulkInsert('filings', ['id', 'source', 'done', 'added_at'],
      stats.done.map((id) => [id, id.split(':')[0], 1, Date.now()]));
  }
  const { done, ...rest } = stats;
  return { ...rest, events: events.length, errors: stats.errors.slice(0, 10) };
}
