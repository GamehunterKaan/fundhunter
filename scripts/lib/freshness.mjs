// Is what the site is serving as new as what TEFAS has?
//
// Deliberately phrased against the two ends and nothing in between. Every way
// this has actually gone wrong — a fetch that refused to write over a poisoned
// cache, a commit that died in a rebase, a service worker answering from
// yesterday's copy, a Pages deploy that did not happen, a scheduled run that
// never fired — looks identical from here: the date on the live site is behind
// the date TEFAS is publishing. Checking the outcome catches all of them at
// once, including the next one, which will have a cause nobody has thought of.
//
// Comparing against TEFAS's own latest date rather than against the calendar is
// what makes this quiet on weekends and public holidays: on a Sunday TEFAS's
// newest date is Friday's, the site's is Friday's, and there is nothing to say.
//
// There is no grace period, and the first version's was a bug rather than a
// nicety. It waited until 09:00 UTC before treating a gap as real, on the
// assumption that TEFAS publishes late enough in the morning that an earlier
// gap only meant the daily job had not had its turn. On 2026-09-03 this watched
// the site sit a day behind at 04:37, said "grace", and did nothing — TEFAS had
// published hours earlier, and the reader found it before the watchdog would
// have. The assumption was never needed either way: the comparison is against
// what TEFAS actually has, so a day TEFAS has not published yet reads as
// current, not as a gap to be forgiven. A gap here has always meant something
// is wrong, at any hour.

import { LAGGING_SHARE } from '../../core.js';

const HOUR = 3600000;

/** How long a finished run gets for its commit to reach the site through Pages. */
const DEPLOY_ALLOWANCE_HOURS = 0.5;

/**
 * Why a gap needs a person, or null while re-running is still the right answer.
 *
 * Only ever decides between "re-run" and "re-run and open an issue". Every gap
 * is acted on the moment it is seen, whatever this says.
 *
 * It used to be one line, "last updated six hours ago or more", on the reasoning
 * that a re-run would have moved that. But the last run of the evening is always
 * more than six hours before the first new price of the morning, so nearly every
 * morning opened an issue saying a re-run had failed when none had been started.
 * So the question is put to the runs themselves.
 *
 * @param {object} o
 * @param {string|null} o.updatedAt when the stale artifact was built, ISO
 * @param {string|null} o.gapDate   the trading date the site is missing
 * @param {Array<{status: string, conclusion: string, createdAt: string, updatedAt: string}>|null} o.runs
 *   recent prices runs, or null when they are not known
 * @param {Date} o.now
 * @param {number} o.alertAfterHoursStuck
 * @returns {string|null}
 */
export function escalationReason({ updatedAt, gapDate, runs, now, alertAfterHoursStuck }) {
  const updated = Date.parse(updatedAt);
  if (!Number.isFinite(updated)) return 'the site does not say when it was last built';
  const age = (iso) => (now.getTime() - Date.parse(iso)) / HOUR;

  // Not knowing what has been tried reads as everything having been tried.
  if (!runs) {
    return age(updatedAt) >= alertAfterHoursStuck
      ? `the site has not moved for ${age(updatedAt).toFixed(1)}h`
      : null;
  }

  // The missing date is over and the site never showed it, however often it was
  // rebuilt meanwhile. A run that finishes and brings nothing new moves the
  // build time, so the check on the runs below would not see it.
  const dayStart = Date.parse(`${gapDate}T00:00:00+03:00`);
  if (now.getTime() - dayStart >= 24 * HOUR) return `${gapDate} is over and the site never caught up with it`;

  // Runs from before the missing date began cannot have been an attempt at it.
  // A cancelled one attempted nothing, but asking hours ago and still having
  // nothing is a failure whatever became of the run.
  const tried = runs.find((r) => {
    const created = Date.parse(r.createdAt);
    if (!(created > updated) || !(created >= dayStart)) return false;
    if (age(r.createdAt) >= alertAfterHoursStuck) return true;
    if (r.status !== 'completed' || r.conclusion === 'cancelled') return false;
    return r.conclusion !== 'success' || age(r.updatedAt) >= DEPLOY_ALLOWANCE_HOURS;
  });
  return tried
    ? `a prices run started at ${tried.createdAt} (${tried.conclusion || tried.status}) did not fix it`
    : null;
}

/**
 * @param {object} o
 * @param {string|null} o.siteDate     `meta.latestDate` from the live site, YYYY-MM-DD
 * @param {string|null} o.tefasDate    newest date TEFAS has data for, YYYY-MM-DD
 * @param {string|null} [o.lastUpdated] `meta.lastUpdated` from the live site, ISO
 * @param {number|null} [o.lagging] funds published at a date older than latestDate
 * @param {number|null} [o.funds] funds published in total
 * @param {Date} o.now
 * @param {Array<object>|null} [o.runs] recent prices runs, see `escalationReason`
 * @param {number} [o.alertAfterHoursStuck] hours a requested re-run may go without
 *   the site moving before this stops being something a re-run will fix
 * @param {number} [o.laggingHealFraction] share of funds behind the site's own
 *   latest date that means the day was caught mid-publication
 * @returns {{ok: boolean, level: 'none'|'heal'|'alert', behindDays: number, reason: string, why?: string}}
 */
