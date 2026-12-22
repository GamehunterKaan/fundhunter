// Pull each fund's individual positions from its monthly KAP portfolio report.
//
//   node scripts/fetch-holdings.mjs              # every fund in the universe
//   node scripts/fetch-holdings.mjs --codes TLY,HVZ
//   node scripts/fetch-holdings.mjs --month 2026-07
//   node scripts/fetch-holdings.mjs --no-previous  # skip the comparison month
//   node scripts/fetch-holdings.mjs --report     # coverage only, writes nothing
//   node scripts/fetch-holdings.mjs --force      # re-ask for filings we already have
//
// The latest month is what gets published — this answers "what does it hold now",
// not "what did it hold". The month before is fetched too, but only its WEIGHTS
// are kept, so the page can say which positions grew, shrank or are new. That is
// one number per holding, not a second portfolio.
//
// Holdings are written one file per fund so a re-run rewrites only the funds that
// actually changed.
//
// A fund is asked for a report only when it might have a new one: a filing is
// left alone for four weeks, and one we already hold is never fetched twice. On
// most days that is the whole universe skipped in a few seconds, which is what
// makes this safe to run daily rather than by hand once a month.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { KapClient, dueFor, istanbulDay, reportPeriod, RECHECK_AFTER_DAYS } from './lib/kap.mjs';
import { parseReport, check, periodMonth, periodName } from './lib/portfolio.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');
const OUT = path.join(DATA, 'holdings');
const CACHE = path.join(ROOT, '.cache', 'kap');

function arg(name, fallback = null) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] && !process.argv[at + 1].startsWith('--')
    ? process.argv[at + 1]
    : fallback;
}
const has = (name) => process.argv.includes(`--${name}`);

/**
 * The days a month's reports were filed on.
 *
 * The deadline is the tenth of the following month, but reports keep arriving
 * after it, so the whole of that month is walked — as far as it has happened.
 * Day by day, because the disclosure query caps at 2000 rows and its `page`
 * field does nothing, and so that each finished day is cached on its own.
 */
function filingDays(month) {
  const [y, m] = month.split('-').map(Number);
  const today = istanbulDay();
  const days = [];
  for (let at = new Date(Date.UTC(y, m, 1)); at.getUTCMonth() === m % 12; at.setUTCDate(at.getUTCDate() + 1)) {
    const day = at.toISOString().slice(0, 10);
    if (day <= today) days.push(day);
  }
  return days;
}

/** KAP dates its filings the Turkish way: "04.08.2026 16:12:34". */
function kapDate(text) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(String(text ?? ''));
  return m ? new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]))) : null;
}

/**
 * What we already hold: which disclosure each fund's file came from, and when it
 * was filed.
 *
 * Read from the files the last run wrote rather than from a ledger kept beside
 * them. The filing IS the state — a second copy of it could go stale, and this
 * one cannot disagree with what the site is serving.
 *
 * Exchange-traded funds are found under the ticker KAP lists them by as well as
 * the TEFAS code their file is named for. Looking only for the file left every
 * one of them unrecognised, and downloaded again on every run.
 *
 * @returns {Promise<Map<string, {disclosure: number|null, filedAt: Date|null}>>}
 */
async function heldFilings() {
  const held = new Map();
  const tickers = new Map();
  let files = [];
  try {
    files = (await fs.readdir(OUT)).filter((f) => f.endsWith('.json') && f !== 'index.json');
  } catch {
    // Nothing written yet.
  }
  for (const file of files) {
    try {
      const f = JSON.parse(await fs.readFile(path.join(OUT, file), 'utf8'));
      const filing = { disclosure: f.disclosure ?? null, filedAt: kapDate(f.publishedAt) };
      held.set(path.basename(file, '.json'), filing);
      if (f.kapCode) tickers.set(f.kapCode, filing);
    } catch {
      // Unreadable is the same as not held: it is fetched again.
    }
  }
  return new Map([...tickers, ...held]);
}

