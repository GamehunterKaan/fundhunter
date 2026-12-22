import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import {
  fold, fmtMoney, fmtPct, fmtPoints, fmtInt, parseJsonl, filterFunds, sortFunds, LEVERED_FROM, CRASH_PROOF_FROM, THEME_IDS, MIN_THEME,
  ringGeometry, ringPoint, ringPath, spreadLabels, TURN,
  compositionSegments, industryComposition, assetBreakdown,
  returnOver, returnYtd, returnForHorizon, volatility, maxDrawdown, indexSeries,
  alignAndIndex, signOf, HORIZONS, horizonOf, DEFAULT_HORIZON, SORTS, STRINGS, LANGS,
  SPEC_NONE, SPEC_MIN_EQUITY, SPEC_STEPS,
  defaultScreen, encodeScreen, decodeScreen, SCREEN_FILTER_PREFS,
  encodeShareView, decodeShareView, filterShares,
  OWNER_NONE, OWNER_STEPS, CROWD_THIN, CROWD_STEPS, FLOW_WAYS, MIN_FLOW_HOLDERS,
  CONVICTION_STEPS, GOOD_STEPS, FRESH_WAYS, MONEY_WAYS,
  deflate, deflateSeries, yearOf,
  aggregateHoldings, groupHoldings, holdingGroupOf, HOLDING_GROUPS,
  queryMatcher, MATCH,
  squarify,
  EXPOSURE_IDS, decimal, sellableOn, soldTooEarly,
  dataFreshness, marketClosureBound, fundLags, LAGGING_SHARE,
  HEARTBEAT_HOURS, CLOSURE_MIN_DAYS, CLOSURE_MAX_DAYS,
} from '../core.js';
import { usableFiling } from '../quotes.js';
import {
  LIVE_SOURCE, LIVE_REFRESH_MS, LIVE_STALE_MS, liveRequestUrl, parseLiveQuotes, liveClock, freshLive,
} from '../live.js';
import {
  GROUPS, ASSETS, ASSET_CODES, KINDS,
  THEME_INDUSTRIES, THEME_OF_INDUSTRY, THEME_OVERRIDES,
} from '../scripts/lib/taxonomy.mjs';
import { splitRange, weeklyAnchors, ymd } from '../scripts/lib/tefas.mjs';
import { freshnessVerdict } from '../scripts/lib/freshness.mjs';

// ---------------------------------------------------------------- fixtures

const META = {
  groups: GROUPS,
  assets: ASSETS,
  kinds: KINDS,
  categories: [{ tr: 'Para Piyasası Şemsiye Fonu', en: 'Money Market' }],
};

const fund = (over = {}) => ({
  c: 'AAA', n: 'AK PORTFÖY PARA PİYASASI FONU', k: 'YAT',
  cat: 'Para Piyasası Şemsiye Fonu', f: 'AK PORTFÖY',
  d: '2026-08-14', p: 1, sh: 1, iv: 100, sz: 1e9,
  g: { cash: 100 }, t: [], r: {}, ...over,
});

/** Deterministic pseudo-random walk, so volatility tests are reproducible. */
function walk(n, seed = 1, drift = 0.0004, vol = 0.01) {
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const out = [];
  let p = 100;
  const start = Date.UTC(2025, 7, 14);
  for (let i = 0; i < n; i++) {
    p *= 1 + drift + rand() * vol;
    out.push([new Date(start + i * 86400000).toISOString().slice(0, 10), p]);
  }
  return out;
}

// ---------------------------------------------------------------- text

test('fold makes Turkish search diacritic-insensitive both ways', () => {
  assert.equal(fold('ŞİŞE'), 'sise');
  assert.equal(fold('sise'), 'sise');
  assert.equal(fold('İŞ PORTFÖY'), 'is portfoy');
  assert.equal(fold('Iğdır'), 'igdir');
  assert.equal(fold(null), '');
});

// ---------------------------------------------------------------- formatting

test('fmtMoney abbreviates Turkish-lira magnitudes', () => {
  assert.match(fmtMoney(216_900_000_000, 'tr'), /216,9 mr/);
  assert.match(fmtMoney(12_400_000_000_000, 'en'), /12\.4 T/);
  assert.equal(fmtMoney(null, 'tr'), '—');
});

test('fmtMoney moves up a tier when rounding reaches 1000', () => {
  assert.equal(fmtMoney(999_960, 'tr'), '₺1,0 mn');
  assert.equal(fmtMoney(999_960_000, 'tr'), '₺1,0 mr');
  assert.equal(fmtMoney(999_960, 'en'), '₺1.0 M');
  assert.equal(fmtMoney(999_960_000, 'en'), '₺1.0 B');
  assert.equal(fmtMoney(-999_960, 'tr'), '-₺1,0 mn');
  assert.equal(fmtMoney(999.6, 'tr'), '₺1,0 b');
  // Below the rounding edge the lower tier keeps its extra precision.
  assert.equal(fmtMoney(999_940, 'tr'), '₺999,9 b');
});

test('fmtPct keeps the sign when unsigned, and pairs an arrow when signed', () => {
  // Max drawdown is negative and rendered without `signed` — the minus must
  // survive, and in Turkish it belongs ahead of the percent sign.
  assert.equal(fmtPct(-12.5, 'tr', { digits: 1 }), '-%12,5');
  assert.equal(fmtPct(12.5, 'tr', { digits: 1 }), '%12,5');
  assert.equal(fmtPct(-12.5, 'en', { digits: 1 }), '-12.5%');
  assert.equal(fmtPct(3.25, 'tr', { signed: true, digits: 2 }), '▲ %3,25');
  assert.equal(fmtPct(-3.25, 'en', { signed: true, digits: 2 }), '▼ 3.25%');
  assert.equal(fmtPct(null, 'tr'), '—');
});

test('fmtPct takes its sign from the rounded figure, so zero never shows a direction', () => {
  assert.equal(fmtPct(-0.004, 'tr'), '%0,00');
  assert.equal(fmtPct(-0.004, 'en'), '0.00%');
  assert.equal(fmtPct(-0, 'en'), '0.00%');
  assert.equal(fmtPct(0.004, 'tr', { signed: true }), '· %0,00');
  assert.equal(fmtPct(-0.004, 'en', { signed: true }), '· 0.00%');
  assert.equal(fmtPct(-0.03, 'tr', { signed: true, digits: 1 }), '· %0,0');
  // Rounds away from zero, so this one does show a move — and keeps its minus.
  assert.equal(fmtPct(-0.005, 'tr'), '-%0,01');
  assert.equal(fmtPct(-0.005, 'tr', { signed: true }), '▼ %0,01');
});

test('signOf classifies returns for the colour + glyph pairing', () => {
  assert.equal(signOf(1), 'up');
  assert.equal(signOf(-1), 'down');
  assert.equal(signOf(0), 'flat');
  assert.equal(signOf(null), 'flat');
});

test('signOf agrees with the digits the figure is printed to', () => {
  // 0.03 printed to one place is "0,0": a green cell around it would claim a
  // rise the number does not show.
  assert.equal(signOf(0.03, 1), 'flat');
  assert.equal(signOf(-0.04, 1), 'flat');
  assert.equal(signOf(0.06, 1), 'up');
  assert.equal(signOf(0.004), 'flat');
  assert.equal(signOf(-0.006), 'down');
  assert.equal(signOf(0.4, 0), 'flat');
});

test('fmtInt uses Turkish thousands separators', () => {
  assert.equal(fmtInt(1234567, 'tr'), '1.234.567');
  assert.equal(fmtInt(1234567, 'en'), '1,234,567');
});

// ---------------------------------------------------------------- parsing

test('parseJsonl skips blank and truncated lines rather than failing', () => {
  const rows = parseJsonl('{"d":"a"}\n\n{"d":"b"}\n{"d":"trunc"');
  assert.deepEqual(rows.map((r) => r.d), ['a', 'b']);
  assert.deepEqual(parseJsonl(''), []);
});

// ---------------------------------------------------------------- filtering

test('filterFunds matches code, name and manager', () => {
  const funds = [
    fund({ c: 'AAK', n: 'ATA PORTFÖY HİSSE FONU', f: 'ATA PORTFÖY' }),
    fund({ c: 'TI1', n: 'İŞ PORTFÖY PARA PİYASASI FONU', f: 'İŞ PORTFÖY' }),
  ];
  assert.equal(filterFunds(funds, { search: 'aak' }).length, 1);
  assert.equal(filterFunds(funds, { search: 'is portfoy' }).length, 1);
  assert.equal(filterFunds(funds, { search: 'hisse' })[0].c, 'AAK');
  assert.equal(filterFunds(funds, { search: 'zzz' }).length, 0);
});

test('the leverage filter keeps only funds that hold more than they own', () => {
  const funds = [
    fund({ c: 'LEV', lev: 1.8 }),
    fund({ c: 'BIG', lev: 10.64 }),
    fund({ c: 'FLAT', lev: 1 }),
    // Rounding noise is not borrowing: weights are published to two decimals.
    fund({ c: 'EDGE', lev: LEVERED_FROM }),
    // An unknown composition is not a yes, the same rule the other filters use.
    fund({ c: 'UNKNOWN' }),
  ];
  assert.deepEqual(filterFunds(funds, { levered: true }).map((f) => f.c), ['LEV', 'BIG']);
  // Off by default: the unfiltered list is every fund, levered or not.
  assert.equal(filterFunds(funds, {}).length, 5);
  assert.equal(filterFunds(funds, { levered: false }).length, 5);
});

test('the crash filter keeps only funds that held their value through the falls', () => {
  const funds = [
    fund({ c: 'GAIN', cr: { s: 163, n: 10, of: 10, w: -23.24 } }),
    // Exactly 100 is where the fund's own return crosses zero, so it is in.
    fund({ c: 'EDGE', cr: { s: CRASH_PROOF_FROM, n: 10, of: 10, w: 0 } }),
    // Spared most of the fall, but still lost money doing it.
    fund({ c: 'MOST', cr: { s: 88, n: 10, of: 10, w: -8.2 } }),
    fund({ c: 'INDEX', cr: { s: 0, n: 10, of: 10, w: -18.2 } }),
    // Too young to have been measured, which is not the same as having held up.
    fund({ c: 'YOUNG' }),
  ];
  assert.deepEqual(filterFunds(funds, { crashProof: true }).map((f) => f.c), ['GAIN', 'EDGE']);
  assert.equal(filterFunds(funds, {}).length, 5);
  assert.equal(filterFunds(funds, { crashProof: false }).length, 5);
});

test('sorting by crash protection puts unmeasured funds last', () => {
  const funds = [
    fund({ c: 'MID', cr: { s: 88 } }),
    fund({ c: 'YOUNG' }),
    fund({ c: 'BEST', cr: { s: 163 } }),
    fund({ c: 'WORST', cr: { s: -72 } }),
  ];
  assert.deepEqual(
    sortFunds(funds, 'crash', 'desc').map((f) => f.c),
    ['BEST', 'MID', 'WORST', 'YOUNG']
  );
  // Ascending is "who fell hardest", and an unmeasured fund is not an answer to
  // that either — it leads only because there is nothing to rank it on.
  assert.equal(SORTS.crash(funds[1]), -Infinity);
  assert.equal(SORTS.crash(funds[2]), 163);
});

test('the theme list the UI offers is exactly the one the build can emit', () => {
  // THEME_IDS carries the labels and the display order; THEME_INDUSTRIES is
  // build-only and is what actually classifies a share. A theme in one and not
  // the other is either an unreachable filter option or a weight with no name.
  assert.deepEqual([...THEME_IDS].sort(), Object.keys(THEME_INDUSTRIES).sort());
});

test('no industry is claimed by two themes', () => {
  // The themes are a partition, which is what lets a fund page add them up.
  const seen = new Set();
  for (const [id, industries] of Object.entries(THEME_INDUSTRIES)) {
    for (const industry of industries) {
      assert.equal(seen.has(industry), false, `${industry} is in ${id} and somewhere else`);
      seen.add(industry);
      assert.equal(THEME_OF_INDUSTRY.get(industry), id);
    }
  }
  // The overrides have to name a theme that exists, or a share vanishes.
  for (const [ticker, id] of Object.entries(THEME_OVERRIDES)) {
    assert.ok(THEME_IDS.includes(id), `${ticker} is overridden to unknown theme ${id}`);
  }
});

test('the theme filter asks for a real position, not a mention', () => {
  const funds = [
    fund({ c: 'PURE', th: { defence: 62.9, tech: 12 } }),
    fund({ c: 'INDEX', th: { defence: 10.4, banks: 22 } }),
    fund({ c: 'TRACE', th: { defence: 1.2, banks: 40 } }),
    // No filing could be read for this one, which is not the same as holding none.
    fund({ c: 'UNSEEN' }),
  ];
  assert.deepEqual(filterFunds(funds, { theme: 'defence' }).map((f) => f.c), ['PURE', 'INDEX']);
  assert.deepEqual(filterFunds(funds, { theme: 'defence', minTheme: 50 }).map((f) => f.c), ['PURE']);
  assert.deepEqual(filterFunds(funds, { theme: 'defence', minTheme: 1 }).map((f) => f.c),
    ['PURE', 'INDEX', 'TRACE']);
  assert.equal(filterFunds(funds, { theme: 'tourism' }).length, 0);
  assert.equal(filterFunds(funds, {}).length, 4, 'off by default');
});

