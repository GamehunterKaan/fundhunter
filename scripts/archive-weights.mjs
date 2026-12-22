#!/usr/bin/env node
//
// Keeps one compact copy of every filing period, so the next one has something
// honest to be compared against.
//
//   node scripts/archive-weights.mjs [--month 2026-07]
//
// data/holdings holds each fund's LATEST filing, and at any moment those cover
// several months: the new month arrives over a fortnight and a fund that stopped
// filing keeps its last report for good. So every filing goes into its own
// period's file, on top of the funds already there. Writing them all under the
// month most of them agreed on is how four months of this archive came to lose
// up to half their funds: each new filing replaced the row of the month before.
//
// Everything about "what changed since last month" currently rests on the
// `prevWeight` column the filer chooses to fill in, and that column is not
// reliable: 42 filings name a previous period and then leave every cell blank,
// and a fund that sells out of a share usually stops listing the row rather than
// leaving a zero behind — only about a fifth of filers leave the zero. So exits
// are undercounted and no amount of care with the current month's file fixes it.
//
// Two consecutive snapshots fix it completely. A position in last month's file
// and absent from this one is an exit, with no reliance on the filer saying so,
// and a share count in both is a purchase measured rather than inferred.
//
// What is kept, per position: the code, the ISIN, the share count, the lira, the
// weight and which asset group and subgroup it sits in — the subgroup because it
// is all that marks an exchange-traded fund filed under "DİĞER" as listed. What
// is dropped: the issuer name, the reference column, the currency and the
// parser's warnings — all of them either re-derivable or already held elsewhere,
// and together most of the bytes.
//
// Must run AFTER fetch-holdings.mjs.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { periodMonth } from './lib/portfolio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const OUT = path.join(DATA, 'weights');

const log = (...m) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...m);

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) {
    return process.argv[i + 1];
  }
  return process.argv.includes(`--${name}`) ? true : fallback;
};

/**
 * A rounded number, or null. Six figures on a share count is a share count.
 *
 * Nominal values run to eleven digits and lira to twelve; keeping every decimal
 * of a figure that was rounded before it reached us costs bytes and says
 * nothing. Weights keep four places because a 0.0001% position is still a row.
 */
const num = (v, places) => (Number.isFinite(v) ? Number(v.toFixed(places)) : null);

/** One filing as the archive keeps it, with its group still spelled out. */
export function compactFiling(filing) {
  return {
    p: periodMonth(filing.period),
    pv: num(filing.portfolioValue, 2),
    nav: num(filing.netAssetValue, 2),
    h: (filing.holdings ?? []).map((position) => [
      String(position.code ?? '').trim(),
      String(position.isin ?? '').trim(),
      num(position.nominal, 4),
      num(position.value, 2),
      num(position.weight, 4),
      [position.group, position.subgroup].filter(Boolean).join(' / '),
    ]),
  };
}

/**
 * Every fund in the period it filed for: what the archive holds, then the
 * filings on disk over the top.
 *
 * Archives are read oldest first, so a fund that an earlier version of this
 * script wrote into a later month's file is moved home rather than lost, and the
 * more recent reading of it wins.
 *
 * @param {{groups: string[], funds: object}[]} archives ascending by period
 * @param {[string, object][]} filings fund code -> compactFiling()
 * @returns {Map<string, Record<string, object>>} month -> fund code -> filing
 */
export function mergeArchives(archives, filings) {
  const months = new Map();
  const put = (code, fund) => {
    if (!months.has(fund.p)) months.set(fund.p, {});
    months.get(fund.p)[code] = fund;
  };
  for (const { groups, funds } of archives) {
    for (const [code, fund] of Object.entries(funds)) {
      put(code, { ...fund, h: fund.h.map((r) => [...r.slice(0, 5), groups[r[5]] ?? '']) });
    }
  }
  for (const [code, fund] of filings) put(code, fund);
  return months;
}

/**
 * The file for one month.
 *
 * The groups are a few dozen strings repeated across 36,000 rows, so they are
 * interned and the rows carry an index. It is the single biggest saving in the
 * file and costs one array lookup to undo.
 */
export function packMonth(period, byFund) {
  const groups = [];
  const groupIndex = new Map();
  const idOf = (name) => {
    if (!name) return -1;
    if (!groupIndex.has(name)) {
      groupIndex.set(name, groups.length);
      groups.push(name);
    }
    return groupIndex.get(name);
  };
  const funds = {};
  for (const code of Object.keys(byFund).sort()) {
    const fund = byFund[code];
    funds[code] = { ...fund, h: fund.h.map((r) => [...r.slice(0, 5), idOf(r[5])]) };
  }
  return { period, groups, funds };
}

async function main() {
  const monthArg = arg('month');

  let files;
  try {
    files = (await fs.readdir(path.join(DATA, 'holdings'))).filter((f) => f.endsWith('.json'));
  } catch {
    console.error('No data/holdings — run scripts/fetch-holdings.mjs first.');
    process.exitCode = 1;
    return;
  }

  const filings = [];
  let skipped = 0;
  for (const file of files.sort()) {
    let filing;
    try {
      filing = JSON.parse(await fs.readFile(path.join(DATA, 'holdings', file), 'utf8'));
    } catch {
      skipped++;
      continue;
    }
    const fund = compactFiling(filing);
    if (!fund.p) { skipped++; continue; }
    if (typeof monthArg === 'string' && fund.p !== monthArg) continue;
    filings.push([filing.code ?? path.basename(file, '.json'), fund]);
  }
  if (!filings.length) {
    console.error('No filing period could be read from data/holdings.');
    process.exitCode = 1;
    return;
  }

  // An archive that is there and cannot be read stops the run. Treating it as a
  // month not yet started would replace it with whatever is on disk today, and
  // the whole point of the file is that it cannot be re-derived later.
  await fs.mkdir(OUT, { recursive: true });
  const names = (await fs.readdir(OUT)).filter((f) => f.endsWith('.json')).sort();
  const existing = new Map();
  for (const name of names) {
    existing.set(name.replace('.json', ''),
      JSON.parse(await fs.readFile(path.join(OUT, name), 'utf8')));
  }

  const months = mergeArchives([...existing.values()], filings);
  for (const period of [...months.keys()].sort()) {
    const next = packMonth(period, months.get(period));
    const { builtAt, ...before } = existing.get(period) ?? {};
    const count = Object.keys(next.funds).length;
    // A month nothing was filed for keeps its file, timestamp and all.
    if (JSON.stringify(before) === JSON.stringify(next)) {
      log(`  ${period}: ${count} funds, unchanged`);
      continue;
    }
    const { groups, funds } = next;
    const text = `${JSON.stringify({ period, builtAt: new Date().toISOString(), groups, funds })}\n`;
    await fs.writeFile(path.join(OUT, `${period}.json`), text);
    log(`archived ${period}: ${count} funds, ${groups.length} asset groups, ` +
      `${(Buffer.byteLength(text) / 1048576).toFixed(1)}MB`);
  }
  if (skipped) log(`  ${skipped} filings unreadable`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