/**
 * Which reader produced a result: a digest of the two files that do the reading.
 *
 * Computed rather than a number to remember to raise, so a fix to the parser
 * always gets its second look at the filings the old one could not read.
 */
async function parserVersion() {
  const hash = crypto.createHash('sha1');
  for (const file of ['pdf.mjs', 'portfolio.mjs']) {
    hash.update(await fs.readFile(path.join(import.meta.dirname, 'lib', file)));
  }
  return hash.digest('hex').slice(0, 12);
}

/**
 * The filings of this month that this same parser has already failed to read,
 * by disclosure id, with the reason.
 *
 * A filing never changes once published and neither does the outcome, yet with
 * no file to show for it each one was downloaded again every day — some 400 of
 * them, for hours. Only failures to READ are kept here; a download that failed
 * is always worth another try.
 */
async function knownFailures(month, parser) {
  try {
    const { unreadable } = JSON.parse(await fs.readFile(path.join(OUT, 'index.json'), 'utf8'));
    if (unreadable?.month === month && unreadable.parser === parser) return unreadable.disclosures;
  } catch {
    // No index yet.
  }
  return {};
}

/** The month before `month`, as YYYY-MM. */
function monthBefore(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

/**
 * One position's identity across two filings.
 *
 * The ISIN is the real identifier and is used wherever the filer supplied one.
 * The code alone would merge two different bonds from the same issuer, and it
 * changes shape between months for the same holding ("TUPRS" one month,
 * "TUPRS TRATUPRS91E8" the next).
 */
const positionKey = (holding) =>
  String(holding.isin || holding.code || '').trim().toUpperCase() || null;

/**
 * A reader for one earlier month's weights, fetched a fund at a time.
 *
 * Deliberately not a bulk pre-pass. Downloading all 1,174 earlier filings before
 * writing anything meant a five-hour run that produced no output until the very
 * end, and an interrupted one produced none at all. Fetching each fund's earlier
 * report next to its current one means every fund is written complete the moment
 * both months are read, and stopping halfway leaves a consistent half.
 *
 * Weights are all that is kept. Holding two months of positions for 1,300 funds
 * to show one extra column would double the data directory for a comparison.
 */
async function previousReader(kap, month, universe) {
  console.log(`Indexing ${month} filings to compare against…`);
  let reports;
  try {
    reports = await kap.latestReports(filingDays(month), month);
  } catch (err) {
    // Losing the comparison is not losing the run.
    console.warn(`! could not list ${month} filings (${err.message}) — no comparison this run\n`);
    return null;
  }
  // By now every fund has filed for this month, so an empty list means the query
  // has stopped matching rather than that there is nothing to find.
  if (!reports.size) console.warn(`! KAP lists no ${month} report at all — has PORTFOLIO_SUBJECT_ID changed?`);
  console.log(`  ${reports.size} funds filed one\n`);

  const cache = new Map();
  return {
    period: month,
    /**
     * That fund's earlier weights, or null when it did not file, the filing
     * could not be read, or it is a fund we do not cover. The page then shows no
     * comparison for it rather than treating every position as new.
     *
     * @returns {Promise<Map<string, number>|null>} position key -> weight
     */
    async weightsFor(code, row) {
      if (cache.has(code)) return cache.get(code);
      // KAP files exchange-traded funds under their ticker, so the earlier month
      // is looked up under whichever code this month's filing came in under.
      const earlier = reports.get(row.fundCode) ?? reports.get(code);
      let weights = null;
      try {
        if (earlier?.attachmentCount) {
          const pdf = await kap.reportPdf(earlier.disclosureIndex);
          const parsed = pdf ? parseReport(pdf) : null;
          if (parsed && !parsed.empty && check(parsed).ok && !wrongMonth(earlier, parsed, month)
            && resolveCode(earlier, parsed, universe) === code) {
            // Summed, not assigned: a filing splits one holding over several
            // rows and the fund's weight in it is the total.
            const found = new Map();
            for (const holding of parsed.holdings) {
              const key = positionKey(holding);
              if (!key || holding.weight == null) continue;
              found.set(key, (found.get(key) ?? 0) + holding.weight);
            }
            if (found.size) weights = found;
          }
        }
      } catch {
        // A month we cannot read is a missing comparison, never a failed run.
      }
      cache.set(code, weights);
      return weights;
    },
  };
}

/** The month before today, which is the one that has been filed. */
function lastMonth() {
  const now = new Date();
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return at.toISOString().slice(0, 7);
}

async function main() {
  const month = arg('month', lastMonth());
  const only = arg('codes')?.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean) ?? null;
  const reportOnly = has('report');
  // Ignore the four-week rule and re-ask for everything. For a re-parse after
  // the reader changes, when what is on disk is the thing being replaced.
  const force = has('force');
  const limit = Number(arg('limit', '0')) || 0;
  // On by default: the fund page shows how each position moved since the last
  // filing, and after the first run the earlier month is already cached.
  const compare = has('no-previous') ? null : arg('previous', monthBefore(month));

  // The universe we actually publish. KAP also carries pension and venture
  // funds, which this project does not cover.
  let universe = null;
  try {
    const funds = JSON.parse(await fs.readFile(path.join(DATA, 'funds.json'), 'utf8'));
    universe = new Map(funds.map((f) => [f.c, f]));
  } catch {
    console.warn('! data/funds.json not found — taking every fund KAP lists');
  }

  const kap = new KapClient({ cacheDir: CACHE });
  kap.onCoolOff = (ms) => console.log(`  … KAP is refusing connections; waiting ${Math.round(ms / 1000)}s`);

  const previous = compare ? await previousReader(kap, compare, universe) : null;

  console.log(`Looking for ${month} portfolio reports…`);
  const reports = await kap.latestReports(filingDays(month), month);
  console.log(`  ${reports.size} funds filed one`);

  // KAP does not always use TEFAS's code. Exchange-traded funds are listed under
  // their ticker — "APX30" for the fund TEFAS calls "BOE" — so filtering on the
  // code alone silently drops every ETF. The filing's own name field carries the
  // TEFAS code as a prefix ("BOE-AK PY BIST 30 ENDEKSI…"), so anything KAP lists
  // that we do not recognise is still fetched and identified from the report.
  let targets = [...reports.values()];
  const unknown = universe ? targets.filter((r) => !universe.has(r.fundCode)).length : 0;
  if (unknown) console.log(`  ${unknown} filed under a code we do not know; identifying those from the report itself`);
  if (only) targets = targets.filter((r) => only.includes(r.fundCode));
  // Largest funds first: the run takes hours against KAP's throttle, and this
  // way the pages most people open have their comparison within the first few
  // minutes rather than the last.
  const sizeOf = (row) => universe?.get(row.fundCode)?.sz ?? 0;
  targets.sort((a, b) => sizeOf(b) - sizeOf(a) || a.fundCode.localeCompare(b.fundCode));
  if (limit) targets = targets.slice(0, limit);
  console.log(`  ${targets.length} of them are funds we cover\n`);

  const stats = {
    ok: 0, flagged: 0, empty: 0, failed: 0, skipped: 0, holdings: 0, written: 0,
    compared: 0, fresh: 0,
  };
  const now = new Date();
  const reasons = new Map();
  const failures = [];
  const held = await heldFilings();
  const parser = await parserVersion();
  const unreadable = await knownFailures(month, parser);
  let remembered = 0;
  let done = 0;

  for (const r of targets) {
    let outcome;
    try {
      // Before anything is downloaded: most of the universe has nothing new to
      // say on most days, and asking anyway is the whole cost of the run.
      const why = force ? null : dueFor(held.get(r.fundCode), r, now);
      if (why) {
        stats.fresh++;
        if (++done % 50 === 0) console.log(`  …${done}/${targets.length}`);
        continue;
      }
      if (!r.attachmentCount) {
        outcome = ['failed', 'Disclosure has no attachment'];
      } else if (!force && unreadable[r.disclosureIndex]) {
        remembered++;
        outcome = ['failed', unreadable[r.disclosureIndex]];
      } else {
        const pdf = await kap.reportPdf(r.disclosureIndex);
        outcome = pdf ? await handle(r, pdf) : ['failed', 'Attachment could not be downloaded'];
      }
    } catch (err) {
      outcome = ['failed', `Fetch or parse failed: ${err.message}`];
    }
    const [kind, reason] = outcome;
    stats[kind]++;
    if (kind !== 'ok') {
      const key = reason.replace(/[\d.,]+/g, 'N').slice(0, 80);
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
      if (kind === 'failed') failures.push(`${r.fundCode}: ${reason}`);
    }
    if (++done % 50 === 0) console.log(`  …${done}/${targets.length}`);
  }

  if (!reportOnly) await writeIndex(month, stats, { month, parser, disclosures: unreadable });

  console.log(`\n=== ${month} ===`);
  console.log(`funds covered      : ${targets.length}`);
  console.log(`holdings published : ${stats.ok} funds (${stats.holdings} positions)`);
  console.log(`  flagged          : ${stats.flagged} — parsed cleanly, report's own totals disagree`);
  if (compare) console.log(`  compared to ${compare}: ${stats.compared} funds`);
  console.log(`not held           : ${stats.empty} funds hold nothing`);
  console.log(`could not read     : ${stats.failed}` +
    (remembered ? ` (${remembered} known from an earlier run, not asked for again)` : ''));
  if (stats.fresh) {
    console.log(`up to date, not asked for: ${stats.fresh} of ${targets.length} ` +
      `(a filing is left alone for ${RECHECK_AFTER_DAYS} days)`);
  }
  if (stats.skipped) console.log(`outside our universe: ${stats.skipped}`);
  for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${String(n).padStart(4)}  ${reason}`);
  }
  console.log(`\nrequests ${kap.stats.requests}, cache hits ${kap.stats.cacheHits}, ` +
    `retries ${kap.stats.retries}, ${(kap.stats.bytes / 1e6).toFixed(0)}MB`);
  if (failures.length && has('verbose')) {
    console.log('\n--- funds skipped ---');
    for (const f of failures) console.log('  ' + f);
  }

  async function handle(row, pdf) {
    const parsed = parseReport(pdf);
    const verdict = check(parsed);
    if (parsed.empty) return ['empty', parsed.problems[0]];
    if (!verdict.ok) {
      unreadable[row.disclosureIndex] = verdict.problems[0];
      return ['failed', verdict.problems[0]];
    }
    delete unreadable[row.disclosureIndex];
    if (wrongMonth(row, parsed, month)) return ['skipped', `Covers ${parsed.period}, not the month asked for`];

    const code = resolveCode(row, parsed, universe);
    if (!code) return ['skipped', 'Not a fund we cover'];

    stats.holdings += parsed.holdings.length;
    if (verdict.warnings.length) stats.flagged++;
    const before = previous ? await previous.weightsFor(code, row) : null;
    if (before) stats.compared++;
    if (!reportOnly) {
      await write(code, row, parsed, verdict, month, { period: compare, weights: before });
      stats.written++;
    }
    return ['ok', null];
  }
}

/**
 * Whether a filing is on some month other than the one asked for.
 *
 * KAP's listing settles that before anything is downloaded, except for the odd
 * filing it lists under no period. Those are taken at their own word, and given
 * the benefit of the doubt when they do not say either.
 */
function wrongMonth(row, parsed, month) {
  return !reportPeriod(row) && (periodMonth(parsed.period) ?? month) !== month;
}

/**
 * The TEFAS code for a filing, which is not always the code KAP files it under.
 *
 * Exchange-traded funds are listed on KAP by their ticker — "APX30" for the fund
 * TEFAS calls "BOE" — so going by `fundCode` alone drops every ETF on the floor.
 * Each filing names itself "BOE-AK PY BIST 30 ENDEKSI…", so the code can be read
 * off the front of that when the listed one is not one we know.
 *
 * @returns {string|null} null when the filing is for a fund outside our universe
 */
function resolveCode(row, parsed, universe) {
  if (!universe) return row.fundCode;
  if (universe.has(row.fundCode)) return row.fundCode;
  const prefix = /^\s*([A-Z0-9]{2,6})\s*-/.exec(parsed.fund.name ?? '')?.[1];
  return prefix && universe.has(prefix) ? prefix : null;
}

/**
 * One file per fund.
 *
 * Rewriting a file whose content has not changed would show up as a change in
 * every daily commit, so the file is only written when it differs.
 */
async function write(code, row, parsed, verdict, month, prior = null) {
  // Summed the same way as the comparison month, so a holding split over several
  // rows is matched against the same total it was built from.
  const current = new Map();
  if (prior?.weights) {
    for (const holding of parsed.holdings) {
      const key = positionKey(holding);
      if (key && holding.weight != null) current.set(key, (current.get(key) ?? 0) + holding.weight);
    }
  }

  const record = {
    code,
    kapCode: code === row.fundCode ? null : row.fundCode,
    name: parsed.fund.name ?? row.kapTitle ?? null,
    // The month the run asked KAP for, when the filing does not spell its own
    // period out. One template abbreviates it to "T-2026", and reading a month
    // name from elsewhere on the page found the fund's founding date instead.
    period: parsed.period ?? periodName(month),
    // The month this fund's weights are compared against, or null when its
    // earlier filing could not be read. The page shows no comparison then
    // rather than treating every position as new.
    prevPeriod: prior?.weights ? prior.period : null,
    publishedAt: row.publishDate ?? null,
    disclosure: row.disclosureIndex,
    form: parsed.form,
    portfolioValue: parsed.portfolioValue,
    netAssetValue: parsed.fund.netAssetValue,
    // Recorded rather than hidden: the parse reconciles against every subtotal,
    // so a total that misses 100% is the filer's arithmetic, not ours.
    warnings: verdict.warnings,
    holdings: parsed.holdings.map((h) => {
      const key = positionKey(h);
      // The position's total weight last month: a number when it was held, null
      // when it is new this month or there is nothing to compare against. Split
      // rows all carry the position's total, which is what the comparison is of.
      const before = prior?.weights && key && prior.weights.has(key)
        ? Math.round(prior.weights.get(key) * 1e4) / 1e4
        : null;
      return {
        code: h.code,
        isin: h.isin,
        ref: h.ref,
        name: h.name,
        currency: h.currency,
        group: h.group,
        subgroup: h.subgroup,
        nominal: h.nominal,
        value: h.value,
        weight: h.weight == null ? null : Math.round(h.weight * 1e4) / 1e4,
        prevWeight: before,
      };
    }),
  };
  // Named for the TEFAS code, which is what the site looks a fund up by.
  const file = path.join(OUT, `${code}.json`);
  const text = JSON.stringify(record, null, 1);
  try {
    if (await fs.readFile(file, 'utf8') === text) return;
  } catch {
    // Not written yet.
  }
  await fs.mkdir(OUT, { recursive: true });
  await fs.writeFile(file, text);
}

/**
 * A manifest of which funds have holdings, and what the run achieved.
 *
 * The site does not read it — the fund page simply asks for its own file and
 * copes with a miss. It is written so coverage is visible in the repository
 * rather than only in a terminal that has since scrolled away, and so the next
 * run knows which filings this one could not read.
 */
async function writeIndex(month, stats, unreadable) {
  let files = [];
  try {
    files = (await fs.readdir(OUT)).filter((f) => f.endsWith('.json') && f !== 'index.json');
  } catch {
    await fs.mkdir(OUT, { recursive: true });
  }
  const codes = files.map((f) => f.replace(/\.json$/, '')).sort();
  await fs.writeFile(
    path.join(OUT, 'index.json'),
    JSON.stringify({ month, updated: new Date().toISOString().slice(0, 10), count: codes.length, stats, codes, unreadable }, null, 1));
}

await main();