test('the default share is a position taken on purpose, not an index weight', () => {
  // ASELS is around a tenth of the BIST 30, so every index tracker clears 10%
  // and the threshold has to be meaningful without excluding them by accident.
  assert.ok(MIN_THEME >= 5 && MIN_THEME <= 25);
  const tracker = fund({ c: 'IDX', th: { defence: 10.4 } });
  assert.equal(filterFunds([tracker], { theme: 'defence' }).length, 1);
});

test('the two languages carry exactly the same set of keys', () => {
  // Adding a string to one language and forgetting the other does not throw —
  // t() falls back — it just renders an English label in the middle of a Turkish
  // page, which nobody notices until a user does.
  const [a, b] = LANGS;
  for (const key of Object.keys(STRINGS[a])) {
    assert.notEqual(STRINGS[b][key], undefined, `${b} is missing ${key}`);
  }
  for (const key of Object.keys(STRINGS[b])) {
    assert.notEqual(STRINGS[a][key], undefined, `${a} is missing ${key}`);
  }
  // Same order too, so the two blocks can be read side by side in a diff.
  assert.deepEqual(Object.keys(STRINGS[a]), Object.keys(STRINGS[b]));
});

test('every theme the build can emit has a label in both languages', () => {
  for (const id of THEME_IDS) {
    const key = `theme${id[0].toUpperCase()}${id.slice(1)}`;
    for (const lang of LANGS) {
      assert.notEqual(STRINGS[lang][key], undefined, `${lang} is missing ${key}`);
    }
  }
});

test('the dividend filter is a floor on what the portfolio yields', () => {
  const funds = [
    fund({ c: 'PAYER', dy: 6.65 }),
    fund({ c: 'MARKET', dy: 1.49 }),
    // Shares that pay nothing is an answer; no filing is not.
    fund({ c: 'ZERO', dy: 0 }),
    fund({ c: 'UNSEEN' }),
  ];
  assert.deepEqual(filterFunds(funds, { minDividend: 2 }).map((f) => f.c), ['PAYER']);
  assert.deepEqual(filterFunds(funds, { minDividend: 1.49 }).map((f) => f.c), ['PAYER', 'MARKET']);
  assert.deepEqual(filterFunds(funds, { minDividend: 0 }).map((f) => f.c), ['PAYER', 'MARKET', 'ZERO']);
  assert.equal(filterFunds(funds, {}).length, 4);
});

test('sorting by dividend puts funds with no filing last', () => {
  const funds = [fund({ c: 'MID', dy: 2 }), fund({ c: 'UNSEEN' }), fund({ c: 'TOP', dy: 6 }),
    fund({ c: 'NONE', dy: 0 })];
  assert.deepEqual(sortFunds(funds, 'dividend', 'desc').map((f) => f.c),
    ['TOP', 'MID', 'NONE', 'UNSEEN']);
});

test('filterFunds combines kind, category and size constraints', () => {
  const funds = [
    fund({ c: 'A', k: 'YAT', sz: 5e9 }),
    fund({ c: 'B', k: 'BYF', sz: 1e6 }),
    fund({ c: 'C', k: 'YAT', sz: 1e6 }),
  ];
  assert.deepEqual(filterFunds(funds, { kinds: ['YAT'] }).map((f) => f.c), ['A', 'C']);
  assert.deepEqual(filterFunds(funds, { minSize: 1e9 }).map((f) => f.c), ['A']);
  assert.deepEqual(
    filterFunds(funds, { kinds: ['YAT'], minSize: 1e9 }).map((f) => f.c), ['A']
  );
});

test('filterFunds exposure threshold selects by what a fund actually holds', () => {
  const funds = [
    fund({ c: 'EQ', g: { equity: 92, cash: 8 } }),
    fund({ c: 'MM', g: { cash: 100 } }),
  ];
  assert.deepEqual(
    filterFunds(funds, { exposure: 'equity', minExposure: 80 }).map((f) => f.c), ['EQ']
  );
  assert.equal(filterFunds(funds, { exposure: 'equity', minExposure: 95 }).length, 0);
});

test('retailOnly drops qualified-investor-only funds', () => {
  const funds = [
    fund({ c: 'RETAIL', risk: 5 }),
    fund({ c: 'PRO', risk: 7 }),
    fund({ c: 'UNRATED', risk: null }),
  ];
  assert.deepEqual(
    filterFunds(funds, { retailOnly: true }).map((f) => f.c),
    ['RETAIL', 'UNRATED']
  );
  assert.equal(filterFunds(funds, {}).length, 3);
});

test('tradeableOnly requires an explicit yes, not merely a non-no', () => {
  // A fund you cannot buy must not top a "worth buying" list, and an unknown
  // platform status is not a yes.
  const funds = [
    fund({ c: 'OPEN', tefas: true }),
    fund({ c: 'CLOSED', tefas: false }),
    fund({ c: 'UNKNOWN', tefas: null }),
  ];
  assert.deepEqual(filterFunds(funds, { tradeableOnly: true }).map((f) => f.c), ['OPEN']);
  assert.equal(filterFunds(funds, {}).length, 3);
});

test('a risk cap excludes unrated funds rather than assuming they are safe', () => {
  const funds = [fund({ c: 'LOW', risk: 2 }), fund({ c: 'NONE', risk: null })];
  assert.deepEqual(filterFunds(funds, { maxRisk: 4 }).map((f) => f.c), ['LOW']);
});

test('a risk cap falls back to the volatility band where TEFAS publishes no risk value', () => {
  const funds = [
    fund({ c: 'BAND', risk: null, volBand: 3 }),
    fund({ c: 'WILD', risk: null, volBand: 6 }),
    fund({ c: 'OFFICIAL', risk: 5, volBand: 2 }),
  ];
  assert.deepEqual(filterFunds(funds, { maxRisk: 4 }).map((f) => f.c), ['BAND']);
  // A derived 7 is not the regulatory 7: only TEFAS can restrict a fund.
  assert.equal(filterFunds([fund({ risk: null, volBand: 7 })], { retailOnly: true }).length, 1);
});

test('cheapest-first sorting puts unknown fees last, not first', () => {
  const funds = [
    fund({ c: 'UNKNOWN', expenseRatio: null }),
    fund({ c: 'PRICEY', expenseRatio: 2.5 }),
    fund({ c: 'CHEAP', expenseRatio: 0.4 }),
  ];
  assert.deepEqual(
    sortFunds(funds, 'fee', 'asc').map((f) => f.c),
    ['CHEAP', 'PRICEY', 'UNKNOWN']
  );
});

test('a fund with no figure sorts last in both directions', () => {
  const funds = [
    { c: 'NONE', r: {}, expenseRatio: null },
    { c: 'LOW', r: { y1: -5 }, expenseRatio: 1 },
    { c: 'HIGH', r: { y1: 40 }, expenseRatio: 3 },
  ];
  const order = (key, dir) => sortFunds(funds, key, dir).map((f) => f.c).join();
  assert.equal(order('ret1y', 'desc'), 'HIGH,LOW,NONE');
  assert.equal(order('ret1y', 'asc'), 'LOW,HIGH,NONE');
  assert.equal(order('fee', 'asc'), 'LOW,HIGH,NONE');
  assert.equal(order('fee', 'desc'), 'HIGH,LOW,NONE');
});

test('sortFunds orders by the requested key and is stable on ties', () => {
  const funds = [
    fund({ c: 'B', sz: 100, r: { m1: 5 } }),
    fund({ c: 'A', sz: 100, r: { m1: 9 } }),
    fund({ c: 'C', sz: 300, r: { m1: 1 } }),
  ];
  assert.deepEqual(sortFunds(funds, 'size', 'desc').map((f) => f.c), ['C', 'A', 'B']);
  assert.deepEqual(sortFunds(funds, 'ret1m', 'desc').map((f) => f.c), ['A', 'B', 'C']);
  assert.deepEqual(sortFunds(funds, 'name', 'asc').length, 3);
  // Sorting must not mutate the caller's array.
  assert.equal(funds[0].c, 'B');
});

// ---------------------------------------------------------------- composition

test('compositionSegments normalises weights to fill the bar', () => {
  const { segments, hasNegative } = compositionSegments(
    { equity: 30, cash: 10 }, GROUPS.map((g) => g.id)
  );
  assert.equal(hasNegative, false);
  assert.equal(segments.length, 2);
  assert.equal(Math.round(segments[0].share + segments[1].share), 100);
  assert.equal(segments[0].id, 'equity'); // group order preserved
});

test('compositionSegments drops negative repo but reports it', () => {
  // TEFAS reports negative repo when a fund is borrowing; a stacked bar cannot
  // draw that, so it must be excluded and disclosed.
  const { segments, hasNegative, total } = compositionSegments(
    { equity: 80, cash: -9.4, other: 29.4 }, GROUPS.map((g) => g.id)
  );
  assert.equal(hasNegative, true);
  assert.deepEqual(segments.map((s) => s.id), ['equity', 'other']);
  assert.equal(Math.round(total), 100);
  assert.equal(Math.round(segments.reduce((s, x) => s + x.share, 0)), 100);
});

test('compositionSegments tolerates an empty allocation', () => {
  const { segments, hasNegative } = compositionSegments({}, GROUPS.map((g) => g.id));
  assert.deepEqual(segments, []);
  assert.equal(hasNegative, false);
});

test('industryComposition weights by portfolio size, not fund count', () => {
  const funds = [
    fund({ c: 'BIG', sz: 900, g: { cash: 100 } }),
    fund({ c: 'S1', sz: 50, g: { equity: 100 } }),
    fund({ c: 'S2', sz: 50, g: { equity: 100 } }),
  ];
  const { mix, aum } = industryComposition(funds, GROUPS.map((g) => g.id));
  assert.equal(aum, 1000);
  assert.equal(Math.round(mix.cash), 90);
  assert.equal(Math.round(mix.equity), 10);
});

test('assetBreakdown groups raw TEFAS codes under their asset group', () => {
  const rows = assetBreakdown({ hs: 60, tr: 30, vmtl: 10 }, META, 'tr');
  const equity = rows.find((r) => r.id === 'equity');
  const cash = rows.find((r) => r.id === 'cash');
  assert.equal(equity.total, 60);
  assert.equal(cash.total, 40); // reverse repo + TRY deposit both fold into cash
  assert.equal(rows[0].id, 'equity'); // sorted by weight
  assert.equal(cash.rows.length, 2);
});

// ---------------------------------------------------------------- metrics

test('returnOver measures against the closest earlier point', () => {
  const series = [
    ['2026-01-01', 100],
    ['2026-06-30', 110],
    ['2026-12-31', 132],
  ];
  assert.equal(returnOver(series, 365), 32);
  assert.equal(returnOver(series, 182), 20);
});

test('returnOver refuses to answer when history is too short', () => {
  // Four months of data cannot produce an honest 1-year return.
  const series = [['2026-05-01', 100], ['2026-08-14', 110]];
  assert.equal(returnOver(series, 365), null);
  assert.equal(returnOver([], 30), null);
  assert.equal(returnOver([['2026-08-14', 100]], 30), null);
});

test('returnOver needs history that covers the horizon, less one closure', () => {
  // 200 days is not a year: the closest point is just the launch price.
  assert.equal(returnOver(walk(201), 365), null);
  assert.equal(typeof returnOver(walk(361), 365), 'number');
  // A week's return measured across a 9-day bayram closure still answers.
  const closure = [['2026-03-27', 100], ['2026-04-05', 103]];
  assert.equal(returnOver(closure, 7), 3);
});

test('returnOver refuses a base far older than the horizon', () => {
  // FKH printed nothing for four months, and the closest price to 91 days back
  // was 137 days old: +414% was shown as a 3-month return.
  const hole = [['2026-08-07', 10], ['2026-12-20', 51], ['2026-12-22', 51.4]];
  assert.equal(returnOver(hole, 91), null);
  // A closure's worth over is still the horizon's own return.
  assert.equal(returnOver([['2026-08-01', 100], ['2026-11-08', 110]], 91), 10);
});

test('volatility annualises daily moves and needs enough data', () => {
  assert.equal(volatility(walk(10)), null, 'too few points');
  const flat = walk(120, 1, 0.0002, 0);
  assert.equal(volatility(flat), 0, 'a flat series has no volatility');
  const choppy = volatility(walk(250, 7, 0.0002, 0.02));
  assert.ok(choppy > 5, `expected meaningful volatility, got ${choppy}`);
});

test('maxDrawdown finds the worst peak-to-trough decline', () => {
  const series = [
    ['2026-01-01', 100],
    ['2026-02-01', 120],
    ['2026-03-01', 60],
    ['2026-04-01', 130],
  ];
  assert.equal(maxDrawdown(series), -50);
  assert.equal(maxDrawdown([['a', 100], ['b', 110]]), 0);
});

test('indexSeries rebases to 100', () => {
  const out = indexSeries([['a', 50], ['b', 75]]);
  assert.deepEqual(out, [['a', 100], ['b', 150]]);
});

