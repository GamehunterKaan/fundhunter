import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import {
  COLUMNS, dropPlaceholders, impossibleJumps, nextHistory, parseChart, repairSplit, scanVerdict, shape,
} from '../scripts/fetch-stocks.mjs';
import { dropDeparted, get, grab } from '../scripts/fetch-logos.mjs';
import { server as devServer } from '../scripts/serve.mjs';
import {
  historyResponseIsCurrent, quoteDateOf, yahooCacheContext, yahooCacheKey,
} from '../scripts/lib/stock-dates.mjs';
import {
  combineFreshnessVerdicts, stockDateSummary, stockFreshnessVerdict,
} from '../scripts/lib/stock-freshness.mjs';

const at = (iso) => new Date(iso);
const unix = (iso) => Date.parse(iso) / 1000;

test('TradingView quote and Yahoo history retain their distinct source dates', () => {
  assert.ok(COLUMNS.includes('last_bar_update_time'));
  const stock = shape({
    name: 'TERA', description: 'Tera Yatirim', type: 'stock',
    close: 207.3, change: 5.87,
    last_bar_update_time: unix('2026-09-11T15:05:00Z'),
  });
  const history = parseChart({
    chart: { result: [{
      meta: { exchangeTimezoneName: 'Europe/Istanbul' },
      timestamp: [unix('2026-09-10T15:00:00Z')],
      indicators: {
        adjclose: [{ adjclose: [195.6] }],
        quote: [{ close: [195.6], volume: [9_314_733] }],
      },
    }] },
  });
  stock.hd = history.at(-1).d;

  assert.equal(stock.p, 207.3);
  assert.equal(stock.ch, 5.87);
  assert.equal(stock.qd, '2026-09-11');
  assert.equal(stock.hd, '2026-09-10');
});

test('one stale TERA history is not hidden by another stock global maximum', () => {
  const now = at('2026-09-12T09:00:00Z'); // Saturday in Istanbul
  const stockData = {
    builtAt: '2026-09-12T08:30:00Z',
    latestHistoryDate: '2026-09-11',
    stocks: [
      { c: 'ASELS', qd: '2026-09-11', hd: '2026-09-11' },
      { c: 'TERA', qd: '2026-09-11', hd: '2026-09-10' },
      { c: 'ALTIN', qd: '2026-09-11', hd: null },
    ],
  };
  const refs = new Map([
    ['ASELS', '2026-09-11'], ['TERA', '2026-09-11'], ['ALTIN', '2026-09-11'],
  ]);
  const summary = stockDateSummary(stockData.stocks, now);
  const verdict = stockFreshnessVerdict({ stockData, referenceQuoteDates: refs, now });

  assert.equal(summary.latestHistoryDate, '2026-09-11');
  assert.equal(verdict.ok, false);
  assert.equal(verdict.staleHistory, 1);
  assert.equal(verdict.missingHistoryDates, 1);
  assert.deepEqual(verdict.staleHistoryCodes, ['TERA']);
});

test('an after-close request cannot reuse or preserve a pre-close Yahoo response', () => {
  const quoteDate = '2026-09-11';
  const beforeClose = at('2026-09-11T14:00:00Z'); // 17:00 Istanbul
  const afterClose = at('2026-09-11T16:00:00Z');  // 19:00 Istanbul
  const oldRows = [{ d: '2026-09-10', p: 195.6, v: 1 }];

  const pre = yahooCacheContext(beforeClose, quoteDate);
  const post = yahooCacheContext(afterClose, quoteDate);
  assert.notEqual(
    yahooCacheKey('TERA', '1y', beforeClose, quoteDate),
    yahooCacheKey('TERA', '1y', afterClose, quoteDate),
  );
  assert.equal(historyResponseIsCurrent(oldRows, pre), true);
  assert.equal(post.phase, 'postclose');
  assert.equal(post.requiresSession, true);
  assert.equal(historyResponseIsCurrent(oldRows, post), false);
});

test('a weekend targets Friday without inventing a Saturday trading date', () => {
  const saturday = at('2026-09-12T09:00:00Z');
  const context = yahooCacheContext(saturday, '2026-09-11');
  const key = yahooCacheKey('ASELS', '1y', saturday, '2026-09-11');

  assert.deepEqual(context, {
    phase: 'postclose', sessionDate: '2026-09-11', requiresSession: true,
  });
  assert.match(key, /2026-09-11-postclose$/);
  assert.doesNotMatch(key, /2026-09-12/);
  assert.equal(historyResponseIsCurrent([{ d: '2026-09-11' }], context), true);
  assert.equal(
    quoteDateOf(unix('2026-09-12T02:29:23Z')),
    '2026-09-11',
    'a weekend TradingView refresh is not a Saturday exchange session',
  );
});

