import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, parseForm4, toInsiderEvent, prettyName } from '../src/form4.js';
import { findConsensus } from '../src/whales.js';
import { scoreEvent } from '../src/score.js';
import { buildBrief } from '../src/brief.js';
import { cfg } from '../src/config.js';
import { parseHousePtrText, parseAmount, parseHouseIndex } from '../scripts/congress.mjs';

const c = cfg({});

const form4 = ({ code = 'P', title = 'Chief Executive Officer', director = '0', shares = 20000, price = 25.5, aff = '', foot = '' }) => `
<SEC-DOCUMENT>
<XML>
<ownershipDocument>
  <documentType>4</documentType>
  ${aff}
  <issuer><issuerCik>0000012345</issuerCik><issuerName>Acme Defense Corp</issuerName><issuerTradingSymbol>acme</issuerTradingSymbol></issuer>
  <reportingOwner>
    <reportingOwnerId><rptOwnerCik>0000999</rptOwnerCik><rptOwnerName>SMITH JOHN A</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><isDirector>${director}</isDirector><isOfficer>1</isOfficer><officerTitle>${title}</officerTitle></reportingOwnerRelationship>
  </reportingOwner>
  <nonDerivativeTable>
    <nonDerivativeTransaction>
      <transactionDate><value>2026-12-01</value></transactionDate>
      <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>${code}</transactionCode></transactionCoding>
      <transactionAmounts>
        <transactionShares><value>${shares}</value></transactionShares>
        <transactionPricePerShare><value>${price}</value><footnoteId id="F1"/></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode>
      </transactionAmounts>
    </nonDerivativeTransaction>
  </nonDerivativeTable>
  <footnotes><footnote id="F1">${foot}</footnote></footnotes>
</ownershipDocument>
</XML>`;

test('feed parsing skips 4/A and builds .txt URLs', () => {
  const xml = `<feed><entry><title>4 - Smith John (0000999) (Reporting)</title><link rel="alternate" href="https://www.sec.gov/Archives/edgar/data/12345/000001234526000001/0000012345-26-000001-index.htm"/><id>urn:tag:sec.gov,2008:accession-number=0000012345-26-000001</id></entry>
  <entry><title>4/A - X (1) (Issuer)</title><link href="https://www.sec.gov/Archives/edgar/data/1/x/y-index.htm"/><id>urn:tag:sec.gov,2008:accession-number=0000000001-26-000002</id></entry></feed>`;
  const m = parseFeed(xml);
  assert.equal(m.size, 1);
  assert.equal(m.get('0000012345-26-000001'), 'https://www.sec.gov/Archives/edgar/data/12345/000001234526000001/0000012345-26-000001.txt');
});

test('CEO open-market purchase over $250K qualifies', () => {
  const ev = toInsiderEvent(parseForm4(form4({})), '0000012345-26-000001', 250000);
  assert.equal(ev.kind, 'insider');
  assert.equal(ev.ticker, 'ACME');
  assert.equal(ev.role, 'CEO');
  assert.equal(ev.person, 'John A Smith');
  assert.equal(ev.usd_low, 510000);
});

test('filters: grants, exercises, small, 10b5-1, non-exec roles', () => {
  const f = (o) => toInsiderEvent(parseForm4(form4(o)), 'x', 250000).skip;
  assert.equal(f({ code: 'A' }), 'no P');
  assert.equal(f({ code: 'M' }), 'no P');
  assert.equal(f({ shares: 100 }), 'size');
  assert.equal(f({ aff: '<aff10b5One>1</aff10b5One>' }), '10b5-1');
  assert.equal(f({ foot: 'Purchased pursuant to a Rule 10b5-1 trading plan adopted May 1.' }), '10b5-1');
  assert.equal(f({ foot: 'This purchase was not made pursuant to a Rule 10b5-1 plan.' }), undefined);
  assert.equal(f({ title: 'Chief Operating Officer' }), 'role');
  assert.equal(f({ title: '', director: '1' }), undefined);
  assert.equal(f({ title: 'EVP & CFO' }), undefined);
});

test('prettyName', () => {
  assert.equal(prettyName('DOE JANE'), 'Jane Doe');
  assert.equal(prettyName('Vanguard Capital LLC'), 'Vanguard Capital LLC');
});

