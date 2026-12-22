import test from 'node:test';
import assert from 'node:assert/strict';
import { freshnessVerdict, benchmarkVerdict, fallsVerdict } from '../scripts/lib/freshness.mjs';
import { combineFreshnessVerdicts, stockFreshnessVerdict } from '../scripts/lib/stock-freshness.mjs';

// The watchdog's whole job is to be right about two things: silent when the site
// is current, including on every weekend and public holiday, and loud the moment
// it is not. A false alarm every Sunday is how a watchdog gets turned off — and
// a grace period is how one gets ignored at exactly the hour it is needed.

const at = (iso) => new Date(iso);
const hoursBefore = (iso, h) => new Date(Date.parse(iso) - h * 3600000).toISOString();

test('agreeing with TEFAS is the only definition of current', () => {
  const v = freshnessVerdict({
    siteDate: '2026-09-01', tefasDate: '2026-09-01', now: at('2026-09-01T20:00:00Z'),
  });
  assert.equal(v.ok, true);
  assert.equal(v.level, 'none');
});

test('a weekend is quiet, because TEFAS is behind the calendar too', () => {
  // Sunday. TEFAS's newest date is Friday's, and so is the site's: nothing is
  // wrong, and a check written against the calendar would cry every weekend.
  const v = freshnessVerdict({
    siteDate: '2026-08-28', tefasDate: '2026-08-28', now: at('2026-08-30T18:00:00Z'),
  });
  assert.equal(v.ok, true);
});

// The regression this file exists for. The first version forgave a gap before
// 09:00 UTC on the theory that TEFAS had not published yet. On 2026-09-03 TEFAS
// had published, the site was a day behind at 04:37, and the watchdog said
// "grace" and did nothing. There is no hour at which a real gap is acceptable.
test('a gap before dawn is still a gap', () => {
  const now = at('2026-09-03T04:37:00Z');
  const v = freshnessVerdict({
    siteDate: '2026-09-02',
    tefasDate: '2026-09-03',
    lastUpdated: hoursBefore(now.toISOString(), 1),
    now,
  });
  assert.equal(v.ok, false);
  assert.equal(v.level, 'heal', 'must act, not wait for a business hour');
  assert.equal(v.behindDays, 1);
});

test('a fresh gap asks for a re-run rather than a person', () => {
  const now = at('2026-09-03T12:00:00Z');
  const v = freshnessVerdict({
    siteDate: '2026-09-02',
    tefasDate: '2026-09-03',
    lastUpdated: hoursBefore(now.toISOString(), 0.5),
    now,
  });
  assert.equal(v.level, 'heal');
});

test('a gap the site has not moved out of for hours wants a person', () => {
  // Re-running shows up in lastUpdated within minutes. Hours of no movement
  // means re-running has already been tried and has not worked.
  const now = at('2026-09-03T12:00:00Z');
  const v = freshnessVerdict({
    siteDate: '2026-09-02',
    tefasDate: '2026-09-03',
    lastUpdated: hoursBefore(now.toISOString(), 7),
    now,
  });
  assert.equal(v.level, 'alert');
});

test('the same gap is judged the same whether it opens at dawn or at noon', () => {
  const mk = (nowIso) => freshnessVerdict({
    siteDate: '2026-09-02',
    tefasDate: '2026-09-03',
    lastUpdated: hoursBefore(nowIso, 1),
    now: at(nowIso),
  }).level;
  assert.equal(mk('2026-09-03T04:00:00Z'), mk('2026-09-03T14:00:00Z'));
});

test('more than a weekend behind is a person either way', () => {
  const now = at('2026-09-01T06:00:00Z');
  const v = freshnessVerdict({
    siteDate: '2026-08-26',
    tefasDate: '2026-09-01',
    lastUpdated: hoursBefore(now.toISOString(), 0.2),
    now,
  });
  assert.equal(v.level, 'alert');
  assert.equal(v.behindDays, 6);
});

test('a site that will not say its own date is the loudest failure', () => {
  const v = freshnessVerdict({
    siteDate: null, tefasDate: '2026-09-01', now: at('2026-09-01T06:00:00Z'),
  });
  assert.equal(v.ok, false);
  assert.equal(v.level, 'alert');
  assert.match(v.reason, /did not return a latestDate/);
});