test('an exchange holiday keeps the session supplied by the market feed', () => {
  // Republic Day is a Thursday in 2026. The cache does not need a holiday
  // table: TradingView still names Wednesday, so Wednesday is what Yahoo must
  // prove and Thursday never enters the key.
  const holiday = at('2026-10-29T09:00:00Z');
  const context = yahooCacheContext(holiday, '2026-10-28');
  const key = yahooCacheKey('ASELS', '1y', holiday, '2026-10-28');
  assert.equal(context.sessionDate, '2026-10-28');
  assert.equal(context.requiresSession, true);
  assert.match(key, /2026-10-28-postclose$/);
  assert.doesNotMatch(key, /2026-10-29/);
});

test('stock staleness changes the combined freshness result', () => {
  const combined = combineFreshnessVerdicts(
    { ok: true, level: 'none', behindDays: 0, reason: 'funds current' },
    {
      ok: false, level: 'heal', reason: 'TERA history stale', count: 2,
      staleQuotes: 0, staleHistory: 1, missingQuoteDates: 0, missingHistoryDates: 0,
    },
  );
  assert.equal(combined.ok, false);
  assert.equal(combined.level, 'heal');
  assert.match(combined.reason, /TERA history stale/);
});

test('a missing stocks.json builtAt is a freshness failure', () => {
  const verdict = stockFreshnessVerdict({
    stockData: { stocks: [{ c: 'ASELS', qd: '2026-09-11', hd: '2026-09-11' }] },
    referenceQuoteDates: new Map([['ASELS', '2026-09-11']]),
    now: at('2026-09-12T09:00:00Z'),
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.level, 'alert');
  assert.match(verdict.reason, /builtAt/);
});

test('a collapsed scan writes nothing, and a partial run prunes nothing', () => {
  // The scanner answers HTTP 200 with whatever rows it has. Taken at its word,
  // an empty or truncated answer would prune ~640 history files and ~600
  // statement files, the same accident that once wiped the fund history.
  assert.ok(scanVerdict(0, 648).refuse);
  assert.ok(scanVerdict(0, 0).refuse);
  assert.ok(scanVerdict(0, 648, { allowShrink: true }).refuse);
  assert.ok(scanVerdict(12, 648).refuse);
  assert.match(scanVerdict(12, 648).refuse, /648/);
  assert.equal(scanVerdict(12, 648, { allowShrink: true }).refuse, null);

  assert.deepEqual(scanVerdict(647, 648), { refuse: null, prune: true });
  assert.deepEqual(scanVerdict(647, 0), { refuse: null, prune: true });
  // --only and --limit cut the run short, not the exchange: everything outside
  // the cut is still listed and its files must stay.
  assert.deepEqual(scanVerdict(647, 648, { only: ['THYAO'] }), { refuse: null, prune: false });
  assert.deepEqual(scanVerdict(647, 648, { limit: 5 }), { refuse: null, prune: false });
});

test('stock fetch failures can no longer pass the prices workflow', async () => {
  const workflow = await fs.readFile(new URL('../.github/workflows/prices.yml', import.meta.url), 'utf8');
  const start = workflow.indexOf('- name: Fetch Borsa İstanbul shares and their history');
  const end = workflow.indexOf('\n      - name:', start + 1);
  const step = workflow.slice(start, end);

  assert.ok(start >= 0, 'stock fetch step is present');
  assert.match(step, /run: node scripts\/fetch-stocks\.mjs/);
  // The step may carry on so the fund prices are still committed, but only if a
  // step AFTER the commit fails the run on its outcome: still red, never lost.
  if (/continue-on-error:\s*true/.test(step)) {
    assert.match(step, /id: stocks/);
    const commit = workflow.indexOf('uses: ./.github/actions/commit-data', start);
    const gate = workflow.indexOf("if: steps.stocks.outcome == 'failure'", start);
    assert.ok(commit > start && gate > commit, 'a stock failure fails the run after the commit');
    assert.match(workflow.slice(gate, workflow.indexOf('\n  heal:', gate)), /exit 1/);
  }
  assert.match(workflow, /cron: '30 16 \* \* 1-5'/, 'there is an Istanbul post-close run');
});

// ------------------------------------------------ one basis for a whole history

const bar = (d, p, v = 1000, o = p) => ({ d, p, v, o });
const saved = (rows) => rows.map(({ d, p, v }) => ({ d, p, v }));
/** The weekdays from `from`, as many as there are prices. */
const series = (from, prices) => {
  const out = [];
  for (let t = Date.parse(from); out.length < prices.length; t += 86400000) {
    if (new Date(t).getUTCDay() % 6) out.push(bar(new Date(t).toISOString().slice(0, 10), prices[out.length]));
  }
  return out;
};
const NO_RETURNS = { last_bar_update_time: unix('2026-12-22T15:00:00Z'), close: 5 };

test('a split rescales the days that have left the window', () => {
  // KORDS, 19 for 1 on 2026-09-14: the window came back divided, the days
  // before it did not, and the file fell from 62.45 to 3.1581 overnight.
  const stored = saved(series('2025-09-10', [61, 62, 62.45, 60.0039, 60.2, 60.4]));
  const answer = series('2025-09-15', [3.1581, 3.1684, 3.1789, 3.2]);
  const { rows, jumps } = nextHistory(stored, answer, NO_RETURNS);

  assert.equal(rows.length, 7);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.p), [3.2105, 3.2632, 3.2868]);
  assert.deepEqual(jumps, []);
  // Running it again, on its own output, moves nothing.
  assert.deepEqual(nextHistory(rows, answer, NO_RETURNS).rows, rows);
});