test('cluster of 2 execs pushes a CEO buy over 80', () => {
  const ev = { id: 'a', kind: 'insider', ticker: 'ACME', person: 'John Smith', role: 'CEO', usd_low: 1.2e6, trade_date: '2026-12-01', sector: 'defense' };
  const alone = scoreEvent(ev, [], c);
  assert.ok(alone.score < 80, `alone=${alone.score}`);
  const ctx = [{ id: 'b', kind: 'insider', ticker: 'ACME', person: 'Mary Lee', trade_date: '2026-11-28' }];
  const both = scoreEvent(ev, ctx, c);
  assert.ok(both.score >= 80, `cluster=${both.score}`);
  assert.match(both.signal, /Cluster: 2 insiders/);
});

test('committee-sector match', () => {
  const ev = { id: 'x', kind: 'congress', ticker: 'LMT', person: 'Rep. A (R-TX)', usd_low: 50001, usd_high: 100000,
    committees: JSON.stringify([{ id: 'HSAS', name: 'Armed Services' }]), sector: 'defense', trade_date: '2026-11-10' };
  const s = scoreEvent(ev, [], c);
  assert.equal(s.score, 75);
  const s2 = scoreEvent({ ...ev, usd_low: 250001, usd_high: 500000 }, [], c);
  assert.ok(s2.score >= 80);
});

test('whale consensus needs 3 wallets inside 15 minutes', () => {
  const t = (w, ts, usdc = 10000) => ({ wallet: w, condition_id: 'c1', outcome: 'Yes', side: 'BUY', price: 0.4, usdc, ts, title: 'Will X?', event_slug: 'will-x', asset: 'tok' });
  assert.equal(findConsensus([t('a', 0), t('b', 300), t('c', 2000)], 3, 900).length, 0);
  const found = findConsensus([t('a', 0), t('b', 300), t('c', 800), t('a', 850)], 3, 900);
  assert.equal(found.length, 1);
  const s = scoreEvent(found[0], [], c);
  assert.ok(s.score >= 80, `whale=${s.score}`);
});

test('house PTR text parsing', () => {
  const txt = `ID Owner Asset Transaction Type Date Notification Date Amount
  SP Lockheed Martin Corporation - Common Stock (LMT) [ST] P 11/03/2026 11/20/2026 $15,001 - $50,000
  F S : New
  Apple Inc. (AAPL) [ST] S (partial) 11/04/2026 11/20/2026 $1,001 - $15,000
  JT NVIDIA Corporation (NVDA) [ST] P 11/05/2026 11/21/2026 $1,000,001 -
  $5,000,000`;
  const r = parseHousePtrText(txt);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { ticker: 'LMT', owner: 'SP', tradeDate: '2026-11-03', amount: { low: 15001, high: 50000 } });
  assert.equal(r[1].ticker, 'NVDA');
  assert.equal(r[1].amount.high, 5000000);
  assert.deepEqual(parseAmount('Over $50,000,000'), { low: 50000001, high: null });
});

test('house index parsing', () => {
  const xml = '<FinancialDisclosure><Member><Prefix>Hon.</Prefix><Last>Doe</Last><First>Jane</First><Suffix/><FilingType>P</FilingType><StateDst>CA12</StateDst><Year>2026</Year><FilingDate>12/1/2026</FilingDate><DocID>20031234</DocID></Member></FinancialDisclosure>';
  assert.deepEqual(parseHouseIndex(xml)[0], { first: 'Jane', last: 'Doe', type: 'P', stateDst: 'CA12', year: '2026', filed: '2026-12-01', docId: '20031234' });
});

test('brief is exactly 5 lines', async () => {
  const ev = { id: 'a', kind: 'insider', ticker: 'ACME', issuer: 'Acme <Defense>', person: 'John Smith', role: 'CEO', usd_low: 510000, shares: 20000, price: 25.5, trade_date: '2026-12-01', url: 'https://sec.gov/x' };
  const text = await buildBrief(ev, { score: 86, signal: 'Cluster: 2 insiders' }, { prices: false });
  assert.equal(text.split('\n').length, 5);
  assert.match(text, /Acme &lt;Defense&gt;/);
});