test('and so is a TEFAS that will not answer', () => {
  const v = freshnessVerdict({
    siteDate: '2026-09-01', tefasDate: null, now: at('2026-09-01T06:00:00Z'),
  });
  assert.equal(v.level, 'alert');
});

test('a missing lastUpdated is treated as stuck, not as fine', () => {
  const v = freshnessVerdict({
    siteDate: '2026-09-02', tefasDate: '2026-09-03', now: at('2026-09-03T06:00:00Z'),
  });
  assert.equal(v.level, 'alert');
});

test('a site somehow ahead of TEFAS is not stale', () => {
  const v = freshnessVerdict({
    siteDate: '2026-09-02', tefasDate: '2026-09-01', now: at('2026-09-02T20:00:00Z'),
  });
  assert.equal(v.ok, true);
});

// 2026-09-07 again, from the watchdog's side. The site's date matched TEFAS's,
// so this reported "fresh" while 832 of 2073 funds sat at the previous day.
// Dates agreeing is not the same as the day being complete.
test('a day caught mid-publication is not fresh', () => {
  const now = at('2026-09-07T06:00:00Z');
  const v = freshnessVerdict({
    siteDate: '2026-09-07',
    tefasDate: '2026-09-07',
    lastUpdated: hoursBefore(now.toISOString(), 0.2),
    lagging: 832,
    funds: 2073,
    now,
  });
  assert.equal(v.ok, false);
  assert.equal(v.level, 'heal', 're-running once TEFAS finishes is the fix');
  assert.match(v.reason, /mid-publication/);
});

test('the handful of funds that never print on a given day stay quiet', () => {
  const now = at('2026-09-07T16:00:00Z');
  const v = freshnessVerdict({
    siteDate: '2026-09-07',
    tefasDate: '2026-09-07',
    lastUpdated: hoursBefore(now.toISOString(), 1),
    lagging: 8,
    funds: 2073,
    now,
  });
  assert.equal(v.ok, true, '0.4% is normal, not an incident');
});

test('no lagging figure at all is not treated as a problem', () => {
  const now = at('2026-09-07T16:00:00Z');
  const v = freshnessVerdict({
    siteDate: '2026-09-07', tefasDate: '2026-09-07',
    lastUpdated: hoursBefore(now.toISOString(), 1), now,
  });
  assert.equal(v.ok, true);
});

// ------------------------------------------------- has a re-run been tried
//
// Real times throughout. 32 of the 38 gaps replayed from September to December
// opened an issue on the first look, saying a re-run had failed, before any had
// been started: the evening's last run is always over six hours before the
// morning's first price.

const run = (createdAt, conclusion = 'success', updatedAt = createdAt) =>
  ({ status: conclusion ? 'completed' : 'in_progress', conclusion, createdAt, updatedAt });
const morning = (over = {}) => freshnessVerdict({
  siteDate: '2026-12-21', tefasDate: '2026-12-22',
  lastUpdated: '2026-12-21T23:12:17Z', now: at('2026-12-22T07:14:42Z'),
  runs: [run('2026-12-21T23:10:03Z', 'success', '2026-12-21T23:12:30Z')],
  ...over,
});

test('an ordinary overnight gap is a re-run, not an issue', () => {
  const v = morning();
  assert.equal(v.ok, false);
  assert.equal(v.level, 'heal');
  assert.equal(v.why, undefined);
});

test('a re-run that failed since the gap opened is an issue, and says which', () => {
  const v = morning({ runs: [run('2026-12-22T04:15:08Z', 'failure')] });
  assert.equal(v.level, 'alert');
  assert.match(v.why, /2026-12-22T04:15:08Z \(failure\)/);
});

test('a re-run still going, cancelled, or only just finished has not failed yet', () => {
  const now = at('2026-12-22T04:20:00Z');
  for (const r of [
    run('2026-12-22T04:15:08Z', ''),
    run('2026-12-22T04:15:08Z', 'cancelled'),
    run('2026-12-22T04:15:08Z', 'success', '2026-12-22T04:18:00Z'),
  ]) assert.equal(morning({ now, runs: [r] }).level, 'heal');
});