test('alignAndIndex puts different scales on one axis', () => {
  // A fund NAV near 3 and an index near 14,000 must become comparable without
  // resorting to a second y-axis.
  const { series, dates } = alignAndIndex({
    fund: [['2026-01-01', 3], ['2026-01-02', 3.3]],
    bist: [['2026-01-01', 14000], ['2026-01-02', 14700]],
  });
  assert.deepEqual(dates, ['2026-01-01', '2026-01-02']);
  assert.equal(series.fund[0][1], 100);
  assert.equal(series.bist[0][1], 100);
  assert.equal(Math.round(series.fund[1][1]), 110);
  assert.equal(Math.round(series.bist[1][1]), 105);
});

test('alignAndIndex carries the last close across a missing day', () => {
  const { series } = alignAndIndex({
    a: [['2026-01-01', 10], ['2026-01-02', 11], ['2026-01-03', 12]],
    b: [['2026-01-01', 100], ['2026-01-03', 120]], // no print on the 2nd
  });
  assert.equal(series.b.length, 3);
  assert.equal(series.b[1][1], 100, 'holiday carries the previous close');
});

test('alignAndIndex rebases every series on one shared date', () => {
  // The benchmark starts a year after the fund. If it were indexed to 100 at its
  // own first point, the two lines would not be comparable at all.
  const { dates, series } = alignAndIndex({
    fund: [['2025-01-01', 10], ['2026-01-01', 20], ['2026-06-01', 30]],
    bench: [['2026-01-01', 500], ['2026-06-01', 600]],
  }, '2025-01-01');

  assert.equal(dates[0], '2026-01-01', 'window starts where both series exist');
  assert.equal(series.fund[0][1], 100);
  assert.equal(series.bench[0][1], 100);
  // Fund doubled over the shared window; benchmark rose 20%.
  assert.equal(Math.round(series.fund.at(-1)[1]), 150);
  assert.equal(Math.round(series.bench.at(-1)[1]), 120);
});

test('alignAndIndex carries a pre-window value in when a series skips the start date', () => {
  const { dates, series } = alignAndIndex({
    fund: [['2026-03-01', 10], ['2026-03-02', 12]],
    bench: [['2026-02-28', 100], ['2026-03-02', 110]], // nothing on 03-01
  });
  assert.equal(dates[0], '2026-03-01');
  assert.equal(series.bench.length, 2, 'benchmark still covers the whole window');
  assert.equal(series.bench[0][1], 100, 'rebased on the carried 02-28 close');
});

// ---------------------------------------------------------------- taxonomy