export function freshnessVerdict({
  siteDate,
  tefasDate,
  lastUpdated = null,
  lagging = null,
  funds = null,
  now,
  runs = null,
  alertAfterHoursStuck = 6,
  laggingHealFraction = LAGGING_SHARE,
}) {
  // Not knowing is its own failure, and a louder one than being a day behind: a
  // site that will not answer for its own date cannot be checked at all.
  if (!siteDate || !tefasDate) {
    return {
      ok: false,
      level: 'alert',
      behindDays: 0,
      reason: !siteDate
        ? 'the live site did not return a latestDate'
        : 'TEFAS did not return a trading date',
    };
  }

  if (siteDate >= tefasDate) {
    // The dates agreeing is not the same as the day being complete. TEFAS
    // publishes over a couple of hours, and a run that lands inside that window
    // carries the funds whose prices have not arrived at their previous date —
    // honestly labelled, but a large fraction of the site a day behind while
    // this reported "fresh". A re-run once TEFAS has finished is the whole fix,
    // so it heals rather than alerting, and the threshold is set well above the
    // handful of funds that genuinely do not print on any given day.
    const share = lagging != null && funds ? lagging / funds : 0;
    if (share > laggingHealFraction) {
      return {
        ok: false,
        level: 'heal',
        behindDays: 0,
        reason:
          `the site is on ${siteDate} but ${lagging} of ${funds} funds ` +
          `(${(share * 100).toFixed(1)}%) are published at an older date — ` +
          'the day looks caught mid-publication',
      };
    }
    return { ok: true, level: 'none', behindDays: 0, reason: `current at ${siteDate}` };
  }

  const behindDays = Math.round((Date.parse(tefasDate) - Date.parse(siteDate)) / 86400000);

  const hoursStuck = lastUpdated ? (now.getTime() - Date.parse(lastUpdated)) / HOUR : Infinity;

  // A gap of four days has a whole weekend inside it, so it is more than one
  // missed trading day however the calendar fell.
  const why = behindDays >= 4
    ? `the site is ${behindDays} days behind`
    : escalationReason({ updatedAt: lastUpdated, gapDate: tefasDate, runs, now, alertAfterHoursStuck });

  const stuckNote = Number.isFinite(hoursStuck)
    ? `, last updated ${hoursStuck.toFixed(1)}h ago`
    : '';
  return {
    ok: false,
    level: why ? 'alert' : 'heal',
    ...(why ? { why } : {}),
    behindDays,
    reason:
      `the site is serving ${siteDate}, TEFAS has ${tefasDate} ` +
      `(${behindDays} day${behindDays === 1 ? '' : 's'} behind${stuckNote})`,
  };
}

/**
 * Has the BIST series kept up with the funds it is compared against?
 *
 * Yahoo has a day's close only after the session, and TEFAS publishes that
 * morning, so the benchmarks are a day behind the funds every morning by design
 * and comparing the two last dates would cry daily. What is never normal is a
 * fund date strictly between them: a whole day the funds have and BIST skipped.
 * The money-market column supplies the fund dates, being built from the same
 * prices, so no calendar is needed; and if that column itself is behind the
 * site, the file was not rebuilt at all. Neither happened once in the 399 data
 * commits from 2026-09-08 to 12-22.
 *
 * @param {Array<object>} rows  data/benchmarks.jsonl from the live site
 * @param {string|null} siteDate `meta.latestDate` from the live site
 */
export function benchmarkVerdict(rows, siteDate) {
  const last = (field) => rows.filter((r) => r[field] != null).at(-1)?.d ?? '';
  const bist = last('bist100');
  const cash = last('mmf');
  if (siteDate && cash < siteDate) {
    return {
      ok: false,
      level: 'heal',
      reason: `the benchmarks stop at ${cash || 'nothing'} and the funds are at ${siteDate}`,
    };
  }
  const missed = rows.filter((r) => r.mmf != null && r.d > bist && r.d < siteDate).map((r) => r.d);
  if (!missed.length) return { ok: true, level: 'none', reason: `BIST through ${bist}` };
  const why = missed.length > 1 ? `BIST has been missing for ${missed.length} fund days` : null;
  return {
    ok: false,
    level: why ? 'alert' : 'heal',
    ...(why ? { why } : {}),
    reason: `BIST stops at ${bist || 'nothing'}, missing ${missed.join(', ')}`,
  };
}

/** The week of prices fetch-crashes.mjs reads after a low, in days. */
const NAV_WEEK_DAYS = 7;

/**
 * Was every fall measured over some funds?
 *
 * The deepest one in the file sat at 0 funds for seven weeks with nothing
 * watching. A low has no fund price until the next trading day, so a fall is
 * only wrong once a fund date later than its low exists. The weekly falls job
 * may have run in between, which a re-run of it fixes; once the whole week of
 * prices it reads is past, a re-run has had every chance.
 *
 * @param {{episodes?: Array<{from: string, to: string, funds: number}>}} crashes
 * @param {string|null} siteDate `meta.latestDate` from the live site
 */
export function fallsVerdict(crashes, siteDate) {
  const episodes = crashes?.episodes ?? [];
  const empty = episodes.filter((e) => !e.funds && e.to < siteDate);
  if (episodes.length && !empty.length) {
    return { ok: true, level: 'none', reason: `${episodes.length} falls measured` };
  }
  const old = empty.find((e) => Date.parse(siteDate) - Date.parse(e.to) > NAV_WEEK_DAYS * 24 * HOUR);
  const why = !episodes.length
    ? 'the falls file is empty'
    : old && `the fall to ${old.to} has had fund prices for over a week`;
  return {
    ok: false,
    level: why ? 'alert' : 'heal',
    ...(why ? { why } : {}),
    reason: episodes.length
      ? `measured over 0 funds: the fall${empty.length === 1 ? '' : 's'} ${empty.map((e) => `${e.from} to ${e.to}`).join(', ')}`
      : 'the site lists no falls at all',
  };
}