test('a day Yahoo stops returning is kept, on the new basis', () => {
  const stored = saved(series('2026-12-07', [100, 102, 104, 103, 105]));
  const answer = series('2026-12-07', [50, 51, 52, 51.5, 52.5, 53]).filter((_, i) => i !== 2);
  const { rows } = nextHistory(stored, answer, NO_RETURNS);
  assert.deepEqual(rows.map((r) => r.p), [50, 51, 52, 51.5, 52.5, 53]);
});

test('with no day in common, stored history stays only where the two meet', () => {
  const stored = saved(series('2026-12-07', [100, 102]));
  assert.equal(nextHistory(stored, series('2026-12-09', [101]), NO_RETURNS).rows.length, 3);
  assert.equal(nextHistory(stored, series('2026-12-09', [10]), NO_RETURNS).rows.length, 1);
});

test('placeholder bars go, and halted or thin shares keep theirs', () => {
  const holiday = [bar('2026-05-26', 3.2996), bar('2026-05-27', 14.23, 0), bar('2026-05-28', 14.23, 0), bar('2026-06-01', 3.6288)];
  assert.deepEqual(dropPlaceholders(holiday).map((r) => r.d), ['2026-05-26', '2026-06-01']);

  // GMSTR: the last real close is five weeks back, which must not excuse it.
  const gmstr = [bar('2026-07-17', 47.85, 0), bar('2026-08-21', 646.5), bar('2026-08-24', 645)];
  assert.equal(dropPlaceholders(gmstr).length, 2);

  // TRHOL halted, ISBTR a day without a trade: right price, and the last date
  // is what the session check reads.
  const halted = [bar('2026-12-08', 65.65), bar('2026-12-09', 65.65, 0), bar('2026-12-10', 65.65, 0)];
  assert.deepEqual(dropPlaceholders(halted), halted);
  // SASA: real closes whose volume Yahoo lost.
  const sasa = [bar('2025-08-21', 4.35, 0), bar('2025-08-22', 4.78, 0), bar('2025-08-25', 5.25, 0)];
  assert.deepEqual(dropPlaceholders(sasa), sasa);
});

/** A scanner row whose returns are measured from `rows` opens, divided by `factor` before `split`. */
const quoteFor = (rows, split, factor, close) => {
  const quote = { last_bar_update_time: unix('2026-12-22T15:00:00Z'), close };
  for (const [key, days] of [['Perf.Y', 365], ['Perf.6M', 180], ['Perf.3M', 90], ['Perf.1M', 30], ['Perf.W', 7]]) {
    const target = new Date(Date.parse('2026-12-22') - days * 86400000).toISOString().slice(0, 10);
    const ref = rows.findLast((r) => r.d <= target);
    quote[key] = (close / (ref.d < split ? ref.o / factor : ref.o) - 1) * 100;
  }
  return quote;
};
/** PKART as Yahoo has it: 82, then 5.83 on 2026-11-27, and no split event. */
const pkart = () => {
  const days = series('2025-12-22', Array(262).fill(0)).map((r) => r.d);
  return days.map((d) => bar(d, d < '2026-11-27' ? 82 : 5.83));
};