test('asset groups stay within the validated 8-colour categorical cap', () => {
  assert.equal(GROUPS.length, 8);
  for (const g of GROUPS) {
    assert.match(g.light, /^#[0-9a-f]{6}$/i, `${g.id} needs a light colour`);
    assert.match(g.dark, /^#[0-9a-f]{6}$/i, `${g.id} needs a dark colour`);
    assert.ok(g.tr && g.en, `${g.id} needs both labels`);
  }
  assert.equal(new Set(GROUPS.map((g) => g.light)).size, 8, 'colours must be distinct');
});

test('every asset code maps to a real group and has both labels', () => {
  const ids = new Set(GROUPS.map((g) => g.id));
  for (const [code, a] of Object.entries(ASSETS)) {
    assert.ok(ids.has(a.group), `${code} points at unknown group ${a.group}`);
    assert.ok(a.tr && a.en, `${code} is missing a label`);
  }
  assert.equal(new Set(ASSET_CODES).size, ASSET_CODES.length, 'no duplicate codes');
});

test('fund kinds are limited to the retail-buyable set', () => {
  assert.deepEqual(KINDS.map((k) => k.id), ['YAT', 'BYF']);
});

// ---------------------------------------------------------------- fetch grid

test('chunk boundaries do not move when the range end moves', () => {
  // This is what makes the daily cron cheap: when the trading date rolls over,
  // yesterday's chunks must keep their cache keys so only the newest is fetched.
  const start = new Date('2025-08-14T00:00:00Z');
  const a = splitRange(start, new Date('2026-08-14T00:00:00Z'), 28);
  const b = splitRange(start, new Date('2026-08-17T00:00:00Z'), 28);

  const keys = (chunks) => chunks.map(([s, e]) => `${ymd(s)}-${ymd(e)}`);
  const ka = keys(a);
  const kb = keys(b);
  // Every chunk from the earlier call survives verbatim in the later one.
  for (const k of ka) assert.ok(kb.includes(k), `chunk ${k} shifted between runs`);
  assert.ok(kb.length >= ka.length);
});

test('splitRange covers the whole requested range', () => {
  const start = new Date('2025-08-14T00:00:00Z');
  const end = new Date('2026-08-17T00:00:00Z');
  const chunks = splitRange(start, end, 28);
  assert.ok(chunks[0][0] <= start, 'first chunk must not begin after the range');
  assert.ok(chunks.at(-1)[1] >= end, 'last chunk must not end before the range');
  // Contiguous, no gaps.
  for (let i = 1; i < chunks.length; i++) {
    const gap = (chunks[i][0] - chunks[i - 1][1]) / 86400000;
    assert.equal(Math.round(gap), 1, `gap of ${gap} days before chunk ${i}`);
  }
});

test('weekly anchors are stable and always include the latest date', () => {
  const start = new Date('2025-08-17T00:00:00Z');
  const a = weeklyAnchors(start, new Date('2026-08-14T00:00:00Z')).map(ymd);
  const b = weeklyAnchors(start, new Date('2026-08-17T00:00:00Z')).map(ymd);

  assert.equal(a[0], '20260814', 'the latest date is sampled even mid-week');
  assert.equal(b[0], '20260817');
  // The stable grid anchors are shared; only the leading partial week differs.
  const shared = a.filter((d) => b.includes(d));
  assert.ok(shared.length >= a.length - 2, `only ${shared.length}/${a.length} anchors reused`);
  assert.ok(a.length > 50, `expected ~53 weekly anchors, got ${a.length}`);
});

// ---------------------------------------------------------------- horizons

test('every horizon is wired end to end: label, sort key and sort accessor', () => {
  for (const hz of HORIZONS) {
    const sortString = `sort${hz.sortKey[0].toUpperCase()}${hz.sortKey.slice(1)}`;
    assert.ok(SORTS[hz.sortKey], `${hz.key}: no SORTS accessor named ${hz.sortKey}`);
    for (const lang of LANGS) {
      assert.ok(STRINGS[lang][hz.labelKey], `${lang}: missing string ${hz.labelKey}`);
      assert.ok(STRINGS[lang][sortString], `${lang}: missing string ${sortString}`);
    }
    // The accessor must read the same key the horizon names, or the column and
    // the sort would disagree about what "3 months" means.
    const probe = fund({ r: { [hz.key]: 42 } });
    assert.equal(SORTS[hz.sortKey](probe), 42, `${hz.sortKey} reads the wrong field`);
  }
});

test('horizonOf falls back to the default window, not to whichever is last', () => {
  assert.equal(horizonOf('m3').key, 'm3');
  assert.equal(horizonOf('y5').key, 'y5');
  // Named, not positional. It used to return HORIZONS.at(-1), which was y1 only
  // because y1 happened to be last; adding the long windows made an unrecognised
  // horizon quietly mean "five years", which 622 funds of 2,068 can answer.
  assert.equal(horizonOf('nonsense').key, DEFAULT_HORIZON);
  assert.equal(horizonOf('nonsense').key, 'y1');
  assert.equal(horizonOf(undefined).key, 'y1');
});

test('every horizon the picker offers has a hurdle and a sort', () => {
  // HORIZONS is the one list of return windows, so anything added to it has to
  // arrive complete or the ranking silently reads a different field.
  for (const hz of HORIZONS) {
    assert.ok(SORTS[hz.sortKey], `${hz.key} has no sort`);
    assert.ok(STRINGS.tr[hz.labelKey] && STRINGS.en[hz.labelKey], `${hz.key} has no label`);
    const sortLabel = `sort${hz.sortKey[0].toUpperCase()}${hz.sortKey.slice(1)}`;
    assert.ok(STRINGS.tr[sortLabel] && STRINGS.en[sortLabel], `${hz.key} has no sort label`);
  }
});

test('year-to-date is measured from the previous year close, not the first print', () => {
  const series = [
    ['2025-12-29', 100],
    ['2025-12-31', 110], // last print of the old year — this is the base
    ['2026-01-02', 121],
    ['2026-06-30', 132],
  ];
  assert.equal(returnYtd(series), 20); // 132 / 110
  assert.equal(returnForHorizon(series, 'ytd'), 20);
});

test('year-to-date for a fund launched inside the year uses its own first print', () => {
  const series = [
    ['2026-02-02', 50],
    ['2026-06-30', 75],
  ];
  assert.equal(returnYtd(series), 50);
  // A single print cannot produce a return.
  assert.equal(returnYtd([['2026-02-02', 50]]), null);
});

// ---------------------------------------------------------------- formatting

test('percentage-point gaps are labelled as points, never as per cent', () => {
  assert.equal(fmtPoints(4.5, 'tr'), '4,5 puan');
  assert.equal(fmtPoints(4.5, 'en'), '4.5 pts');
  assert.equal(fmtPoints(-4.5, 'tr'), '-4,5 puan');
  assert.equal(fmtPoints(-4.5, 'tr', { signed: true }), '▼ 4,5 puan');
  assert.equal(fmtPoints(4.5, 'en', { signed: true }), '▲ 4.5 pts');
  assert.equal(fmtPoints(null, 'tr'), '—');
  // A gap must never render with a percent sign — that is the bug this guards.
  for (const lang of LANGS) assert.ok(!fmtPoints(4.5, lang).includes('%'));
});

test('fmtPoints takes its sign from the rounded figure, so zero never shows a direction', () => {
  assert.equal(fmtPoints(-0.04, 'tr'), '0,0 puan');
  assert.equal(fmtPoints(-0, 'en'), '0.0 pts');
  assert.equal(fmtPoints(0.04, 'tr', { signed: true }), '· 0,0 puan');
  assert.equal(fmtPoints(-0.04, 'en', { signed: true, unit: false }), '· 0.0');
  assert.equal(fmtPoints(-0.05, 'tr'), '-0,1 puan');
});

// ---------------------------------------------------------------- new filters

test('a fee cap excludes funds whose fee is unknown', () => {
  const funds = [
    fund({ c: 'CHEAP', expenseRatio: 0.9 }),
    fund({ c: 'DEAR', expenseRatio: 2.4 }),
    fund({ c: 'SILENT', expenseRatio: null }),
  ];
  const kept = filterFunds(funds, { maxFee: 1 }).map((f) => f.c);
  assert.deepEqual(kept, ['CHEAP'], 'an unknown fee is not a cheap fee');
});

test('new-fund and stance filters read explicit values only', () => {
  const funds = [
    fund({ c: 'NEW', new: true, stance: 'aggressive' }),
    fund({ c: 'OLD', stance: 'defensive' }),
    fund({ c: 'MEH', new: false, stance: 'balanced' }),
  ];
  assert.deepEqual(filterFunds(funds, { onlyNew: true }).map((f) => f.c), ['NEW']);
  assert.deepEqual(filterFunds(funds, { stance: 'defensive' }).map((f) => f.c), ['OLD']);
});

test('an empty code list means nothing selected, not no restriction', () => {
  const funds = [fund({ c: 'AAA' }), fund({ c: 'BBB' })];
  assert.equal(filterFunds(funds, { codes: [] }).length, 0, 'empty favourites must show nothing');
  assert.deepEqual(filterFunds(funds, { codes: ['BBB'] }).map((f) => f.c), ['BBB']);
  assert.equal(filterFunds(funds, {}).length, 2, 'omitting codes must not filter');
});

// ---------------------------------------------------------------- live quotes

test('live quote polls bypass the source\'s broken long-lived HTTP cache', () => {
  assert.equal(liveRequestUrl(1723912500000), `${LIVE_SOURCE.url}?_=1723912500000`);
});

test('parseLiveQuotes maps the feed onto our benchmark keys', () => {
  const out = parseLiveQuotes({
    Update_Date: '2026-08-17 21:55:01',
    USD: { Buying: 47.892, Selling: 47.9044, Change: 0.04 },
    EUR: { Buying: 55.4699, Selling: 55.4831, Change: 0.06 },
    GRA: { Buying: 6786.15, Selling: 6787.07, Change: 0.74 },
    XU100: { Selling: 14132.06, Change: -0.28 },
    GBP: { Buying: 1, Selling: 1, Change: 0 },
  });
  assert.equal(out.updated, '2026-08-17 21:55:01');
  assert.deepEqual(Object.keys(out.quotes).sort(), ['bist100', 'eurtry', 'goldgram', 'usdtry']);
  assert.equal(out.quotes.bist100.price, 14132.06);
  assert.equal(out.quotes.bist100.change, -0.28);
  assert.equal(out.quotes.usdtry.price, 47.9044, 'the ask is the quote');
});

test('parseLiveQuotes refuses junk rather than publishing it as a price', () => {
  assert.equal(parseLiveQuotes(null), null);
  assert.equal(parseLiveQuotes('nope'), null);
  assert.equal(parseLiveQuotes({}), null, 'no recognised fields means no quotes');
  // A zero or negative quote is a broken feed, not a price.
  assert.equal(parseLiveQuotes({ USD: { Selling: 0 } }), null);
  assert.equal(parseLiveQuotes({ USD: { Selling: -3 } }), null);
  assert.equal(parseLiveQuotes({ USD: { Selling: 'abc' } }), null);
  // Number(null) is 0, which made an absent change "0%" and an absent ask a price
  // of zero that never fell back to the bid.
  assert.deepEqual(parseLiveQuotes({ USD: { Selling: null, Buying: 47.8, Change: null } }).quotes.usdtry,
    { price: 47.8, change: null });
});

test('parseLiveQuotes keeps whatever parses when the feed is partial', () => {
  // A missing instrument must not discard the ones that did arrive; the tape
  // falls back to the committed close for that one alone.
  const out = parseLiveQuotes({ USD: { Selling: 47.9 }, XU100: { Selling: null } });
  assert.deepEqual(Object.keys(out.quotes), ['usdtry']);
  assert.equal(out.quotes.usdtry.change, null, 'a missing change is null, not zero');
  assert.equal(out.updated, null, 'a missing stamp is null, not invented');
});

test('liveClock reads the wall time without inventing a timezone', () => {
  assert.equal(liveClock('2026-08-17 21:55:01'), '21:55');
  assert.equal(liveClock('2026-08-17 09:05'), '09:05');
  assert.equal(liveClock('garbage'), null);
  assert.equal(liveClock(null), null);
});

test('freshLive holds a quote through a dropped poll, then lets it go', () => {
  const at = 1723912500000;
  const live = { updated: '2026-08-17 21:55:01', quotes: { usdtry: { price: 47.9, change: 0.04 } }, at };
  // One failed refresh is a blip: the last good quote stays on screen and in the
  // estimates rather than flipping both back to yesterday's close.
  assert.equal(freshLive(live, at + LIVE_REFRESH_MS + 6_000), live);
  assert.ok(LIVE_STALE_MS > 2 * LIVE_REFRESH_MS, 'two missed polls must not expire it');
  // Past the window it must stop claiming to be live.
  assert.equal(freshLive(live, at + LIVE_STALE_MS), null);
  assert.equal(freshLive(null, at), null);
  assert.equal(freshLive({ ...live, at: undefined }, at), null, 'no arrival time, no proof it is fresh');
});

// ---------------------------------------------------------------- holdings

test('a filing is folded into one row per position', () => {
  // Managers split a holding over several lines — a long and a short leg, lots
  // bought on different dates, a slice lent out. TLY files ALKLC twice, ANELE
  // twice, MANAS twice. A table that repeats them is answering a bookkeeping
  // question rather than "what does this fund own".
  const rows = aggregateHoldings([
    { code: 'ALKLC', isin: 'TREALTK00013', weight: 1.87, group: 'HİSSE SENETLERİ', name: 'ALTINKILIÇ' },
    { code: 'ALKLC', isin: 'TREALTK00013', weight: -0.02, group: 'HİSSE SENETLERİ', name: null },
    { code: 'ASELS', isin: 'TRAASELS91H2', weight: 5, group: 'HİSSE SENETLERİ', name: 'ASELSAN' },
  ]);
  assert.equal(rows.length, 2);
  // Heaviest first, and the split legs summed into the fund's real exposure.
  assert.equal(rows[0].code, 'ASELS');
  assert.equal(rows[1].code, 'ALKLC');
  assert.equal(Math.round(rows[1].weight * 100) / 100, 1.85);
  assert.equal(rows[1].rows, 2);
  // Filers fill the name in on one line and leave the others blank, so the
  // longest one wins rather than the last one.
  assert.equal(rows[1].name, 'ALTINKILIÇ');

  // The ISIN identifies a position, not the code: the same holding is written
  // "TUPRS" one month and "TUPRS TRATUPRS91E8" the next.
  const byIsin = aggregateHoldings([
    { code: 'TUPRS', isin: 'TRATUPRS91E8', weight: 2, group: 'HİSSE SENETLERİ' },
    { code: 'TUPRS TRATUPRS91E8', isin: 'TRATUPRS91E8', weight: 3, group: 'HİSSE SENETLERİ' },
  ]);
  assert.equal(byIsin.length, 1);
  assert.equal(byIsin[0].weight, 5);

  assert.deepEqual(aggregateHoldings([]), []);
  assert.deepEqual(aggregateHoldings(null), []);
});

test('prevWeight is taken once per position, never summed over its split rows', () => {
  // It is already the position's total in the data file. Adding it up per row
  // would multiply last month's weight by however many lines the filing used,
  // and the change column would then be nonsense on exactly the positions a
  // manager trades most.
  const [row] = aggregateHoldings([
    { code: 'ALKLC', isin: 'X', weight: 1, prevWeight: 0.53, group: 'HİSSE SENETLERİ' },
    { code: 'ALKLC', isin: 'X', weight: 0.85, prevWeight: 0.53, group: 'HİSSE SENETLERİ' },
  ]);
  assert.equal(row.weight, 1.85);
  assert.equal(row.prevWeight, 0.53);
});

test('one identifier in two buckets is two positions', () => {
  // BON holds TRT061228T16 outright and lends cash against the same bond.
  // Merged, 65% cash read as debt.
  const rows = aggregateHoldings([
    { code: 'TRT061228T16', isin: 'TRT061228T16', weight: 4.67, prevWeight: 5.18, group: 'BORÇLANMA SENETLERİ' },
    { code: 'TRT061228T16', isin: 'TRT061228T16', weight: 64.95, prevWeight: 5.18, group: 'T.REPO' },
  ]);
  assert.deepEqual(rows.map((r) => [r.group, r.weight]), [['cash', 64.95], ['debt', 4.67]]);
  // Last month's figure is the identifier's total, so it is neither row's.
  assert.ok(rows.every((r) => r.prevWeight === null && r.prevUnknown));
});

test('deposits at different banks are different positions', () => {
  // RS1 files three banks under one generic code, which read as one at 35.99%.
  const at = (name, weight) =>
    ({ code: 'Vadeli Mevduat TL -', isin: null, weight, prevWeight: null, group: 'VADELİ MEVDUAT', name });
  const rows = aggregateHoldings([
    at('Halkbank', 20), at('Fibabanka', 6), at('İş Bankası', 9), at('Halkbank1,250,000.50', 1),
  ]);
  assert.deepEqual(rows.map((r) => [r.name, r.weight]),
    [['Halkbank1,250,000.50', 21], ['İş Bankası', 9], ['Fibabanka', 6]]);
  assert.ok(rows.every((r) => !r.prevUnknown), 'nothing was filed last month, so nothing is unknown');
});

test('the sixty group labels filers use collapse into nine buckets', () => {
  // Every one of these appears in the committed filings. "BORÇLANMA SENETLERİ",
  // "FİNANSMAN BONOLARI", "DEVLET TAHVİLİ VE" and "DÖVİZE ENDEKSLİ TAHVİLLER"
  // are all debt; a table with sixty headings is not a grouped table.
  const cases = [
    [{ group: 'HİSSE SENETLERİ', subgroup: 'Hisse Türk' }, 'equityTr'],
    [{ group: 'HİSSE SENETLERİ', subgroup: 'Ödünç Verilen' }, 'equityTr'],
    [{ group: 'AÇIĞA SATIŞ', subgroup: 'Hisse Türk' }, 'equityTr'],
    [{ group: 'HİSSE SENETLERİ', subgroup: 'Hisse Yabancı' }, 'equityFx'],
    [{ group: 'YABANCI HİSSE' }, 'equityFx'],
    [{ group: 'DİĞER', subgroup: 'Y.Fonu Türk' }, 'funds'],
    [{ group: 'DİĞER', subgroup: 'Borsa Y.Fonu Yabancı' }, 'funds'],
    [{ group: 'KATILMA BELGELERİ' }, 'funds'],
    [{ group: 'BORÇLANMA SENETLERİ', subgroup: 'Devlet Tahvili' }, 'debt'],
    [{ group: 'FİNANSMAN BONOLARI' }, 'debt'],
    [{ group: 'DÖVİZE ENDEKSLİ TAHVİLLER' }, 'debt'],
    [{ group: 'VARLIĞA DAYALI MENKUL KIYMETLER' }, 'debt'],
    [{ group: 'KİRA SERTİFİKALARI', subgroup: 'Kamu Kesimi Kira Sertifikaları' }, 'lease'],
    [{ group: 'DİĞER', subgroup: 'D.Maden' }, 'metals'],
    [{ group: 'T.REPO' }, 'cash'],
    [{ group: 'KATILMA HESAPLARI' }, 'cash'],
    [{ group: 'KATILIM HESABI', subgroup: 'KATILIM HESABI' }, 'cash'],
    [{ group: 'TPP' }, 'cash'],
    [{ group: 'DİĞER', subgroup: 'Döviz' }, 'cash'],
    // Single-stock futures: the filings label the legs "Kısa" and "Uzun".
    [{ group: 'Kısa' }, 'derivatives'],
    [{ group: 'Uzun' }, 'derivatives'],
    [{ group: 'VİOP Nakit Teminatı' }, 'derivatives'],
    [{ group: 'TÜREV', subgroup: 'Forward' }, 'derivatives'],
    [{ group: 'Call Alım' }, 'derivatives'],
    // A repo commitment, not the bond behind it: TEFAS counts RRP as 100% cash.
    [{ group: 'Taahhüt Sözleşmesi Satış' }, 'cash'],
    [{ group: 'TPP BORÇLANMA', subgroup: 'TPP BORÇLANMA' }, 'cash'],
    // The label arrives in the subgroup when the filer leaves the group blank.
    [{ group: null, subgroup: 'TPP' }, 'cash'],
    [{ group: null, subgroup: 'Kısa' }, 'derivatives'],
    [{ group: null, subgroup: 'VIOP Nakit Teminatı' }, 'derivatives'],
    [{ group: 'ÖZEL SEKTÖR' }, 'debt'],
    [{ group: null, subgroup: 'Özel Sektör' }, 'debt'],
    [{ group: null, subgroup: 'Özel Sektör Kira Sertifikaları' }, 'lease'],
    [{ group: 'DÖVİZE ENDEKSLİ' }, 'debt'],
    [{ group: 'VDMK' }, 'debt'],
    [{ group: 'YABANCI SABİT GETİRİLİ MENKUL KIYMETLER' }, 'debt'],
  ];
  for (const [holding, want] of cases) {
    assert.equal(holdingGroupOf(holding), want, JSON.stringify(holding));
  }

  // "VADELİ" reads as "forward" but every row filed under it is a time deposit
  // ("Vadeli Mevduat YP gün 3"), so it is cash and not a derivative.
  assert.equal(holdingGroupOf({ group: 'VADELİ' }), 'cash');
  assert.equal(holdingGroupOf({ group: 'VADELİ MEVDUAT' }), 'cash');

  // Turkish case folding: `/hisse/i` does not match "HİSSE", because the dotted
  // İ does not fold onto an i.
  assert.equal(holdingGroupOf({ group: 'hisse senetleri' }), 'equityTr');
  assert.equal(holdingGroupOf({ group: 'HISSE SENETLERI' }), 'equityTr');

  // An unrecognised label lands in `other` rather than a bucket that merely
  // looks plausible — the group heading is visible, so a guess reads as fact.
  assert.equal(holdingGroupOf({ group: 'BİR ŞEY' }), 'other');
  assert.equal(holdingGroupOf({}), 'other');
  assert.equal(holdingGroupOf(null), 'other');
});

test('our cash and debt agree with what TEFAS says the fund holds', async () => {
  // TEFAS publishes its own split daily and a filing is monthly, so a fund that
  // traded in between may differ. What may not happen again is a whole label
  // sitting in the wrong bucket: 46 funds read as debt while TEFAS had them in
  // cash, or the reverse, before "Taahhüt Sözleşmesi" and repo collateral moved.
  const dir = new URL('../data/', import.meta.url);
  let funds;
  try {
    funds = JSON.parse(await fs.readFile(new URL('funds.json', dir), 'utf8'));
  } catch {
    return; // data is built by a script; skip when it has not been.
  }
  let compared = 0;
  const swapped = [];
  for (const fund of funds) {
    if (!fund.g) continue;
    let filing;
    try {
      filing = JSON.parse(await fs.readFile(new URL(`holdings/${fund.c}.json`, dir), 'utf8'));
    } catch {
      continue;
    }
    if (!usableFiling(filing.holdings)) continue;
    compared++;
    const ours = Object.fromEntries(
      groupHoldings(aggregateHoldings(filing.holdings)).map((g) => [g.id, g.weight]));
    const cash = (ours.cash ?? 0) - (fund.g.cash ?? 0);
    const debt = (ours.debt ?? 0) - (fund.g.govDebt ?? 0) - (fund.g.corpDebt ?? 0);
    if (Math.abs(cash) > 20 && Math.abs(debt) > 20 && cash * debt < 0) swapped.push(fund.c);
  }
  if (!compared) return;
  assert.ok(swapped.length / compared < 0.02,
    `${swapped.length} of ${compared} funds swap cash and debt: ${swapped.slice(0, 20)}`);
});

test('groups are ordered by weight and every id has a label', () => {
  const groups = groupHoldings(aggregateHoldings([
    { code: 'ASELS', isin: 'A', weight: 10, group: 'HİSSE SENETLERİ' },
    { code: 'TRT1', isin: 'B', weight: 60, group: 'BORÇLANMA SENETLERİ' },
    { code: 'REPO', isin: 'C', weight: 30, group: 'T.REPO' },
  ]));
  // Heaviest group first: "what is this fund really betting on" is the question.
  assert.deepEqual(groups.map((g) => g.id), ['debt', 'cash', 'equityTr']);
  assert.deepEqual(groups.map((g) => g.weight), [60, 30, 10]);
  // Empty buckets are dropped rather than rendered as headings with nothing under.
  assert.equal(groups.length, 3);

  for (const spec of HOLDING_GROUPS) {
    assert.ok(STRINGS.tr[`hg_${spec.id}`], `no Turkish label for ${spec.id}`);
    assert.ok(STRINGS.en[`hg_${spec.id}`], `no English label for ${spec.id}`);
    // The colour has to be one the stylesheet actually defines.
    assert.ok(GROUPS.some((g) => g.id === spec.color), `${spec.id} borrows an unknown colour`);
  }
  assert.deepEqual(groupHoldings([]), []);
});

test('a group heading counts and weighs the whole group, not the visible part', () => {
  // The table folds long groups. A heading that agreed only with the rows on
  // screen would misstate the portfolio, which is the one thing it is there for.
  const positions = aggregateHoldings(
    Array.from({ length: 20 }, (_, i) =>
      ({ code: `X${i}`, isin: `ISIN${i}`, weight: 2, group: 'HİSSE SENETLERİ' })));
  const [group] = groupHoldings(positions);
  assert.equal(group.rows.length, 20);
  assert.equal(group.weight, 40);
});

test('fmtPoints can drop the unit for a column that states it once', () => {
  assert.equal(fmtPoints(18.42, 'tr', { signed: true, digits: 2 }), '▲ 18,42 puan');
  assert.equal(fmtPoints(18.42, 'tr', { signed: true, digits: 2, unit: false }), '▲ 18,42');
  assert.equal(fmtPoints(-1.5, 'en', { digits: 1, unit: false }), '-1.5');
  assert.equal(fmtPoints(null, 'tr', { unit: false }), '—');
});

// ---------------------------------------------------------------- search

test('a circumflexed capital folds like its small letter', () => {
  assert.equal(fold('KÂR PAYI'), 'kar payi');
  assert.equal(fold('ÎÛ'), 'iu');
  assert.equal(queryMatcher('KÂR')('FKH', 'QNB PORTFÖY KAR PAYI ÖDEYEN FON') != null, true);
});

test('no string is defined twice', async () => {
  // A second `portfolio` silently replaced the first, and "Portföy dağılımı"
  // became "Portföy" with nothing to say so: a duplicate key is legal JavaScript.
  const source = await fs.readFile(new URL('../core.js', import.meta.url), 'utf8');
  for (const lang of LANGS) {
    const block = source.split(`\n  ${lang}: {\n`)[1]?.split('\n  },\n')[0];
    assert.ok(block, `no ${lang} block found`);
    const keys = [...block.matchAll(/^ {4}(\w+):/gm)].map((m) => m[1]);
    assert.equal(keys.length >= Object.keys(STRINGS[lang]).length, true, 'the scan missed keys');
    assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], lang);
  }
});

