// Which funds are still part of the universe, and which have actually gone.
//
// The build used to answer that with one line — a fund counts if it reported on
// the latest trading date — and everything downstream was built from the result:
// funds.json, and the prune that deletes the history file of anything not in it.
// That reads a fund publishing an hour late as a fund that no longer exists. It
// vanishes from the site for the day and its history is deleted, and when it
// comes back the file is rebuilt from the fetch window, so anything older than
// twelve months is gone for good.
//
// A closure and a late print look identical on the day. They stop looking
// identical after a few days, which is all the grace below buys: long enough
// that a slow publisher, a suspension or a holiday quirk cannot delete anything,
// short enough that a wound-up fund still leaves within the week.

/** Trading days of grace before a fund that has stopped printing is dropped. */
export const PRUNE_GRACE_DAYS = 5;

/**
 * The oldest date a fund can have last reported on and still be kept.
 *
 * Counted in trading days actually seen in the data rather than in calendar
 * days, so a weekend, a public holiday or a market closure spends none of the
 * grace — the same reason the freshness check compares against TEFAS's own
 * latest date instead of the calendar.
 *
 * @param {Iterable<string>} tradingDays every date the fetch saw, YYYY-MM-DD
 * @param {number} [graceDays]
 * @returns {string|null} cutoff date, or null when there are no dates at all
 */
export function staleCutoff(tradingDays, graceDays = PRUNE_GRACE_DAYS) {
  const days = [...new Set(tradingDays)].sort();
  if (!days.length) return null;
  if (graceDays <= 1) return days.at(-1);
  return days[Math.max(0, days.length - graceDays)];
}

/**
 * Split the funds seen into the ones to publish and the ones to forget.
 *
 * `priced` is kept separate and deliberately strict: it is what the collapse
 * guard reads, and the question it answers is "did this fetch work at all",
 * which grace must not be allowed to soften. A run where every fund is inside
 * its grace window but none priced today is a broken fetch, not a quiet market.
 *
 * @param {Iterable<[string, {prices: Map<string, unknown>}]>} entries
 * @param {string} latestDate
 * @param {string|null} cutoff from `staleCutoff`
 */
export function partitionUniverse(entries, latestDate, cutoff) {
  const priced = [];
  const keep = [];
  const dropped = [];
  for (const entry of entries) {
    const [, f] = entry;
    if (f.prices.has(latestDate)) priced.push(entry);
    const last = lastDate(f.prices);
    if (last && cutoff && last >= cutoff) keep.push(entry);
    else if (last) dropped.push(entry);
  }
  return { priced, keep, dropped };
}

/** The most recent date in a price map, without sorting the whole thing. */
export function lastDate(prices) {
  let max = null;
  for (const d of prices.keys()) if (max === null || d > max) max = d;
  return max;
}

/**
 * Is this a price, or is it TEFAS not having published one yet?
 *
 * TEFAS stamps a row with the day's date as soon as it begins publishing and
 * fills the price in afterwards, so for a few hours every morning a fund has a
 * row for today carrying its investor count, a zero price and a zero size. That
 * zero is the gap, not a valuation: no fund is ever worth nothing per share, and
 * a fund that really had been wiped out would be delisted rather than quoted.
 *
 * Reading it as a NAV cost 832 of 2073 funds a -100% day on 2026-09-07 — the run
 * landed at 05:47 UTC, mid-publication, and every check downstream agreed the
 * funds had priced because a row existed. Everything keys off this now, so a
 * fund whose price has not landed is simply one that has not printed today, and
 * the grace window above carries it at yesterday's real figure instead.
 */
export function isRealPrice(p) {
  return typeof p === 'number' && Number.isFinite(p) && p > 0;
}

/**
 * The newest date on which any fund has a price, or null.
 *
 * Not the newest date with a row: the rows for a new day appear before the
 * first price does. A run landing in between took that day as the latest, found
 * no fund priced on it and failed, when the day before was complete and there.
 *
 * @param {Iterable<[string|null, number|null]>} rows [date, price]
 */