test('a split Yahoo missed is rescaled when TradingView names the factor', () => {
  const rows = pkart();
  const quote = quoteFor(rows, '2026-11-27', 13.1869, 5.83);
  const first = repairSplit(rows, quote);
  assert.deepEqual(first.factors.map((f) => f.d), ['2026-11-27']);
  assert.equal(first.rows[0].p, 6.2183);
  assert.deepEqual(impossibleJumps(first.rows), []);

  // The next answer has the same hole in it. The factor on file fills it, to the
  // last decimal, whether or not the returns came.
  const stored = new Map(first.rows.map((r) => [r.d, r]));
  assert.deepEqual(saved(repairSplit(rows, quote, stored).rows), saved(first.rows));
  assert.deepEqual(saved(repairSplit(rows, NO_RETURNS, stored).rows), saved(first.rows));

  // And a second split on top of it, a day old.
  const twice = rows.map((r) => (r.d < '2026-12-21' ? r : bar(r.d, 2.9)));
  const both = quoteFor(first.rows, '2026-12-21', 2, 2.9);
  const second = repairSplit(twice, both, stored);
  assert.equal(second.factors.length, 2);
  assert.equal(second.rows[0].p, 3.1092);
  assert.deepEqual(impossibleJumps(second.rows), []);
});

test('a fall TradingView does not explain is reported, not rescaled', () => {
  const rows = pkart();
  const unclear = [
    NO_RETURNS,
    quoteFor(rows, '2026-11-27', 1, 5.83),                                  // it saw the fall too
    quoteFor(rows, '2026-11-27', 3, 5.83),                                  // a factor that leaves a crash
    { ...quoteFor(rows, '2026-11-27', 13.1869, 5.83), 'Perf.Y': -50 },      // horizons that disagree
  ];
  for (const quote of unclear) assert.deepEqual(repairSplit(rows, quote), { rows, factors: [] });

  const before = saved(rows.filter((r) => r.d < '2026-11-27'));
  const next = nextHistory(before, rows, NO_RETURNS);
  assert.equal(next.rows.length, rows.length, 'the day is still written');
  assert.deepEqual(next.newJumps.map((j) => j.to.d), ['2026-11-27']);
  // Red on the run that brings it in, not on every run after.
  const again = nextHistory(next.rows, rows, NO_RETURNS);
  assert.equal(again.jumps.length, 1);
  assert.deepEqual(again.newJumps, []);
});

test('limit moves, and what a share did while it was halted, are not jumps', () => {
  assert.deepEqual(impossibleJumps(series('2026-12-07', [10, 11, 9.9, 8.91])), []);
  assert.deepEqual(impossibleJumps([bar('2026-11-09', 520.5), bar('2026-11-27', 445.3)]), []);
});

// ------------------------------------------------------- the logos and the server

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

test('a logo download stops at the clock and at the size limit', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  let sent = 0;
  const srv = http.createServer((req, res) => {
    res.write(png);
    if (req.url === '/ok') { res.end(); return; }
    if (req.url === '/slow') return; // headers and four bytes, then nothing
    const more = () => {
      while (sent < 50e6 && !res.destroyed) {
        sent += 65536;
        if (!res.write(Buffer.alloc(65536))) { res.once('drain', more); return; }
      }
      res.end();
    };
    more();
  });
  const base = `http://127.0.0.1:${await listen(srv)}`;
  try {
    assert.equal((await grab(`${base}/ok`)).ext, '.png');
    assert.equal(await grab(`${base}/slow`, { ms: 200 }), null);
    assert.equal(await grab(`${base}/big`), null);
    assert.ok(sent < 10e6, `the server got to send ${sent} bytes`);
    // A page is cut at its limit rather than refused.
    sent = 0;
    assert.equal((await get(`${base}/big`, { limit: 1000 })).body.length, 1000);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test('the logo manifest drops what is no longer listed', () => {
  const half = { THYAO: 'stock/a.svg', MARKA: 'stock/b.svg' };
  assert.deepEqual(dropDeparted(half, ['THYAO', 'ASELS']), ['MARKA']);
  assert.deepEqual(half, { THYAO: 'stock/a.svg' });
});

test('the dev server stays inside its folder and on this machine', async () => {
  const port = await listen(devServer);
  const status = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  try {
    const folder = new URL('..', import.meta.url).pathname.split('/').at(-2);
    assert.equal(await status(`/..%2f${folder}-other/x`), 403);
    assert.equal(await status('/..%2fx'), 403);
    assert.equal(await status('/package.json'), 200);
  } finally {
    devServer.closeAllConnections();
    devServer.close();
  }
  const source = await fs.readFile(new URL('../scripts/serve.mjs', import.meta.url), 'utf8');
  assert.match(source, /server\.listen\(PORT, '127\.0\.0\.1'/);
});