test('a typed number keeps its decimals on either keyboard', () => {
  const cases = [
    ['12.5', 12.5], ['12,5', 12.5], ['1.234,5', 1234.5], ['1,234.5', 1234.5],
    ['1.234', 1234], ['1.234.567', 1234567], ['0.125', 0.125], ['1.2345', 1.2345],
    ['1234.56', 1234.56], ['1,234', 1.234], ['.5', 0.5], ['12,', 12], [' 7 ', 7],
    ['', null], ['0', null], ['-3', null], ['abc', null], ['1e5', null], ['1.2.3', null], [null, null],
  ];
  for (const [text, want] of cases) assert.equal(decimal(text), want, JSON.stringify(text));
});

test('a sale can only come out of what had been bought by then', () => {
  const lots = [
    { at: '2026-09-01', units: 10 },
    { at: '2026-11-01', units: 20 },
    { at: '2026-12-01', units: -25 },
  ];
  assert.equal(sellableOn(lots, '2026-08-31'), 0);
  // Ten were held in October, but the December sale already took five of them.
  assert.equal(sellableOn(lots, '2026-10-01'), 5);
  assert.equal(sellableOn(lots, '2026-12-20'), 5);
  assert.equal(sellableOn([], '2026-12-20'), 0);
  // Bought and sold on one day: a day has no time of day, so the buy is first.
  assert.equal(sellableOn([{ at: '2026-09-01', units: 0.3 }], '2026-09-01'), 0.3);

  assert.equal(soldTooEarly(lots), false);
  assert.equal(soldTooEarly([{ at: '2026-09-02', units: 10 }, { at: '2026-09-01', units: -5 }]), true);
  assert.equal(soldTooEarly([{ at: '2026-09-01', units: -5 }, { at: '2026-09-01', units: 5 }]), false);
  // 0.1 + 0.2 - 0.3 is not a short position.
  assert.equal(soldTooEarly([
    { at: '2026-09-01', units: 0.1 }, { at: '2026-09-02', units: 0.2 }, { at: '2026-09-03', units: -0.3 },
  ]), false);
});

test('a typed query is folded, never upper-cased', () => {
  // The bug this exists to stop: 'ism'.toLocaleUpperCase('tr') is "İSM" — with
  // the dot — which is not a substring of "ISMEN", so the share list found
  // nothing until the reader happened to type the code in capitals.
  const match = queryMatcher('ism');
  assert.equal(match('ISMEN', 'Is Yatirim Menkul Degerler A.S.'), MATCH.codeStart);
  assert.equal(queryMatcher('ISM')('ISMEN', 'Is Yatirim'), MATCH.codeStart,
    'and capitals have to keep working too');
});

test('search folds both sides of Turkish spelling', () => {
  const m = (q) => queryMatcher(q)('SISE', 'TÜRKİYE ŞİŞE VE CAM FABRİKALARI A.Ş.');
  // Folding cuts both ways at once: the company writes its code without the
  // diacritics and its name with them, and either spelling finds it.
  assert.equal(m('şişe'), MATCH.code, 'typed with the diacritics, still the code');
  assert.equal(m('sise'), MATCH.code, 'and without them');
  assert.equal(m('ŞİŞE'), MATCH.code, 'and in capitals');
  assert.equal(m('cam'), MATCH.nameIn, 'a word only the name has');
  assert.equal(m('türkiye'), MATCH.nameStart);
  assert.equal(m('turkiye'), MATCH.nameStart);
  // ı and i fold together, which is what lets "isik" find IŞIKLAR.
  assert.equal(queryMatcher('isik')('IEYHO', 'Işıklar Enerji ve Yapı Holding'), MATCH.nameStart);
});

test('search ranks a code above a name', () => {
  const q = queryMatcher('garanti');
  assert.equal(q('GARAN', 'Turkiye Garanti Bankasi Anonim Sirketi'), MATCH.nameIn,
    'the bank only contains the word');
  assert.equal(q('GTL', 'GARANTİ PORTFÖY BİRİNCİ PARA PİYASASI (TL) FONU'), MATCH.nameStart,
    'a fund named after it starts with the word, and outranks it');
  assert.equal(queryMatcher('gtl')('GTL', 'GARANTİ PORTFÖY'), MATCH.code,
    'and its own code beats both');
  assert.ok(MATCH.code < MATCH.codeStart);
  assert.ok(MATCH.codeStart < MATCH.nameStart);
  assert.ok(MATCH.nameStart < MATCH.nameIn);
});

test('a query too short to be worth matching returns no matcher', () => {
  assert.equal(queryMatcher(''), null);
  assert.equal(queryMatcher('   '), null, 'fold trims, so spaces are nothing typed');
  // The masthead asks for two, because one letter offers a tenth of the exchange.
  assert.equal(queryMatcher('a', { min: 2 }), null);
  assert.ok(queryMatcher('as', { min: 2 }));
  // The list boxes take one: they narrow a table that is already on screen.
  assert.ok(queryMatcher('a'));
});

test('a query that matches nothing says so', () => {
  const match = queryMatcher('zzzz');
  assert.equal(match('ASELS', 'Aselsan Elektronik'), null);
});

// ---------------------------------------------------------------- treemap

const RECT = { x: 0, y: 0, w: 800, h: 400 };
const area = (r) => r.w * r.h;
const overlaps = (a, b) =>
  a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 &&
  a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;

test('a treemap fills its box exactly once', () => {
  const items = [40, 25, 15, 10, 6, 4].map((weight, i) => ({ code: `C${i}`, weight }));
  const laid = squarify(items, RECT);

  assert.equal(laid.length, items.length);
  assert.ok(Math.abs(laid.reduce((s, r) => s + area(r), 0) - area(RECT)) < 1e-6,
    'every pixel of the box is used and none of it twice');

  for (const r of laid) {
    assert.ok(r.x >= -1e-6 && r.y >= -1e-6, 'nothing starts outside the box');
    assert.ok(r.x + r.w <= RECT.w + 1e-6 && r.y + r.h <= RECT.h + 1e-6, 'and nothing runs past it');
    assert.ok(r.w > 0 && r.h > 0);
  }
  for (let i = 0; i < laid.length; i++) {
    for (let j = i + 1; j < laid.length; j++) {
      assert.ok(!overlaps(laid[i], laid[j]), `${laid[i].item.code} overlaps ${laid[j].item.code}`);
    }
  }
});

test('areas are proportional to weights', () => {
  const items = [{ weight: 3 }, { weight: 1 }];
  const [big, small] = squarify(items, RECT);
  assert.ok(Math.abs(area(big) / area(small) - 3) < 1e-6);
  assert.equal(big.item.weight, 3, 'heaviest first, so a caller can label the big one');
});

test('a treemap squares up rather than slicing', () => {
  // The reason this algorithm exists. Slice-and-dice puts twenty equal tiles
  // side by side across an 800x400 box: 40 wide, 400 tall, 10:1 each. Real
  // weights are market caps, which are wildly unequal, and that is the case the
  // market map actually draws.
  const caps = [1800, 760, 690, 550, 540, 490, 480, 440, 410, 360,
    340, 330, 310, 300, 280, 270, 250, 230, 190, 180];
  const laid = squarify(caps.map((weight) => ({ weight })), RECT);
  const worst = Math.max(...laid.map((r) => Math.max(r.w / r.h, r.h / r.w)));
  assert.ok(worst < 2.2, `worst tile is ${worst.toFixed(2)}:1`);

  // Even the pathological case — twenty identical weights, which cannot tile a
  // 2:1 box evenly — stays inside a strip left over at the end, not spread over
  // every tile the way slicing would.
  const even = squarify(Array.from({ length: 20 }, () => ({ weight: 1 })), RECT);
  const evenWorst = Math.max(...even.map((r) => Math.max(r.w / r.h, r.h / r.w)));
  assert.ok(evenWorst < 3, `worst even tile is ${evenWorst.toFixed(2)}:1`);
  const typical = even.map((r) => Math.max(r.w / r.h, r.h / r.w)).sort((a, b) => a - b)[10];
  assert.ok(typical < 1.3, `median tile is ${typical.toFixed(2)}:1`);
});

test('a treemap of one item is the box', () => {
  const [only] = squarify([{ weight: 5 }], RECT);
  assert.deepEqual(
    { x: only.x, y: only.y, w: only.w, h: only.h },
    { x: 0, y: 0, w: 800, h: 400 });
});

test('weightless items are left out, not drawn as slivers', () => {
  const laid = squarify(
    [{ code: 'A', weight: 10 }, { code: 'B', weight: 0 }, { code: 'C', weight: null },
      { code: 'D', weight: -5 }, { code: 'E', weight: 10 }], RECT);
  assert.deepEqual(laid.map((r) => r.item.code), ['A', 'E']);
});

test('a treemap with nothing to lay out is empty, not broken', () => {
  assert.deepEqual(squarify([], RECT), []);
  assert.deepEqual(squarify(null, RECT), []);
  assert.deepEqual(squarify([{ weight: 1 }], { x: 0, y: 0, w: 0, h: 100 }), [],
    'a box with no width holds nothing');
});

// ---------------------------------------------------------------- the ring

test('a slice starts at twelve and runs clockwise', () => {
  const g = ringGeometry(false);
  // Zero turns is straight up, a quarter is to the right. Drawn the other way
  // round, the biggest holding would start at three o'clock and read as second.
  const [tx, ty] = ringPoint(g, g.outer, 0);
  assert.equal(Math.round(tx), g.cx);
  assert.equal(Math.round(ty), g.cy - g.outer);
  const [rx, ry] = ringPoint(g, g.outer, 0.25);
  assert.equal(Math.round(rx), g.cx + g.outer);
  assert.equal(Math.round(ry), g.cy);
});