export function latestPricedDate(rows) {
  let max = null;
  for (const [d, p] of rows) if (d && isRealPrice(p) && (max === null || d > max)) max = d;
  return max;
}

/**
 * TEFAS's official returns from one fund-returns export row, with a zero read
 * as unpublished.
 *
 * The export is published in stages too: a run landing early gets rows whose
 * every `getiri*` is 0 — 296 funds on 2026-12-08, KLU among them at 0% in every
 * period against +43.6% over the year in its own prices. A return of exactly
 * zero to four decimals is not something a fund does, so it is the gap, the
 * same way a zero fee is (incident 4). Unlike a price, a negative is real.
 */
export function officialReturns(row) {
  const published = (v) => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : null);
  return {
    m1: published(row.getiri1a),
    m3: published(row.getiri3a),
    m6: published(row.getiri6a),
    ytd: published(row.getiriyb),
    y1: published(row.getiri1y),
    y3: published(row.getiri3y),
    y5: published(row.getiri5y),
  };
}

/**
 * The newest allocation in a fund's history, or `{}`.
 *
 * Read from the merged history rather than from this run's windows. Those are
 * one per week, ending on a Monday, plus the latest day; so on a Monday whose
 * allocations are not out yet there is nothing since the Monday before. A fund
 * younger than that had no composition at all, and every other one went back a
 * week, while the days in between were on disk the whole time.
 *
 * @param {Iterable<{d: string, a?: object}>} records in any order
 */
export function newestAllocation(records) {
  let best = null;
  for (const r of records) {
    if (r.a && Object.keys(r.a).length && (!best || r.d > best.d)) best = r;
  }
  return best?.a ?? {};
}

/**
 * Which umbrella-category answers can be trusted.
 *
 * `fetchCategories` asks TEFAS for the funds in each umbrella type in turn and
 * labels each fund with the type that returned it. That assumes the
 * `sfonTurKod` filter actually filters, and for exchange-traded funds it does
 * not: on 2026-09-07 all twelve BYF umbrella queries returned the identical 31
 * funds, so every ETF on the site wore whichever of the twelve labels was
 * applied last — and because the requests run through a pool, that was decided
 * by which response happened to arrive first. Thirty-one funds changed category
 * between two runs of the same code against the same day's data, which is
 * indistinguishable from a real reclassification and appears as a diff in
 * funds.json every night.
 *
 * A fund returned under more than one type is one this filter did not
 * discriminate for, so its label here carries no information and is dropped;
 * the caller falls back to the per-fund umbrella the export publishes. Detected
 * rather than special-cased — nothing here knows BYF is the broken one, so the
 * rule stops firing if TEFAS starts honouring the filter and catches YAT if it
 * ever breaks the same way.
 *
 * @param {Array<{code: string, label: string, rows: Array<[string]>}>} answers
 *   one entry per umbrella type queried
 * @returns {{map: Map<string,string>, ambiguous: string[]}}
 */
export function unambiguousCategories(answers) {
  const seen = new Map();
  for (const a of answers ?? []) {
    for (const [code] of a.rows ?? []) seen.set(code, (seen.get(code) ?? 0) + 1);
  }
  const map = new Map();
  // Sorted by the type's own code so the surviving assignment is the same on
  // every run, whatever order the responses came back in.
  const ordered = [...(answers ?? [])].sort((x, y) =>
    String(x.code) < String(y.code) ? -1 : String(x.code) > String(y.code) ? 1 : 0);
  for (const a of ordered) {
    for (const [code] of a.rows ?? []) {
      if (seen.get(code) > 1) continue;
      map.set(code, a.label);
    }
  }
  return { map, ambiguous: [...seen].filter(([, n]) => n > 1).map(([code]) => code).sort() };
}