test('but a re-run asked for hours ago with nothing to show is, whatever became of it', () => {
  const now = at('2026-12-22T10:30:00Z');
  for (const c of ['', 'cancelled', 'success']) {
    assert.equal(morning({ now, runs: [run('2026-12-22T04:15:08Z', c)] }).level, 'alert');
  }
});

test('a failure from before the missing day began was not an attempt at it', () => {
  const v = morning({
    lastUpdated: '2026-12-21T16:00:00Z', runs: [run('2026-12-21T19:00:00Z', 'failure')],
  });
  assert.equal(v.level, 'heal');
});

test('runs that succeed and never bring the day in still reach a person', () => {
  // Every one of them moves lastUpdated, so the site looks alive throughout.
  const v = morning({
    now: at('2026-12-22T21:30:00Z'), lastUpdated: '2026-12-22T21:00:00Z', runs: [],
  });
  assert.equal(v.level, 'alert');
  assert.match(v.why, /2026-12-22 is over/);
});

test('not knowing what was tried falls back to the louder reading', () => {
  assert.equal(morning({ runs: null }).level, 'alert');
});

test('the stocks go by the same rule when the exchange opens', () => {
  const at0714 = (runs) => stockFreshnessVerdict({
    stockData: {
      builtAt: '2026-12-21T23:12:20Z', stocks: [{ c: 'ASELS', qd: '2026-12-21', hd: '2026-12-21' }],
    },
    referenceQuoteDates: new Map([['ASELS', '2026-12-22']]),
    now: at('2026-12-22T07:14:42Z'),
    runs,
  });
  assert.equal(at0714([]).level, 'heal');
  assert.equal(at0714([run('2026-12-22T04:15:08Z', 'failure')]).level, 'alert');
});

// ------------------------------------------------- BIST and the falls

const bench = [
  { d: '2026-12-17', bist100: 10891.5, mmf: 164.8 },
  { d: '2026-12-18', bist100: 11010, mmf: 164.9 },
  { d: '2026-12-21', mmf: 165.4 },
  { d: '2026-12-22', mmf: 165.5, usdtry: 51.46 },
];

test('BIST a day behind the funds is every morning; a skipped day is not', () => {
  assert.equal(benchmarkVerdict(bench.slice(0, 3), '2026-12-21').ok, true, 'Monday morning');
  const v = benchmarkVerdict(bench, '2026-12-22');
  assert.equal(v.level, 'heal');
  assert.match(v.reason, /BIST stops at 2026-12-18, missing 2026-12-21/);
  const two = benchmarkVerdict([...bench, { d: '2026-12-23', mmf: 165.7 }], '2026-12-23');
  assert.equal(two.level, 'alert');
});

test('a benchmark file that was not rebuilt with the funds is stale', () => {
  assert.equal(benchmarkVerdict(bench.slice(0, 2), '2026-12-21').ok, false);
  assert.equal(benchmarkVerdict([], '2026-12-21').ok, false);
});

test('a fall measured over no funds is caught once a price after its low exists', () => {
  const crashes = { episodes: [
    { from: '2026-08-28', to: '2026-10-30', fall: -26.51, funds: 0 },
    { from: '2026-06-18', to: '2026-07-30', fall: -10.35, funds: 1985 },
  ] };
  assert.equal(fallsVerdict(crashes, '2026-10-30').ok, true, 'the low itself has no price after it yet');
  assert.equal(fallsVerdict(crashes, '2026-11-02').level, 'heal');
  assert.equal(fallsVerdict(crashes, '2026-12-22').level, 'alert');
  assert.equal(fallsVerdict({ episodes: crashes.episodes.slice(1) }, '2026-12-22').ok, true);
  assert.equal(fallsVerdict({}, '2026-12-22').ok, false);
});

test('a failing extra check fails the whole verdict and a passing one stays quiet', () => {
  const ok = { ok: true, level: 'none', reason: 'fine' };
  const bad = { ok: false, level: 'alert', reason: 'BIST stops', why: 'days missing' };
  const v = combineFreshnessVerdicts(ok, ok, ok, bad);
  assert.equal(v.ok, false);
  assert.equal(v.level, 'alert');
  assert.equal(v.reason, 'fine; fine; BIST stops');
  assert.equal(v.why, 'days missing');
});