test('a slice bigger than half the ring takes the long way round', () => {
  const g = ringGeometry(false);
  // The large-arc flag. Without it an arc of 200 degrees is drawn as the 160
  // degrees on the other side, and a fund that is most of the portfolio comes
  // out as the minority of the ring.
  const outer = new RegExp(`A${g.outer} ${g.outer} 0 1 1`);
  const inner = new RegExp(`A${g.outer} ${g.outer} 0 0 1`);
  assert.match(ringPath(g, 0, 0.6), outer, 'over half is the long arc');
  assert.match(ringPath(g, 0, 0.4), inner, 'under half is the short one');
  // Out along one radius, round the outside, in along the other, back round the
  // inside — so the slice is a band and not a wedge to the centre.
  const d = ringPath(g, 0.1, 0.2);
  assert.equal((d.match(/A/g) ?? []).length, 2, 'two arcs, outer and inner');
  assert.ok(d.endsWith('Z'), 'and closed');
});

test('the ring geometry fits inside its own frame', () => {
  for (const tight of [false, true]) {
    const g = ringGeometry(tight);
    assert.ok(g.inner < g.outer, 'the hole has to be smaller than the ring');
    assert.ok(g.cx - g.outer >= 0 && g.cx + g.outer <= g.w, 'ring is inside the box');
    assert.ok(g.cy - g.outer >= 0 && g.cy + g.outer <= g.h);
    if (!tight) assert.ok(g.cx + g.label < g.w, 'labels need room to the side');
  }
});

test('labels are pushed apart rather than printed on top of each other', () => {
  // Four slices in a row, all tiny, all wanting the same 6mm of ring: the case
  // that draws four names on top of one another if nothing separates them.
  const items = [{ y: 100 }, { y: 104 }, { y: 108 }, { y: 112 }];
  const out = spreadLabels(items, 30, 24, 326);
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i].y - out[i - 1].y >= 30 - 1e-9, `gap ${i} is ${out[i].y - out[i - 1].y}`);
  }
});

test('a column too low to fit is lifted, not run off the bottom', () => {
  const items = [{ y: 300 }, { y: 305 }, { y: 310 }];
  const out = spreadLabels(items, 30, 24, 326);
  assert.ok(out.at(-1).y <= 326, 'the last one is inside the frame');
  assert.ok(out[0].y >= 24, 'and the first has not been pushed off the top');
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i].y - out[i - 1].y >= 30 - 1e-9, 'the gaps survived the lift');
  }
});

test('a full turn is a full circle', () => {
  assert.equal(TURN, Math.PI * 2);
});

test('the speculative filter runs in both directions', () => {
  const funds = [
    { c: 'HEAVY', spec: { w: 60, equity: 90, ofEquity: 66.7, codes: [['X', 60]] } },
    { c: 'STEP', spec: { w: 25, equity: 90, ofEquity: 27.8, codes: [['X', 25]] } },
    { c: 'SOME', spec: { w: 8, equity: 80, ofEquity: 10, codes: [['X', 8]] } },
    // A clean fund is written in the short shape: no `codes`, no `ofEquity`.
    { c: 'CLEAN', spec: { w: 0, equity: 85 } },
    { c: 'BONDS', spec: { w: 0, equity: 2 } },
    { c: 'UNREAD' },
  ].map((f) => ({ n: '', f: '', ...f }));

  const codes = (q) => filterFunds(funds, q).map((x) => x.c);
  assert.deepEqual(codes({}), ['HEAVY', 'STEP', 'SOME', 'CLEAN', 'BONDS', 'UNREAD'],
    'no filter, no filtering');
  assert.deepEqual(codes({ speculative: 5 }), ['HEAVY', 'STEP', 'SOME']);
  // The steps read "at least", which is what the labels say and what puts the
  // 25% step on exactly the funds the heavy panel calls heavy.
  assert.deepEqual(codes({ speculative: 25 }), ['HEAVY', 'STEP'],
    'a fund exactly at the step is in it');
  assert.deepEqual(codes({ speculative: SPEC_NONE }), ['CLEAN'],
    'the bond fund has avoided the market, not these companies');
});

test('"holds none" reads the holdings, not the rounded weight', () => {
  // 0.004% of a flagged share rounds to w: 0 and is still a holding — the fund's
  // own page lists it. The filter has to answer off the same fact, or the two
  // contradict each other on the same fund.
  const funds = [
    { c: 'TINY', n: '', f: '', spec: { w: 0, equity: 90, ofEquity: 0, codes: [['TAHTA', 0]] } },
    { c: 'CLEAN', n: '', f: '', spec: { w: 0, equity: 90 } },
  ];
  assert.deepEqual(filterFunds(funds, { speculative: SPEC_NONE }).map((f) => f.c), ['CLEAN']);
});

test('a fund nobody could read is never counted as holding none', () => {
  // The same rule as the fee cap: an unknown fee is not a cheap one, and an
  // unreadable filing is not a clean one.
  const funds = [{ c: 'UNREAD', n: '', f: '' }, { c: 'NOEQ', n: '', f: '', spec: null }];
  assert.deepEqual(filterFunds(funds, { speculative: SPEC_NONE }), []);
  assert.deepEqual(filterFunds(funds, { speculative: 5 }), []);
});

test('the equity floor is what stops "holds none" meaning "holds no shares"', () => {
  const at = (equity) => filterFunds(
    [{ c: 'F', n: '', f: '', spec: { w: 0, equity } }],
    { speculative: SPEC_NONE }
  ).length;
  assert.equal(at(SPEC_MIN_EQUITY), 1, 'exactly at the floor is in');
  assert.equal(at(SPEC_MIN_EQUITY - 0.1), 0);
});

// ---------------------------------------------------------------- the screen

test('a screen with nothing set encodes to nothing', () => {
  // An untouched list has a clean `#/fonlar`, so every parameter that IS in a
  // link is one somebody chose.
  assert.equal(encodeScreen(defaultScreen()), '');
  assert.equal(encodeScreen({}), '');
  assert.equal(encodeScreen(null), '');
});

test('the screen survives a round trip through the hash', () => {
  const screen = defaultScreen();
  screen.filters.search = 'garanti';
  screen.filters.kinds = ['YAT'];
  screen.filters.categories = ['Serbest Şemsiye Fonu'];
  screen.filters.founders = ['AK PORTFÖY'];
  screen.prefs.maxRisk = 4;
  screen.prefs.maxFee = 1.5;
  screen.prefs.stance = 'defensive';
  screen.prefs.beatsCash = true;
  screen.prefs.tradeableOnly = true;
  screen.prefs.horizon = 'm3';
  screen.sort = { key: 'fee', dir: 'asc' };
  assert.deepEqual(decodeScreen(encodeScreen(screen)), screen);
});

test('the readable link is the one the example promised', () => {
  const screen = defaultScreen();
  screen.prefs.maxRisk = 4;
  screen.prefs.stance = 'defensive';
  screen.prefs.beatsCash = true;
  screen.prefs.maxFee = 1.5;
  assert.equal(encodeScreen(screen), 'risk=4&fee=1.5&stance=defensive&on=cash');
});

test('the six switches travel as one parameter', () => {
  const screen = defaultScreen();
  screen.prefs.levered = true;
  screen.prefs.crashProof = true;
  screen.prefs.retailOnly = true;
  assert.equal(encodeScreen(screen), 'on=retail,lev,crash');
  const back = decodeScreen('on=retail,lev,crash');
  assert.equal(back.prefs.levered, true);
  assert.equal(back.prefs.crashProof, true);
  assert.equal(back.prefs.retailOnly, true);
  assert.equal(back.prefs.beatsCash, false);
});

test('a hand-edited hash cannot put a value into state that no control makes', () => {
  // A list silently filtered by a category that does not exist looks exactly
  // like a list with no matches, so nothing here is taken on trust.
  const out = decodeScreen(
    'risk=99&fee=-3&stance=reckless&hz=decade&sort=nonsense&spec=7&theme=unicorns&kind=ETF');
  const base = defaultScreen();
  assert.equal(out.prefs.maxRisk, null);
  assert.equal(out.prefs.maxFee, null);
  assert.equal(out.prefs.stance, '');
  assert.equal(out.prefs.horizon, base.prefs.horizon);
  assert.deepEqual(out.sort, base.sort);
  assert.equal(out.prefs.speculative, '');
  assert.equal(out.filters.theme, undefined);
  assert.deepEqual(out.filters.kinds, []);
});

test('a number no control offers is dropped, whatever Number() makes of it', () => {
  const base = defaultScreen();
  for (const bad of ['holds=zzz', 'risk=3.5', 'risk=1', 'fee=%20', 'fee=1.7', 'div=%20', 'div=0', 'div=0x2']) {
    assert.deepEqual(decodeScreen(bad), base, bad);
  }
  assert.equal(decodeScreen(`theme=${THEME_IDS[0]}&thememin=37`).filters.minTheme, MIN_THEME);
  // The market's own yield is one of the dividend steps and moves daily.
  assert.equal(decodeScreen('div=1.49').prefs.minDividend, 1.49);
  assert.deepEqual([...EXPOSURE_IDS].sort(), GROUPS.map((g) => g.id).sort());
});

test('a risk of 7 is a real cap and 0 is not', () => {
  // 7 is qualified-investors-only, which is a legitimate ceiling to ask for.
  assert.equal(decodeScreen('risk=7').prefs.maxRisk, 7);
  assert.equal(decodeScreen('risk=0').prefs.maxRisk, null);
});

test('the speculative control keeps its two shapes apart', () => {
  assert.equal(decodeScreen(`spec=${SPEC_NONE}`).prefs.speculative, SPEC_NONE);
  assert.equal(decodeScreen(`spec=${SPEC_STEPS[0]}`).prefs.speculative, SPEC_STEPS[0]);
  // Not a step the control offers.
  assert.equal(decodeScreen('spec=13').prefs.speculative, '');
});

test('a tax rate is a written number, not whatever Number() forgives', () => {
  const base = defaultScreen().prefs.tax;
  // Number(' ') is 0: a mangled link would otherwise switch withholding off.
  for (const bad of ['%20', '0x0', '1e-1', '-0', '.', '0.1.2']) {
    assert.equal(decodeScreen(`tax=${bad}`).prefs.tax, base, bad);
  }
  for (const rate of ['0', '0.175', '1']) {
    const screen = defaultScreen();
    screen.prefs.tax = rate;
    assert.deepEqual(decodeScreen(encodeScreen(screen)), screen);
  }
});

test('a theme carries the share that makes it mean something', () => {
  const screen = defaultScreen();
  screen.filters.theme = THEME_IDS[0];
  screen.filters.minTheme = 25;
  assert.equal(encodeScreen(screen), `theme=${THEME_IDS[0]}&thememin=25`);
  const back = decodeScreen(`theme=${THEME_IDS[0]}`);
  // Absent, the default share applies rather than zero — "in defence" at 0%
  // would match every fund holding a single share of it.
  assert.equal(back.filters.minTheme, MIN_THEME);
});

test('the default sort is not written, and its reverse is', () => {
  const screen = defaultScreen();
  assert.equal(encodeScreen(screen), '');
  screen.sort = { key: 'size', dir: 'asc' };
  assert.equal(encodeScreen(screen), 'sort=size-asc');
  assert.deepEqual(decodeScreen('sort=size-asc').sort, { key: 'size', dir: 'asc' });
  assert.deepEqual(decodeScreen('sort=fee').sort, { key: 'fee', dir: 'desc' });
});

test('the window and the tax treatment are not filters', () => {
  // A "clear all" resets what narrows the list, never how it is read: somebody
  // who chose a 3-year after-tax view keeps it when they drop a fee cap.
  assert.ok(!SCREEN_FILTER_PREFS.includes('horizon'));
  assert.ok(!SCREEN_FILTER_PREFS.includes('tax'));
  // Everything else in prefs is a filter and must be listed, or a "clear all"
  // would leave it silently applied.
  const managed = new Set([...SCREEN_FILTER_PREFS, 'horizon', 'tax']);
  for (const key of Object.keys(defaultScreen().prefs)) {
    assert.ok(managed.has(key), `${key} is in neither list`);
  }
});

test('a leading ? or # on the query is tolerated', () => {
  assert.equal(decodeScreen('?risk=4').prefs.maxRisk, 4);
  assert.equal(decodeScreen('#risk=4').prefs.maxRisk, 4);
  assert.equal(decodeScreen('').prefs.maxRisk, null);
});

test('a search with Turkish characters and an ampersand survives the trip', () => {
  const screen = defaultScreen();
  screen.filters.search = 'İŞ & GARANTİ';
  assert.equal(decodeScreen(encodeScreen(screen)).filters.search, 'İŞ & GARANTİ');
});


// ---------------------------------------------------------------- real terms

const CPI = { latest: 2025, years: { 2015: 146.07, 2019: 234.44, 2024: 1322.88, 2025: 1784.32 } };

test('a lira figure is restated in the latest published year money', () => {
  // A 2015 lira is 12.2 of today's, which is why fifteen bars of a twenty-year
  // dividend chart are invisible.
  assert.equal(Math.round(deflate(100, '2015-12-31', CPI).value), 1222);
  assert.equal(deflate(100, '2015-12-31', CPI).real, true);
  // The base year is itself, unchanged.
  assert.equal(deflate(100, '2025-06-30', CPI).value, 100);
});

test('nothing is interpolated inside a year', () => {
  // All four quarters of 2019 carry 2019's index. Sliding between two annual
  // points to make the quarters look smooth would be a judgement no reader
  // could see had been made, which is why this data took so long to land.
  const q = ['2019-03-31', '2019-06-30', '2019-09-30', '2019-12-31']
    .map((p) => deflate(100, p, CPI).value);
  assert.equal(new Set(q.map((v) => Math.round(v))).size, 1);
});

test('a period the index does not reach is left nominal, and says so', () => {
  // The series lags, so the newest periods cannot be deflated at all. Deflating
  // them against the newest year that happens to exist would be worse.
  const hit = deflate(100, '2026-06-30', CPI);
  assert.equal(hit.value, 100);
  assert.equal(hit.real, false);
  // A year before the series starts is the same problem in the other direction.
  assert.equal(deflate(100, '1990-01-01', CPI).real, false);
  assert.equal(deflate(100, 'not a date', CPI).real, false);
  assert.equal(deflate(null, '2015-01-01', CPI).value, null);
});

test('no deflator at all changes nothing rather than half the chart', () => {
  assert.deepEqual(deflate(100, '2015-01-01', null), { value: 100, real: false });
  assert.deepEqual(deflate(100, '2015-01-01', { years: {} }), { value: 100, real: false });
  // A zero index would deflate to infinity; it is not a price level.
  assert.equal(deflate(100, '2015-01-01', { latest: 2025, years: { 2015: 0, 2025: 100 } }).real,
    false);
});

test('a series reports how much of it could be restated', () => {
  const out = deflateSeries(
    [100, 100, 100, null],
    ['2015-12-31', '2025-12-31', '2026-06-30', '2026-09-30'],
    CPI);
  assert.equal(out.deflated, 2);
  assert.equal(out.nominal, 1);
  assert.deepEqual(out.real, [true, true, false, false]);
  // A hole stays a hole and is counted as neither.
  assert.equal(out.values[3], null);
});

test('the year is read off the front of whatever the period is called', () => {
  assert.equal(yearOf('2026-03-31'), 2026);
  assert.equal(yearOf(2019), 2019);
  assert.equal(yearOf('nope'), null);
  assert.equal(yearOf(null), null);
  assert.equal(yearOf('0042-01-01'), null);
});


// ---------------------------------------------------------- the share list view

test('a theme survives the trip to the share list', () => {
  // The dashboard's theme tiles are links into this. They used to assign a
  // variable on the way out and hope the next page still held it, which stopped
  // working the day the list started reading its own state from the URL.
  assert.equal(encodeShareView({ theme: THEME_IDS[0] }), `theme=${THEME_IDS[0]}`);
  assert.equal(decodeShareView(`theme=${THEME_IDS[0]}`).theme, THEME_IDS[0]);
});

const EMPTY_SHARE_VIEW = {
  search: '', theme: '', owners: '', crowd: '', flow: '', conv: '', good: '',
  fresh: '', money: '', mine: false, clean: false,
};

test('an untouched share list encodes to nothing', () => {
  assert.equal(encodeShareView(EMPTY_SHARE_VIEW), '');
  assert.equal(encodeShareView({}), '');
  assert.equal(encodeShareView(null), '');
});

test('the share view round-trips', () => {
  const view = {
    search: 'ASELS', theme: THEME_IDS[1], owners: '20', crowd: '3',
    flow: 'buying', conv: '5', good: '10', fresh: 'opened', money: 'in',
    mine: true, clean: true,
  };
  assert.deepEqual(decodeShareView(encodeShareView(view)), view);
});

test('a theme nobody publishes is dropped rather than emptying the table', () => {
  // Filtering the exchange down to nothing over a typo would look exactly like
  // an outage, so an unknown theme is no filter at all.
  assert.equal(decodeShareView('theme=unicorns').theme, '');
  assert.equal(decodeShareView('').theme, '');
  assert.equal(decodeShareView(null).theme, '');
  assert.deepEqual(decodeShareView(null), EMPTY_SHARE_VIEW);
});

test('the old held=1 links still mean what they meant', () => {
  // The checkbox this replaced said "only ones funds hold", which is the first
  // step of the count that replaced it. Links carrying it are already out there.
  assert.equal(decodeShareView('held=1').owners, '1');
  assert.equal(decodeShareView('held=0').owners, '');
  assert.equal(decodeShareView('held=yes').owners, '');
  // An explicit count wins over the legacy flag rather than fighting it.
  assert.equal(decodeShareView('held=1&owners=20').owners, '20');
});

test('an owner count off the list is no filter at all', () => {
  for (const n of OWNER_STEPS) assert.equal(decodeShareView(`owners=${n}`).owners, String(n));
  assert.equal(decodeShareView(`owners=${OWNER_NONE}`).owners, OWNER_NONE);
  assert.equal(decodeShareView('owners=7').owners, '');
  assert.equal(decodeShareView('owners=lots').owners, '');
  // '' is not a number, and Number('') is 0 — which must not sneak past.
  assert.equal(decodeShareView('owners=').owners, '');
});

test('a crowding step off the list is no filter at all', () => {
  for (const n of CROWD_STEPS) assert.equal(decodeShareView(`crowd=${n}`).crowd, String(n));
  assert.equal(decodeShareView(`crowd=${CROWD_THIN}`).crowd, CROWD_THIN);
  assert.equal(decodeShareView('crowd=2').crowd, '');
  assert.equal(decodeShareView('crowd=').crowd, '');
});

// -------------------------------------------------------------- filterShares

const share = (c, own, extra = {}) => ({ c, kind: 'stock', ...extra, ...(own ? { own } : {}) });

const EXCHANGE = [
  // BIGCO is the index name: everybody holds it, nobody holds much of it.
  share('BIGCO', { funds: 90, pctShares: 12.5, compared: 60, adding: 40, trimming: 20, topWeight: 0.9, good: 25, opened: 4, left: 1, flow30: 3.1e9, flowFrom: 88 }, { th: 'finance' }),
  share('MIDCO', { funds: 22, pctShares: 3.1, compared: 18, adding: 4, trimming: 14, topWeight: 7.5, good: 6, flow30: -4.2e9, flowFrom: 20 }, { th: 'finance' }),
  share('SMALLCO', { funds: 6, pctShares: 0.4, compared: 6, adding: 3, trimming: 3, topWeight: 22, good: 0, flow30: 0, flowFrom: 6 }, { th: 'defence' }),
  share('THINCO', { funds: 1, pctShares: 0.02, compared: 1, adding: 1, trimming: 0, topWeight: 0.1, good: 1 }, { th: 'defence' }),
  share('UNREAD', { funds: 8, pctShares: null, compared: 0, adding: 0, trimming: 0, topWeight: null, good: 2 }, { th: 'defence' }),
  share('NOBODY', null, { th: 'defence' }),
  // Every fund that held it has sold out: there is a record, and it says nobody
  // holds it. "No fund holds it" has to agree with that.
  share('ABANDONED', { funds: 0, left: 3, pctShares: null, compared: 0, adding: 0, trimming: 0, topWeight: null, good: 0, opened: 0 }, { th: 'finance' }),
  share('FLAGGED', { funds: 4, pctShares: 2, compared: 4, adding: 4, trimming: 0, topWeight: 12, good: 0 }, { th: 'finance', spec: { f: ['runUp'], of: 6 } }),
];
const codes = (view) => filterShares(EXCHANGE, view).map((s) => s.c);

test('no view is no filter', () => {
  assert.equal(filterShares(EXCHANGE, {}).length, EXCHANGE.length);
  assert.equal(filterShares(EXCHANGE).length, EXCHANGE.length);
  assert.deepEqual(filterShares(null, {}), []);
});

test('the owner count counts funds, and its other end means nobody', () => {
  assert.deepEqual(codes({ owners: '1' }), ['BIGCO', 'MIDCO', 'SMALLCO', 'THINCO', 'UNREAD', 'FLAGGED']);
  assert.deepEqual(codes({ owners: '20' }), ['BIGCO', 'MIDCO']);
  assert.deepEqual(codes({ owners: '50' }), ['BIGCO']);
  // The one question the checkbox could not ask. ABANDONED belongs in it too:
  // it has an ownership record, and not one live holder left inside it.
  assert.deepEqual(codes({ owners: OWNER_NONE }), ['NOBODY', 'ABANDONED']);
});

test('crowding leaves out the companies whose share count could not be read', () => {
  // UNREAD is held by 8 funds and has no pctShares. It is not thinly held — it
  // is unknown, and null < 1 is true in JavaScript, which is how it would have
  // got in.
  assert.deepEqual(codes({ crowd: CROWD_THIN }), ['SMALLCO', 'THINCO']);
  assert.deepEqual(codes({ crowd: '1' }), ['BIGCO', 'MIDCO', 'FLAGGED']);
  assert.deepEqual(codes({ crowd: '10' }), ['BIGCO']);
  assert.ok(!codes({ crowd: CROWD_THIN }).includes('UNREAD'));
  assert.ok(!codes({ crowd: '1' }).includes('UNREAD'));
  // And a company nobody holds is unheld, not thinly held.
  assert.ok(!codes({ crowd: CROWD_THIN }).includes('NOBODY'));
});

test('direction needs enough holders to be a direction', () => {
  // THINCO's one holder added, and one manager is not "the funds". FLAGGED has
  // four, still under the bar. Both are opinions, neither is a finding.
  assert.deepEqual(codes({ flow: 'buying' }), ['BIGCO']);
  assert.deepEqual(codes({ flow: 'trimming' }), ['MIDCO']);
  assert.equal(MIN_FLOW_HOLDERS, 5);
});

test('a share with no comparable holders has no direction either way', () => {
  // UNREAD is held by 8 funds and compared against none of them. That is not
  // "flat" — it is unanswered, and it belongs in neither answer.
  for (const way of FLOW_WAYS) assert.ok(!codes({ flow: way }).includes('UNREAD'));
  for (const way of FLOW_WAYS) assert.ok(!codes({ flow: way }).includes('NOBODY'));
  // Evenly split is genuinely flat, and that is not a direction either.
  for (const way of FLOW_WAYS) assert.ok(!codes({ flow: way }).includes('SMALLCO'));
});

test('conviction reads the biggest holder, not the number of them', () => {
  // BIGCO is held by 90 funds and is a rounding error in every one of them.
  // SMALLCO is held by six and is a fifth of somebody. Only one of those is
  // a decision, and headcount cannot tell them apart.
  assert.deepEqual(codes({ conv: '1' }), ['MIDCO', 'SMALLCO', 'FLAGGED']);
  assert.deepEqual(codes({ conv: '10' }), ['SMALLCO', 'FLAGGED']);
  assert.ok(!codes({ conv: '1' }).includes('BIGCO'), '90 holders at 0.9% is index filler');
  // No weight on file is no reading, not a reading of nothing.
  for (const n of CONVICTION_STEPS) assert.ok(!codes({ conv: String(n) }).includes('UNREAD'));
});

test('the quality of the holders is a separate question from their number', () => {
  assert.deepEqual(codes({ good: '10' }), ['BIGCO']);
  assert.deepEqual(codes({ good: '5' }), ['BIGCO', 'MIDCO']);
  // SMALLCO has six holders and none of them beat cash.
  assert.ok(!codes({ good: '1' }).includes('SMALLCO'));
  assert.ok(GOOD_STEPS.includes(10));
});

test('conviction and quality pull in different directions, which is the point', () => {
  // Nothing is both somebody's big bet and widely held by funds that beat cash.
  assert.deepEqual(codes({ conv: '10', good: '5' }), []);
  assert.deepEqual(codes({ conv: '1', good: '5' }), ['MIDCO']);
});

test('opened and closed are counted per share', () => {
  assert.deepEqual(codes({ fresh: 'opened' }), ['BIGCO']);
  assert.deepEqual(codes({ fresh: 'left' }), ['BIGCO', 'ABANDONED']);
  assert.deepEqual(FRESH_WAYS, ['opened', 'left']);
});

test('a share every fund has left counts as one nobody holds', () => {
  // It has an ownership record, so the truthiness test that used to answer this
  // would have called it held.
  assert.ok(codes({ owners: OWNER_NONE }).includes('ABANDONED'));
  assert.ok(!codes({ owners: '1' }).includes('ABANDONED'));
});

test('money has a direction, and standing still is not one', () => {
  assert.deepEqual(codes({ money: 'in' }), ['BIGCO']);
  assert.deepEqual(codes({ money: 'out' }), ['MIDCO']);
  // SMALLCO's holders took in exactly as much as they paid out. That is a
  // finding, and it is not a direction.
  for (const way of MONEY_WAYS) assert.ok(!codes({ money: way }).includes('SMALLCO'));
  // And an unreadable flow is silence, which is not zero either.
  for (const way of MONEY_WAYS) assert.ok(!codes({ money: way }).includes('THINCO'));
});

test('the portfolio filter takes a list, never a request for one', () => {
  // `mine` is what the URL carries; the list of companies it means has to be
  // resolved on the page, from the reader's own filings. Answering the flag on
  // its own by returning the whole exchange would be the worst of the options,
  // so the flag alone does nothing here.
  assert.equal(codes({ mine: true }).length, EXCHANGE.length);
  assert.deepEqual(codes({ mineSet: new Set(['MIDCO', 'NOBODY']) }), ['MIDCO', 'NOBODY']);
  // An empty set means you own nothing on the exchange, which is an answer.
  assert.deepEqual(codes({ mineSet: new Set() }), []);
  // Anything that is not a Set is not a list, whatever it looks like.
  assert.equal(codes({ mineSet: ['MIDCO'] }).length, EXCHANGE.length);
  assert.equal(codes({ mineSet: null }).length, EXCHANGE.length);
});

test('the portfolio filter stacks with the rest', () => {
  const mine = new Set(['BIGCO', 'MIDCO', 'SMALLCO']);
  assert.deepEqual(codes({ mineSet: mine, conv: '1' }), ['MIDCO', 'SMALLCO']);
  assert.deepEqual(codes({ mineSet: mine, good: '10' }), ['BIGCO']);
});

test('hiding flagged boards hides exactly the flagged ones', () => {
  assert.ok(!codes({ clean: true }).includes('FLAGGED'));
  assert.equal(codes({ clean: true }).length, EXCHANGE.length - 1);
});

test('the filters stack', () => {
  assert.deepEqual(codes({ theme: 'finance', owners: '20' }), ['BIGCO', 'MIDCO']);
  assert.deepEqual(codes({ theme: 'finance', crowd: '1', clean: true }), ['BIGCO', 'MIDCO']);
  assert.deepEqual(codes({ theme: 'defence', owners: OWNER_NONE }), ['NOBODY']);
  // Contradictory is empty rather than wrong: nobody holds it AND twenty funds do.
  assert.deepEqual(codes({ owners: OWNER_NONE, crowd: '1' }), []);
});

test('a leading ? or # is tolerated, as it is for the fund screen', () => {
  assert.equal(decodeShareView(`?theme=${THEME_IDS[0]}`).theme, THEME_IDS[0]);
  assert.equal(decodeShareView(`#theme=${THEME_IDS[0]}`).theme, THEME_IDS[0]);
});

// --------------------------------------------------- how current the data is

// The page-side half of the watchdog, and the one that has to survive being
// looked at every day by someone who is not debugging anything. Two ways it
// could fail and both are worse than useless: silence on a day the data is
// wrong, which is the hole that let a reader find four incidents first, and
// noise on a day it is right, which is how any indicator gets tuned out before
// the day it matters. Every case below is a day that actually happened.

const clock = (iso) => new Date(iso);
const metaAt = (latestDate, lastUpdated, funds = 2073, lagging = 2) => ({
  latestDate, lastUpdated, counts: { funds, lagging, priced: funds - lagging },
});

test('a complete, current day says so quietly', () => {
  // 2026-09-07 after the run finally landed: 2065 priced, no zeros, 2 funds that
  // simply never trade.
  const v = dataFreshness({
    meta: metaAt('2026-09-07', '2026-09-07T05:47:19.665Z'),
    now: clock('2026-09-07T16:30:00Z'),
    closureDays: 7,
  });
  assert.equal(v.level, 'current');
  assert.equal(v.ageDays, 0);
});

test('the day turns over at midnight in Istanbul, not at midnight UTC', () => {
  // 01:30 on the 8th in Istanbul is still 22:30 on the 7th in UTC.
  const at = (iso) => dataFreshness({
    meta: metaAt('2026-09-07', '2026-09-07T05:47:19.665Z'), now: clock(iso), closureDays: 7,
  }).ageDays;
  assert.equal(at('2026-09-07T20:59:00Z'), 0);
  assert.equal(at('2026-09-07T22:30:00Z'), 1);
});

test('a weekend is quiet, and so is a bayram', () => {
  // Sunday, on Friday's data. The pipeline ran on Saturday, TEFAS has nothing
  // newer, and there is nothing to say — a check counting weekdays would speak
  // up here every single week.
  const sunday = dataFreshness({
    meta: metaAt('2026-09-04', '2026-09-05T06:20:00Z'),
    now: clock('2026-09-06T18:00:00Z'),
    closureDays: 7,
  });
  assert.equal(sunday.level, 'current');
  assert.equal(sunday.ageDays, 2, 'the age is still stated as a fact');

  // The 2024 Kurban Bayramı shape: six days between closes, the longest run
  // short of the 2023 earthquake week. Still inside the bound the market's own
  // record sets, so still quiet.
  const bayram = dataFreshness({
    meta: metaAt('2024-06-14', '2024-06-19T06:20:00Z'),
    now: clock('2024-06-20T07:00:00Z'),
    closureDays: 7,
  });
  assert.equal(bayram.level, 'current');
  assert.equal(bayram.ageDays, 6);
});

test('a gap longer than the market has ever taken off is stale', () => {
  const v = dataFreshness({
    meta: metaAt('2026-08-28', '2026-09-04T06:20:00Z'),
    now: clock('2026-09-07T09:00:00Z'),
    closureDays: 7,
  });
  assert.equal(v.level, 'stale');
  assert.equal(v.ageDays, 10);
});

test('a pipeline that has stopped is stale even while the date still looks fine', () => {
  // The two bounds have to be an OR. A market that is genuinely shut keeps the
  // heartbeat beating and a dead pipeline keeps the date frozen, so requiring
  // both would be a guard that never fires.
  const v = dataFreshness({
    meta: metaAt('2026-09-04', '2026-09-04T06:20:00Z'),
    now: clock('2026-09-07T09:00:00Z'),
    closureDays: 7,
  });
  assert.equal(v.ageDays, 3, 'three days is an ordinary long weekend');
  assert.ok(v.hoursSinceUpdate > HEARTBEAT_HOURS);
  assert.equal(v.level, 'stale');
});

test('the longest legitimate silence in the schedule does not trip the heartbeat', () => {
  // Saturday's 11:15 run to Monday's 06:15 is 43 hours, and GitHub has created
  // one of those up to 12h 28m late. The bound has to clear both together or it
  // cries every Monday morning.
  const v = dataFreshness({
    meta: metaAt('2026-09-04', '2026-09-05T11:15:00Z'),
    now: clock('2026-09-07T18:43:00Z'),
    closureDays: 7,
  });
  assert.ok(v.hoursSinceUpdate > 55 && v.hoursSinceUpdate < HEARTBEAT_HOURS);
  assert.equal(v.level, 'current');
});

test('a run caught mid-publication is called incomplete, not fresh', () => {
  // Incident 10, as it reads now that a zero is refused at ingest: the 832 funds
  // that were quoted at p=0 and -100% are 832 funds still carrying yesterday.
  // Every check at the time compared dates, found 09-07 on both sides, and
  // reported fresh.
  const v = dataFreshness({
    meta: metaAt('2026-09-07', '2026-09-07T05:47:19.665Z', 2073, 832),
    now: clock('2026-09-07T05:50:00Z'),
    closureDays: 7,
  });
  assert.equal(v.level, 'partial');
  assert.ok(v.laggingShare > 0.4);
});

test('the handful of funds that never print do not read as an incomplete day', () => {
  // Measured the same week: 8/2041 an hour after publication, 2/2073 once the
  // day was done. Nine funds have rows all month and a price on none of them.
  for (const [funds, lagging] of [[2041, 8], [2073, 2], [2065, 0]]) {
    const v = dataFreshness({
      meta: metaAt('2026-09-07', '2026-09-07T05:47:19.665Z', funds, lagging),
      now: clock('2026-09-07T16:00:00Z'),
      closureDays: 7,
    });
    assert.equal(v.level, 'current', `${lagging}/${funds} should not raise a flag`);
  }
});

test('stale outranks incomplete', () => {
  // Incident 11: three weeks stale AND 822 funds behind. Calling that
  // mid-publication would promise a re-run that had already been tried twice.
  const v = dataFreshness({
    meta: metaAt('2026-08-28', '2026-09-07T05:47:00Z', 2062, 822),
    now: clock('2026-09-07T09:00:00Z'),
    closureDays: 7,
  });
  assert.equal(v.level, 'stale');
});

test('a page that cannot read its own date says so rather than reassuring', () => {
  for (const meta of [null, {}, { latestDate: null }, { latestDate: 'yesterday' }]) {
    assert.equal(dataFreshness({ meta, now: clock('2026-09-07T09:00:00Z') }).level, 'unknown');
  }
});

test('a reader west of Istanbul is not shown a negative age', () => {
  // 22:00 in Los Angeles on the 6th is 08:00 on the 7th in Istanbul, and TEFAS
  // has published. The date is legitimately ahead of the reader's own calendar.
  const v = dataFreshness({
    meta: metaAt('2026-09-07', '2026-09-07T05:47:19.665Z'),
    now: clock('2026-09-07T05:50:00Z'),
    closureDays: 7,
  });
  assert.equal(v.ageDays, 0);
});

test('the closure bound comes from the market and cannot be widened away', () => {
  const day = (n) => new Date(Date.UTC(2026, 0, n)).toISOString().slice(0, 10);

  // Weekdays only: the widest run is a weekend, well under the floor.
  const weekdays = [];
  for (let n = 1; n <= 60; n++) {
    const d = new Date(Date.UTC(2026, 0, n)).getUTCDay();
    if (d !== 0 && d !== 6) weekdays.push({ d: day(n), bist100: 100 });
  }
  assert.equal(marketClosureBound(weekdays), CLOSURE_MIN_DAYS);

  // A missing file cannot make the bound tighter than reality either.
  assert.equal(marketClosureBound([]), CLOSURE_MIN_DAYS);
  assert.equal(marketClosureBound(null), CLOSURE_MIN_DAYS);

  // A genuine longer closure widens it, up to the ceiling and no further: a hole
  // in the benchmark series must not be able to switch this guard off, which is
  // exactly what a poisoned cache did to the daily refresh in incident 1.
  assert.equal(marketClosureBound([{ d: '2026-01-01', bist100: 1 }, { d: '2026-01-10', bist100: 1 }]), 9);
  assert.equal(
    marketClosureBound([{ d: '2026-01-01', bist100: 1 }, { d: '2026-03-01', bist100: 1 }]),
    CLOSURE_MAX_DAYS
  );

  // Rows without the series are days it was shut, not rows to count from.
  assert.equal(
    marketClosureBound([
      { d: '2026-01-01', bist100: 1 }, { d: '2026-01-02', usdtry: 40 }, { d: '2026-01-05', bist100: 1 },
    ]),
    CLOSURE_MIN_DAYS
  );
});

test('a fund is late by its own date, never by the clock', () => {
  const meta = { latestDate: '2026-09-07' };
  assert.equal(fundLags({ d: '2026-08-28' }, meta), true);
  assert.equal(fundLags({ d: '2026-09-07' }, meta), false);
  // A fund ahead of the index is not a lagging fund, and neither is a missing
  // date on either side — an unreadable pair marks nothing rather than marking
  // everything.
  assert.equal(fundLags({ d: '2026-09-08' }, meta), false);
  assert.equal(fundLags({}, meta), false);
  assert.equal(fundLags({ d: '2026-08-28' }, {}), false);
  assert.equal(fundLags(null, meta), false);
});

test('the page and the watchdog share one definition of an incomplete day', () => {
  // Two thresholds that could drift apart is two answers to one question. The
  // watchdog heals a day it thinks is mid-publication; the page marks the same
  // day incomplete, and they must mean it about the same days.
  const meta = metaAt('2026-09-07', '2026-09-07T05:47:19.665Z', 2073, 832);
  const now = clock('2026-09-07T05:50:00Z');
  assert.equal(dataFreshness({ meta, now, closureDays: 7 }).level, 'partial');
  assert.equal(
    freshnessVerdict({
      siteDate: '2026-09-07', tefasDate: '2026-09-07', lagging: 832, funds: 2073, now,
    }).level,
    'heal'
  );
});

test('every string the stamp and the mark can reach exists in both languages', () => {
  const keys = [
    'dataStampDate', 'dataToday', 'dataYesterday', 'dataAge',
    'dataStale', 'dataUnknown', 'dataNoteCurrent', 'dataNotePartial',
    'dataNoteStale', 'dataNoteSilent', 'dataNoteUnknown', 'fundLate', 'fundLateNote',
  ];
  for (const lang of LANGS) {
    for (const key of keys) assert.ok(STRINGS[lang][key], `${lang} is missing ${key}`);
  }
});

// The exact numbers from 2026-09-09, pinned because three separate things now
// branch on this one threshold and they must agree about which days are which:
// the fetch decides whether to ask the heal job for another round, the watchdog
// decides between healing and staying quiet, and the page decides whether to
// say anything in the stamp's tooltip.
test('a half-published morning and a finished one land on opposite sides', () => {
  // 06:04Z — the run the watchdog dispatched, straight into TEFAS's window.
  assert.ok(160 / 2068 > LAGGING_SHARE, 'the fetch must ask to be re-run');
  // 07:42Z — publication done, and the funds still blank are the ones that
  // never print. No heal, no tooltip, nothing to say.
  assert.ok(30 / 2075 < LAGGING_SHARE, 'a finished day must not trigger a retry loop');
});
