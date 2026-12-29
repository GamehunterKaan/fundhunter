# FundHunter

Every investment fund in Türkiye, and what they actually hold.

**[fundhunter.kaangultekin.net](https://fundhunter.kaangultekin.net/)**

[![Watch the FundHunter film (70 seconds, with sound)](.github/film.webp)](https://kaangultekin.net/assets/videos/fundhunter-film.mp4)

▶ [Watch the film](https://kaangultekin.net/assets/videos/fundhunter-film.mp4) (70 seconds, with sound)

A static, serverless site over the buyable TEFAS universe — **2,016 funds**,
mutual (YAT) and exchange-traded (BYF) — and all **648 Borsa İstanbul listings**
alongside them, showing each fund's portfolio composition, price history,
returns and risk, and each company's statements and who owns it — with
everything filtered and searched in the browser.

Data refreshes daily via GitHub Actions and is committed as JSON. There is no
backend and no build step. The only runtime dependency is the live-quote feed
behind the market tape, and the page falls back to committed closes without it.

---

## Why this exists

TEFAS publishes the data but makes it hard to *compare*. The question a saver
actually has — "which funds are worth buying, and what am I really exposed to?" —
needs composition, cost of risk, and a benchmark side by side. That is what this
builds toward.

The design follows from the data: every fund is a set of weights summing to 100,
so the **composition bar** is the recurring unit of the interface — one for the
whole industry in the hero, one per row in the table, one full breakdown per fund.

---

## Architecture

Deliberately the same shape as [canakkale-hat-sefer](https://github.com/GamehunterKaan/canakkale-hat-sefer):
plain ES modules, no bundler, GitHub Pages.

```
index.html          shell — masthead (nav + search), market tape, toggles, mount
live.js             runtime quotes for the market tape (index, FX, gold), with a
                    testable parser and a fall back to the committed closes
quotes.js           runtime quotes for every share on Borsa Istanbul and the US
                    names funds hold, plus the arithmetic that turns them into a
                    fund's estimated move. Separate from live.js: different
                    source, different failure mode — one being blocked must not
                    take the other down
core.js             headless logic: i18n, formatting, filter/sort, composition
                    maths, return/risk metrics, and HORIZONS — the one list of
                    return windows. No DOM: imported by the browser, the build
                    scripts AND the tests, so a "1-year return" has exactly one
                    definition.
analytics.js        tax model, peer groups, risk bands, fund flows, factor
                    models and ranking. Same three consumers.
ui.js               browser layer: routing, rendering, inline-SVG charts
styles.css          design tokens + layout
sw.js               service worker: the document and data/ network-first, the
                    source files from cache and replaced as one set on the next
                    load, and the two market feeds never touched at all

data/               committed output of the daily cron
  meta.json           taxonomy, categories, managers, colours, peer stats
  funds.json          one line per fund — the list/search index
  history/<CODE>.jsonl  per-fund daily prices + weekly allocation
  benchmarks.jsonl    BIST 100/30, USD, EUR, gold, money-market index — five
                      years, because the crash measure needs to see past falls
  sectors.json        the line of business and dividend yield of every listing
                      the funds hold. Build input; the browser never fetches it
  crashes.json        BIST's falls, and what every fund did over each of them
  stocks.json         648 Borsa Istanbul listings: figures, balance sheet,
                      analyst targets, and which funds hold each one. Fetched
                      only when a share page or the share list is opened
  stocks/<CODE>.jsonl per-share daily adjusted close and volume
  stocks/<CODE>.fin.json  the company's own statements — 32 quarters and 20
                        years. Fetched only on that company's page
  cpi.json            Turkish CPI by year, from the World Bank. 2KB, and fetched
                      only when somebody asks a share page for real terms
  holdings/<CODE>.json  individual positions, from the monthly KAP filing, each
                        with what it weighed the month before
  holdings/index.json   which funds have holdings, and the coverage figures
  weights/<MONTH>.json  one compact copy of every filing period, to compare the
                        next one against
  logos/                a company's mark for a share, its manager's for a fund

The universe is what a saver can actually buy: pension (EMK) funds were dropped
because you cannot buy one directly — a BES contract with its provider is the only
route — and GYF/GSYF are closed-end. `pruneHistory` deletes the history files of
anything that leaves the universe, so a delisting does not leave a file behind.

scripts/
  fetch-tefas.mjs       funds, holdings, history  → data/
  fetch-benchmarks.mjs  comparison series         → data/benchmarks.jsonl
  build-analytics.mjs   flows, factor models, peer groups, crash protection,
                        themes and dividends → enriches funds.json; share
                        ownership → enriches stocks.json
  fetch-holdings.mjs    individual positions from KAP → data/holdings/
  fetch-sectors.mjs     sectors and dividend yields → data/sectors.json
  fetch-stocks.mjs      every Borsa Istanbul share, its figures and a year of
                        prices → data/stocks.json + data/stocks/
  fetch-crashes.mjs     fund prices at both ends of every BIST fall → crashes.json
  fetch-cpi.mjs         Turkish consumer prices → data/cpi.json
  fetch-logos.mjs       the mark beside a code → data/logos/
  archive-weights.mjs   keeps each filing period → data/weights/
  check-freshness.mjs   is the live site as new as its sources
  serve.mjs             local static server
  lib/tefas.mjs         TEFAS API client (retry, throttle, disk cache)
  lib/kap.mjs           KAP disclosure client (finds and downloads the filings)
  lib/pdf.mjs           PDF text extractor — positioned runs, no dependency
  lib/portfolio.mjs     reads a filing into holdings, and reconciles it
  lib/taxonomy.mjs      asset-class taxonomy + validated colour palette
  lib/jsonl.mjs         append-friendly JSONL storage

test/               node:test suites over core.js and analytics.js
```

### Running it

```bash
npm test              # 576 tests, no dependencies
npm run build:data    # all eight stages in order
npm run serve         # http://localhost:8080
```

The eight data stages must run in order — the falls need the benchmarks, the
sectors need the holdings, and analytics needs all of them. A cold `fetch-tefas`
takes ~30 minutes; with `.cache/` warm it is seconds.

`scripts/fetch-tefas.mjs --quick` fetches one month instead of twelve — useful
when working on the UI.

Holdings are refreshed separately, once a month rather than daily, because that
is how often the source is published. Each run also reads the month before, to
work out which positions grew, shrank or are new:

```bash
npm run fetch:holdings              # last month, every fund
node scripts/fetch-holdings.mjs --month 2026-07 --report   # coverage, writes nothing
node scripts/fetch-holdings.mjs --codes AK3,HVZ            # a couple of funds
node scripts/fetch-holdings.mjs --no-previous               # skip the comparison month
```

The first pass downloads about a thousand PDFs per month and KAP throttles hard —
measured at roughly 200 an hour — so expect hours, not minutes. Downloads are
cached, so a re-run only fetches what is new, and each fund is written the moment
both of its months are read: an interrupted run leaves a consistent partial state
rather than nothing. Funds are processed largest first, so the pages most people
open have their comparison within the first few minutes rather than the last.

---

## The TEFAS API

TEFAS moved to `tefas.gov.tr` on a Next.js stack; the old
`fundturkey.com.tr/api/DB/BindHistory*` endpoints are gone. The current API is
public and unauthenticated but undocumented. All methods are `POST` with a JSON
body and live under `https://www.tefas.gov.tr/api/funds/`:

| Method | Returns |
|---|---|
| `fonGnlBlgSiraliGetir` | price, shares, investor count, portfolio size |
| `dagilimSiraliGetirT` | portfolio allocation — ~55 percentage fields |
| `fonTurGetir` | umbrella fund categories (`sfonTuru` codes) |
| `fonGrupGetir` | fund groups |
| `fonGetir` | the full universe with fine-grained `fonTurAciklama` |
| `fonBilgiGetir` | per fund: category, peer rank, market share (1 request/fund) |

Every request must carry the full body shape even for unused filters; see
`requestBody()` in `scripts/lib/tefas.mjs`.

One endpoint lives elsewhere and answers with a **bare array** rather than the
`{resultList}` envelope:

```
POST /api/fund-returns/export
{
  format,       // excel | csv | pdf | json
  listingType,  // return | management | operatingExpense | size
  fundType,     // YAT | EMK | BYF
  locale,       // tr | en
  filters: {
    islem,          // 1 = traded on the platform, 0 = not, null = all
    calismaTipi,    // 1 when a date range is given, else 2
    kurucuKodu, fonTurKod, fonGrubu, fonTurAciklama, sfonTurKod,
    // listingType 'return' ONLY — omit these and every getiri* column is null:
    getiriOrani: '1',
    donemGetiri1a: '1', donemGetiri3a: '1', donemGetiri6a: '1',
    donemGetiriyb: '1', donemGetiri1y: '1', donemGetiri3y: '1', donemGetiri5y: '1'
  }
}
```

It is the only public source for three things that matter a lot:

- `listingType: 'return'` → **`riskDegeri`**, TEFAS's official risk value (1–7),
  plus 1m/3m/6m/YTD/1y/3y/5y returns. A risk value of 7 also means the fund may
  only be sold to qualified investors.
- `listingType: 'management'` → **`fonTopGiderKesoran`** (total expense ratio),
  `uygulananYu1Y` (applied management fee) and `fonIcTuzukYu1G` (prospectus cap).
- **Platform status** — whether the fund is actually buyable. The site decides this
  from a `tefasDurum` field (`befasDurum` for pension funds), but the export
  *strips* it: it is on the hidden-column list in `common-*.js`. Instead, query
  `filters.islem = 1` and take membership of the result. For YAT that partitions
  cleanly — 1052 traded + 1085 not = 2137 total, zero overlap.

Numbers there are Turkish-formatted strings — `"2,04"` means 2.04.

TEFAS's published returns are preferred over ones computed from the price series,
because they are what the site itself displays. They do differ: TEFAS reports
−13.37% for ILK over one year where our series gives −3.62%.

Things learned the hard way, all handled in the client:

- **One month per request.** Longer ranges are silently truncated, so date ranges
  are split into 28-day chunks.
- **Rate limiting is aggressive.** Concurrency 2 with adaptive backoff; a 429
  widens the global request spacing and it decays back after a clean streak.
- **Weekends and holidays** come back as `errorMessage: "Index 0 out of bounds…"`
  rather than an empty list. That is an empty result, not a failure.
- **The HTML site is behind F5 bot protection**, but the JSON API is not. Even a
  real headless browser gets "Request Rejected" on fund pages, so the API is the
  only viable route.
- **Chunk boundaries are anchored to a fixed epoch**, not to the requested range.
  Anchoring to "today" gave every chunk a new cache key when the trading date
  rolled over, so the cron re-fetched all ~200 requests daily instead of one.
- **Allocation percentages are leaf values.** When a breakdown is present the
  aggregate is null and vice versa, so the non-null fields of a row sum to ~100
  and can be added without double counting.
- **Repo can be negative** when a fund is borrowing. Bars show positive holdings
  only and disclose it; the breakdown table shows true signed values.

Responses are cached gzipped under `.cache/` (git-ignored), which makes re-runs
cheap and the job resumable.

---

## The KAP filings

TEFAS says a fund is 37% precious metals. It never says *which* metals, or which
shares make up the equity sleeve. That comes from the **Portföy Dağılım Raporu**,
the portfolio distribution report every fund files monthly with
[KAP](https://www.kap.org.tr), and it is the only public route to a fund's actual
positions.

KAP's *pages* are behind bot protection — a headless browser renders about 1.4KB
of chrome and nothing else. Its **JSON tier is not**, which is the same split
TEFAS has, and that is what `lib/kap.mjs` uses.

```
POST /tr/api/disclosure/funds/byCriteria   {fromDate, toDate}
  → every fund disclosure in the range; keep subject == "Portföy Dağılım Raporu"
GET  /tr/Bildirim/{disclosureIndex}
  → the Next.js flight payload carries attachments: [{objId, fileName}]
GET  /tr/api/file/download/{objId}
  → the PDF
```

Four things about this that are not obvious:

- The disclosure query **caps at 2000 rows and its `page` field does nothing** —
  asking for page 2 returns the identical set. So the filing window is walked day
  by day, and `subjectList` asks for this one subject only, which leaves the
  busiest day at 455 rows.
- The subject covers **weekly reports as well as monthly ones**, and since August
  2026 several hundred funds file only the weekly kind. `ruleType` tells them
  apart ("11. Ay", "49. Hafta"); `period` is the bare number either way. The
  month-end report wins where there is one.
- The file endpoint returns a **Java-serialised `byte[]`**, not a file: the
  0xACED stream magic comes first and `%PDF` starts a few bytes in.
- `attachmentCount` is in the listing, so the handful of filings with no PDF are
  skipped without spending a request on them.

Reports are filed between roughly the 3rd and the 10th of the following month.

### Reading the PDFs

`lib/pdf.mjs` is a small PDF text extractor — Flate streams, Type0 fonts, a
ToUnicode CMap per font — returning positioned text runs and leaving table
reconstruction to the caller. A library would have been the obvious move; this
project has no dependencies by design and the reports use a narrow slice of the
format.

Four bugs in it each produced *nothing* rather than something visibly wrong, so
all four are regression-tested:

1. **Pages were pooled** into one coordinate space, so rows that merely shared a
   y on different sheets merged — the fund-identity table ended up spliced
   through the holdings rows.
2. **Page order came from object numbering**, which is not page order. An ETF
   files a month of daily reports as one 114-page PDF, and its table landed under
   the wrong heading.
3. **Streams were assumed to be Flate.** Several filers store their ToUnicode
   CMaps uncompressed, and their fonts then decoded to raw glyph codes.
4. **The graphics matrix was ignored.** A whole class of filers draws the page
   through a vertical flip (`cm 0.75 0 0 -0.75 0 841.92`), which turns every page
   upside down: headings under their own tables, nothing parseable. Honouring the
   matrix took that group from 0 to 100% parsed.

Two encoding traps sit underneath: the fonts are **subsetted**, so glyph codes
are renumbered and Turkish never resolves without the CMap; and the codes are
**two bytes packed inside ordinary `(...)` literals**, so a byte-at-a-time read
puts a NUL between every glyph and yields `P o r t f ö y`.

### Reading the table

`lib/portfolio.mjs` turns a filing into holdings. The regulator fixes the
contents but not the typesetting, so filers use **two templates** and both are
supported — a wide landscape table for most of the market, and a narrow portrait
one with lettered asset-class sections. Numbers arrive as `1.234,56` or
`1,234.56` depending on the filer, so the convention is detected per document;
reading one as the other is silent and off by a factor of a thousand.

**The weight has to come from the FPD column, not from the value.** A report
prints three percentages per row: share of its group, share of the fund's
*portfolio* value (FPD), and share of the fund's *total* value (FTD). Only FPD is
a portfolio weight, and the difference is not cosmetic — a futures position or an
FX balance carries a market value but an FPD of zero. One sampled fund holds
8.8bn of futures notional against a 43bn portfolio; deriving weights from value
would have shown it owning a fifth more than it does.

### Trusting the result

Every group prints a subtotal directly beneath the rows that make it up, so a
parse that read the wrong column, dropped a row or double-counted one cannot add
up. That check is the whole safety net, and it separates two failures that look
identical from outside:

- **The parse is wrong** — subtotals do not reproduce. The fund is skipped, never
  published.
- **The report is wrong** — every subtotal reconciles but the overall total does
  not. One filer states a weight computed against a position's dollar nominal
  rather than its lira value, so its own percentages sum to 94.94%. Throwing that
  fund away over someone else's arithmetic would be the wrong call, so it
  publishes with the discrepancy recorded and shown on the page.

Some reports cannot be read at all and are skipped with a reason rather than
guessed at: a filer who submits a scan with no text layer, one Ghostscript
producer whose fonts carry no usable encoding, and options tables whose column
layout puts the value column beyond reach.

One more trap worth writing down, because it is invisible until it bites:
**JavaScript's `i` flag does not fold Turkish dotted İ onto i**. A pattern ending
in a literal `i` matched the mixed-case reports and silently missed every
upper-case one, which cost the net asset value across a whole template.

---

## Three jobs, three cadences, and a watchdog

The data is refreshed by GitHub Actions and committed as JSON. Not by one job:
the work divides on how often it can possibly change.

| Workflow | When | What |
|---|---|---|
| `prices.yml` | 06:30 and 11:15 UTC Mon–Sat, 16:30 Mon–Fri | NAVs, what each fund holds by asset class, benchmarks, the share index |
| `holdings.yml` | daily, 10:00 UTC | the KAP portfolio reports that are due — usually none |
| `crashes.yml` | Sundays | what every fund did through BIST's falls, and the consumer price index |
| `freshness.yml` | every 15 minutes | compares the live site with TEFAS and TradingView, and re-runs whichever job is behind |

The three that build data share one `concurrency` group, because each ends with a `build-analytics`
pass that rewrites `funds.json`. The group queues every waiting run
(`queue: max`); by default a second arrival cancels the first, and prices runs
were lost that way. The commit-and-push step is a composite action they all call.
When a push is rejected it puts this run's files onto the new tip rather than
rebasing, because generated files have no meaningful line-by-line merge.

### Why the daily job is minutes and not most of an hour

**Every response is cached by the date range it covers, and a past range never
changes.** The year of history is fetched in fixed windows, so of 106 allocation
requests exactly one is new on any given day.

None of which helped, because `.cache/` is git-ignored and nothing restored it
between runs. Every night the runner started cold and re-fetched a year to learn
one day: 32 minutes for TEFAS and 8 more for the falls, which the crash script's
own comment describes as "only ever fetched once". Restoring the cache before the
run and saving it after is the whole fix; the save is a step of its own, so a run
that fails still keeps what it fetched. KAP's PDFs are excluded from it — they are 1.3GB, and the holdings job
is built not to want them.

### Why the falls are weekly

A fall that has already happened does not change. A new episode appears only when
BIST drops far enough for `crashEpisodes()` to cut one out of the benchmark
series, which happens a few times a year. Measuring it nightly was eight minutes
a day spent re-learning the same past.

### Why the holdings job can run daily at all

A KAP portfolio report is monthly, and the deadline is the tenth of the following
month. Asking a thousand funds for a PDF and parsing each one takes hours against KAP's
throttle, which is why this used to be run by hand.

It is not run by hand any more, because **a fund is only asked for a report when
it could plausibly have a new one**:

- the disclosure being listed is one we already hold → skip, nothing has changed
- it was filed less than 28 days ago → skip, the next one is not due

The state is the filing itself — every `data/holdings/CODE.json` already records
its `publishedAt` and `disclosure` — rather than a ledger kept beside it that
could go stale and disagree with what the site is serving.

So on most days the job asks for nothing and finishes in seconds. In the first
days of a month, when the previous month's reports are actually being filed, it
picks each one up the day it appears and then leaves that fund alone for four
weeks. A fund that re-files inside its four weeks is still caught, because a
disclosure we have never seen is never skipped.

## Data model

History is **cumulative and append-only**. The fetch window slides forward, but
nothing already on disk is dropped, and files are newline-delimited and sorted by
date — so a daily run appends a line or two per fund and the git delta stays
proportional to what changed rather than to the file size.

`data/history/AAK.jsonl`:

```json
{"d":"2026-08-13","p":3.4589,"iv":4468,"sz":2111110055.37}
{"d":"2026-08-14","p":3.4617,"iv":4468,"sz":2113904811.02,"a":{"hs":79.76,"tr":13.08}}
```

`p` price · `iv` investors · `sz` portfolio size · `a` allocation (weekly
snapshots only, raw TEFAS field codes). Shares outstanding is deliberately not
stored — it is exactly `sz / p`.

`data/stocks/ASELS.jsonl` is the same shape for a share:

```json
{"d":"2026-08-19","p":381.25,"v":27561732}
{"d":"2026-08-20","p":402.25,"v":26923899}
```

`p` is the **adjusted** close and `v` the volume in shares. Same window as the
funds, same merge-don't-overwrite rule: a day the source stops returning is still
a day that happened.

The compact rows in `data/stocks.json` date their two feeds independently:
`qd` is the Europe/Istanbul session date of TradingView's `p`/`ch`, and `hd` is
the newest Yahoo record in that stock's JSONL history. Top-level
`latestQuoteDate` and `latestHistoryDate` are descriptive maxima only; freshness
is checked per row. The old `latestDate` remains as a compatibility alias for
`latestHistoryDate` (explicitly tagged by `latestDateSource: "yahoo-history"`)
and must not be used to date a TradingView quote.

### Benchmarks

Sourced from Yahoo Finance: `XU100.IS`, `XU030.IS`, `USDTRY=X`, `EURTRY=X`,
`GC=F`. Gram gold in TRY is derived (`goldusd / 31.1035 × usdtry`).

Five years of it, rather than the two the charts need: [crash
protection](#crash-protection) cuts the index into its falls, and it can only
find the fall of March 2025 if it can also see the peaks either side of it.

The deposit benchmark (`mmf`) is **derived, not quoted**: TCMB publishes
weighted-average deposit rates only through EVDS, which needs an API key. Instead
it chains the size-weighted daily return of the TRY money-market funds on TEFAS,
leaving out any return more than a point from that day's median.
Those funds hold deposits and repo, so the series tracks realised deposit yield
net of fund fees — and unlike a headline rate, it is something you can actually
buy.

---

## Asset-class colours

The eight asset groups use a **CVD-validated categorical palette in a fixed
order**. Eight is a hard cap, not a coincidence — it is how many hues stay
distinguishable under colour-vision deficiency. Adjacent-pair separation is
ΔE 9.1 (light) and 8.4 (dark) against this site's surfaces.

Reordering or extending `GROUPS` in `scripts/lib/taxonomy.mjs` invalidates that,
so re-run the validator if you touch it. The 55 raw TEFAS fields still appear
individually in the fund detail table; the groups only govern colour and the
coarse exposure filters.

Two related rules the UI holds to: the ink-blue accent exists precisely because red
and green are reserved for gains and losses, and every return value pairs its
colour with an arrow glyph so colour is never the only carrier of meaning.

---

## Quality scoring

Only **201 of 1,891 funds (10.6%) beat cash** over the past year, after tax. The
median equity fund returned 5.3% and the median bond fund 21.4%, against 44.6%
for money-market funds. Any ranking that does not put that hurdle front and
centre would be flattering nonsense, so the money market is the benchmark
everything is measured against.

Funds are ranked on **after-tax excess return over cash, per unit of volatility**
— one defensible number rather than a blended score with invented weights.
Everything else is an explicit flag you can read and disagree with: beats cash,
beats peers, contained drawdown, short history, small fund.

Two rules keep that comparison honest, and both started as bugs:

- **The hurdle matches the horizon.** `meta.cashReturns` holds a money-market
  return per window — 2.80% over a month, 8.73% over three, 44.64% over a year.
  Subtracting the annual figure from a three-month fund return is a 36-point
  error on every row, so `cashReturnFor` returns null rather than substitute the
  wrong window, and the ranking blanks instead of lying.
- **The gap is in percentage points, not per cent.** A fund on 52% against a
  benchmark on 48% did not beat it "by 4%". `fmtPoints` spells out the unit, and
  a test asserts the output never contains a percent sign.

The horizon control drives all of it at once: the return column, the hurdle, the
ranking and the sort. `HORIZONS` in `core.js` is the only list of windows, and a
test asserts each one has a label, a sort string and a matching sort accessor.

### Three and five years, from a shorter price series

Seven windows are offered, and the last two do not come from our own data. The
history on disk starts in August 2025, so `returnForHorizon` refuses a three-year
question asked of it — but TEFAS publishes 3y and 5y returns per fund, and those
were already sitting in `funds.json` unused.

They are reported for **1,215 and 671 funds** of 2,016; TEFAS returns null for
the rest, and that null is the honest signal that a fund was not there for the
window. Those funds show nothing, sort last rather than at zero, and are not
ranked at all — `scoreFund` returns null rather than invent an excess.

The hurdle needed a second source. The money-market index the shorter windows use
is chained from the same short history, so it cannot reach three years. For
the long windows the hurdle is instead the **median published return of the
money-market funds themselves** — 253.1% over three years across 46 of them,
457.4% over five across 36.

That is a different measurement of the same quantity, not one window's figure
standing in for another's, which is the line `cashReturnFor` holds. It is only
reasonable because the two agree where they overlap:

| | m1 | m3 | m6 | ytd | y1 |
|---|---|---|---|---|---|
| size-weighted index | 2.80 | 8.73 | 19.60 | 44.34 | 44.64 |
| median of published | 2.99 | 9.10 | 19.92 | 43.89 | 44.46 |

At most 0.45 points apart, and on neither side consistently. `meta.cashBasis` records
which source each window used and over how many funds, and the preferences panel
says so on screen rather than leaving the reader to assume one method throughout.

Below ten money-market funds a median is not a hurdle worth quoting, and the
window simply has none.

One thing the long windows do **not** buy: a longer chart. The price series
starts in August 2025, so a five-year *return* is available and a five-year *line* is
not.

Peers are derived from **what a fund actually holds**, not TEFAS's umbrella
category, which files a gold fund and a leveraged equity fund under the same
label. Eight peer groups, each with its own median.

Withholding rates are **configurable defaults, not advice**. Turkish rates differ
by fund type and holding period and have been amended repeatedly; the UI labels
them as assumptions and lets you override them.

### Leverage

**11 of 2,014 funds hold more than they own**, none of them past 2× and the
largest at 1.86×. There is a filter for them and a chip on the fund page carrying the
multiple, because leverage multiplies the losses as well as the gains and a saver
comparing returns deserves to know which ones came geared.

It reads off TEFAS's own composition. Asset-class weights are published against
net asset value and sum to 100, so a fund that borrows reports the borrowing as a
**negative class** — almost always cash, where repo sits — and its positive
classes then add up to more than 100. Summing the positive side is the gross
exposure.

Two things about that choice:

- **TEFAS rather than the KAP filings**, even though the filings are richer. The
  composition covers 2,014 of the 2,016 funds instead of the 979 whose filing
  could be read, and a filing lists gross buys and sells rather than a netted position —
  summing its positive weights counts a share bought and sold twice, reading one
  fund as 389% gross against 106% here.
- **Derivative leverage is not in the figure**, and the tooltip says so. A futures
  position's weight is stated against the portfolio's value rather than the
  contract's size, so a fund can run large index exposure through VİOP and still
  report 1.0×. The cash posted as margin does show — TEFAS puts
  26 funds at more than half their portfolio in futures collateral —
  which is a signal but not a multiple, and inferring one from a margin rate would
  be guessing.

The threshold is 1.05×, not 1.0: weights are published to two decimals and a fund
can round its way past 100% without having borrowed anything.

## Crash protection

Every return on this site is measured over a window the market spent mostly
rising. That flatters everyone. This measures the other thing: **what happened to
your money the last ten times BIST fell**.

`#/dusus` carries it, there is a filter and a sort on the main list, and every
fund page shows its own record fall by fall.

### Finding the falls

`crashEpisodes()` in [analytics.js](analytics.js) cuts the BIST 100 series into
declines of **10% or more, from a local high to the low that follows it**, over
the last three years. Ten of them:

| From | To | Days | BIST 100 | Money market | Funds priced |
|---|---|---|---|---|---|
| 22 Jul 2024 | 26 Aug 2024 | 35 | −14.4% | +4.8% | 1,394 |
| 2 Sep 2024 | 5 Nov 2024 | 64 | −14.8% | +8.8% | 1,432 |
| 17 Mar 2025 | 21 Mar 2025 | 4 | −16.7% | +0.6% | 1,595 |
| 26 Aug 2025 | 12 Sep 2025 | 17 | −10.0% | +2.1% | 1,781 |
| 22 Sep 2025 | 17 Oct 2025 | 25 | −11.0% | +3.0% | 1,801 |
| 16 Feb 2026 | 30 Mar 2026 | 42 | −12.0% | +4.2% | 1,927 |
| 11 May 2026 | 21 May 2026 | 10 | −13.0% | +1.0% | 1,956 |
| 18 Jun 2026 | 30 Jul 2026 | 42 | −10.4% | +4.6% | 1,972 |
| 28 Aug 2026 | 30 Oct 2026 | 63 | −26.5% | +6.3% | 1,947 |
| 13 Nov 2026 | 25 Nov 2026 | 12 | −10.0% | +0.9% | 1,841 |

This is **not** the textbook drawdown, which runs from a peak until that peak is
regained. That definition merges separate crashes into one long underwater
stretch: BIST's July 2024 high was not reclaimed until August 2025, which
swallows the March 2025 crash — 17% in four days — whole. Here a fall ends when the index rebounds 5% off its
low, and the next high is measured from there.

Three years rather than five because coverage is what limits it: 1,215 of 2,016
funds have three years of history and only 671 have five, so a longer window
would score most funds on the recent falls anyway while making the few old funds'
figures incomparable with everyone else's.

### Measuring the funds

A fund's return over a fall needs two prices, not a daily series, so
[fetch-crashes.mjs](scripts/fetch-crashes.mjs) asks TEFAS for the NAV at the two
ends of each one — around 40 small requests, cached by date, so a past fall is
only ever fetched once. That is what keeps `data/history/` at twelve months while
the falls reach back three years.

**Prices are read one business day after the market date**, on both ends, because
that is how TEFAS dates a NAV. Measured on four BIST 30 index trackers over five
falls: aligning on the date itself puts them 3.5 points off the index on average,
aligning on the next print 0.9.

### What the number means

**`spared` is the share of the fall the fund's holders were spared**, and the
whole scale is readable: 100 means they came through no worse off than if the
money had sat in a money-market fund, 0 means they took the index's hit in full,
above 100 means the fund made money the market did not, below 0 means it fell
further. The eight BIST 30 index trackers that lived through all ten land at 1, 2,
2, 3, 4, 5, 6 and 8 — which is the calibration check, since tracking the index is exactly what avoiding none of its
fall looks like.

Two choices carry the measure.

- **Both sides are net of the money market**, and in Turkey that is not a
  refinement. These windows run up to two months and deposit rates alone add
  several per cent over one, so on raw returns a fund holding nothing but repo
  reads as having defended the portfolio brilliantly. İş Portföy's money-market
  fund scores 126 on raw returns and exactly 100 once the rate is off — and 100
  is the right answer, because holding a money-market fund is precisely what it
  did. Each fall carries its own rate: the median of what TRY money-market
  funds returned between the same two prices, since the `mmf` series in
  `benchmarks.jsonl` only spans the year of daily history the site publishes.
- **The headline is the median fall, not the compounded one.** Compounding lets a
  single extraordinary window carry the score. AES, an oil fund, gained
  130% across the ten falls taken together, which divided into the index's loss
  reads as 172 — a fund that looks like it defended superbly. Two of the ten did
  that, +54% and +32%; it fell in three others, and its median fall is 103. The
  median says what a fund usually does when the market falls.

Two things it does not say, both of which the page states rather than buries:

- It **rewards not being in the market almost as much as it rewards defending
  well**. A money-market fund scores exactly 100 every time, because it does. Three
  quarters of the funds at 100 or above are cash and conservative funds, and they
  should be.
- A median says **nothing about the worst case**. A fund can sit at 134 and still
  have lost 96% in a single fall — Atlas Portföy Serbest does — so the worst fall
  is returned beside the score and shown in the same row, everywhere.

### Two ways the data lies, and what is done about it

- **Unit-price restatements.** A fund occasionally multiplies its unit price by
  some factor and divides the units by the same one, leaving holders with exactly
  what they had. TEFAS publishes the new price with no marker, so the two prices
  either side read as a return of +8,229% — NEO Portföy İkinci, ₺1.20 to ₺116.87
  overnight in September 2025 — or of −99%. The units outstanding give it away: a
  return does not move them, flows do not move them opposite to the price, and
  only a restatement moves both by a large factor in opposite directions. Seven
  found and dropped.
- **Funds too small to have a price.** Under about ₺5m a unit price is not a
  market price — one subscription moves it. Pardus Dokuzuncu held ₺3.3m in July
  2024, reported its units as 9.5m, 1.5m, 3.3m and 265k on four consecutive days,
  and came out of that window with a "return" of +672%. Every remaining figure
  above +200% in three years of falls was one of these; the floor costs 436 of
  16,839 measurements and none survive it.

### Coverage

**1,974 of 2,016 funds are measured**, 99.5% of the industry's money, and 1,242
of them lived through all ten falls. The median fund was spared 85% of the fall;
321 came through without losing value at all, which is what the "held their value
through the falls" filter selects — the threshold is 100 because that is exactly
where the fund's own return crosses zero, not a taste dressed up as a number.

A fund needs **two** falls to get a figure. One is an anecdote.

## Themes and dividends

Two questions off the same fact — what line of business a share is in, and what
it paid — so they share one fetch and one pass over the holdings.

| | Where |
|---|---|
| **Theme** | a filter on the main list, plus a share threshold, and a breakdown on every fund page |
| **Dividend** | a yield floor in the preferences, a sort, and the same fund-page panel |

Neither is derivable from TEFAS. It publishes asset-*class* weights and, checked
field by field across all three of its exports, **no distribution column at all**
— only returns, risk and fees. Both figures therefore come from the individual
positions in the KAP filings, and exist only for the funds whose filing could be
read.

### Where the classification comes from

[fetch-sectors.mjs](scripts/fetch-sectors.mjs) asks TradingView's scanner — the
same feed [quotes.js](quotes.js) already prices these shares from — for the
sector, the industry and the trailing dividend yield of every listing. One
request covers the whole Turkish market; the foreign names are asked for by
ticker, read out of the filings. 1,497 listings, 62KB, and the browser never
downloads it.

**The grouping into themes is ours.** 130 industries are mapped for what Turkish
funds hold and a filter with 130 entries is not a filter, so
[taxonomy.mjs](scripts/lib/taxonomy.mjs) maps them onto nineteen. Every industry
belongs to exactly one theme — overlapping themes would let a fund's exposures
add up past its own equity sleeve, and "40% banks, 55% finance" invites the
reader to add them. `banks` sits apart from `finance` because Turkish funds are
sold on that distinction and the exchange runs bank indices.

**Two tickers are overridden by hand**, and the list is deliberately two long:
Otokar builds the Cobra armoured vehicle and Katmerciler builds armoured and
riot-control vehicles, and both are filed under road transport. Somebody
filtering for savunma sanayi and not finding Otokar would conclude the filter is
broken. Every other assignment is the exchange's own.

**Exchange-traded funds carry no theme.** An ETF is not a company; there are 190
distinct ones in the holdings, and guessing which is which would be curation
dressed as data. Three quarters of that money is in precious-metal ETFs — GMSTR,
GLD, ISGLK, SLV — which the asset-class composition already shows as metals.

97.3% of the share weight in a readable filing resolves to a theme.

### What the numbers mean

Theme weights are shares of the **whole fund**, not of its equity sleeve, so they
read against the composition bar and against each other. A levered fund's themes
can add past 100, which is correct: it holds more equity than it owns.

`dy` is the **dividend income of the portfolio** — each holding's trailing yield
times what the fund has in it. Two things it is not:

- It is **not a payment to you.** Turkish funds accumulate; the dividend lands in
  the unit price. The fund page says so where the number is.
- It is **not the yield of the shares.** A fund that is 30% equity in companies
  yielding 5% shows 1.5%, because that is what the fund earns.

The reference beside it is BIST 100's own cap-weighted yield, **2.24%**, and it
is offered as one of the filter's steps because "more than the market pays" is
the only threshold here that is not somebody's taste.

### Does it work

Neither measure ever looks at a fund's name, so the funds that name themselves
after a theme are the test:

| Fund | Named | Measured |
|---|---|---|
| IJC | İş Portföy **Yarı İletken** Teknolojileri | 65.5% semiconductors — top of the list |
| IEV | İş Portföy **Havacılık ve Savunma** Teknolojileri | 79.4% defence — top of the list |
| SSS | Yapı Kredi **Savunma Sanayii** Şirketleri Endeksi | 26.7% defence |
| YLY | Yapı Kredi **Kar Payı Ödeyen** Hisse Senedi | 6.72% yield — second on the list |
| PTO | Pardus **Temettü Ödeyen** Şirketler | 4.41% yield — seventh |

Twelve of the thirteen dividend-named funds whose filing can be read are in the
top sixth of the 542 by yield.

The share threshold matters and the control exposes it: **defence at 10% returns
58 funds**, seven of them BIST 30 trackers — ASELS is around a seventh of that
index, so they hold it whether they meant to or not. At 50% it returns one, and that one
has "Havacılık ve Savunma" in its name.

### Coverage, which is the real limit

**464 funds get themes and 542 get a dividend figure**, out of 979 filings and
2,016 funds. The gap is not shyness about the data — it is that 1,037 funds have
no readable filing, and many of the 979 that do are bond and money-market funds
with no shares to classify. 16 more are dropped by the same reconciliation gate
the live estimate uses: their weights parse into totals of millions of per cent,
and a theme weight taken off one of those is a percentage of nothing.

Both filters therefore answer over a subset, and the controls say so rather than
implying the rest hold nothing.

## Prediction

TEFAS publishes a fund's NAV one business day after the market it reflects — so
on any given day the benchmark closes are already known and the fund's price is
not. That gap is the prediction, and it needs no live data.

Each fund's daily returns are regressed (ridge) on BIST 100, gram gold, USD/TRY
and the cash index; the betas, R² and residual σ are stored at build time. The
browser applies them to the moves the fund has not yet priced in.

Estimates are **withheld below R² 0.5** and the explainability figure is always
shown. A BIST-30 index fund fits at R² 0.973 with beta 0.99; a hedge fund fits at
0.07 and gets no estimate rather than a confident-looking guess.

Two bugs here would have silently ruined the feature, and both are now
regression-tested: an *absolute* ridge penalty swamped daily-return-scale data
and collapsed every coefficient to zero, and naive date alignment gave a gold
fund a negative gold beta because TEFAS dates its NAV a day after the market.

## The main page

Masthead (nav + search, `/` to focus) → market tape → a short rail of funds
taking in money → toolbar → table. The first fund row sits at y≈382 rather than
y≈860, because the industry total, its composition bar and the whole filter block
are no longer in front of it.

**BIST 100, the dollar, the euro and gram gold are live**, polled every 60 seconds
from [Truncgil](https://finans.truncgil.com), which is the one host that both
serves these instruments and sends `Access-Control-Allow-Origin: *`. Yahoo and
TEFAS refuse cross-origin requests, which is why the *history* still comes from
the cron.

This is the only third party the page calls at runtime, and the rule is that the
page is no worse off when it fails: a timeout, an outage or a blocked request
falls back to the committed closes, and the stamp downgrades from "Canlı · 22:00"
to the close date. A figure is never labelled live unless it came from a response
in that session.

The money-market index on the tape is deliberately *not* live and cannot be — it
is derived from TEFAS fund NAVs, which are daily and a day behind. It rides the
tape anyway, marked *ölçüt*: it is not a market, it is the thing that beat nine
tenths of the funds in the table.

Filters live behind a button, but their **state does not** — every active filter
is a named, removable chip in the toolbar with a count on the button, so a
narrowed list can never be mistaken for the full universe.

## The dashboard

`#/` is no longer the fund list. The list is where you go to **look for** a fund;
the dashboard is where you go to see what the ones you already care about are
doing. The list moved to `#/fonlar` with everything it had.

Each pane answers one question:

| | |
|---|---|
| **Money in this week** | the seven-day net flow ranking, in either direction |
| **What you follow** | a month of each starred fund, one chart per fund |
| **Your funds** | the same funds as rows, over the money-market hurdle |
| **Since you last looked** | what your funds did since your last visit, and which funds are new |
| **Themes today** | what each line of business did, weighted by market value |
| **Movers today** | the best and worst of the BIST 100 |
| **Trending** | the sectors and shares that have been going up over the past week |

The last three are the ones a fund page cannot answer, because each needs more
than one company at a time.

It carries **no page heading and no standing prose**. A title reading
"Dashboard" over a paragraph explaining what a dashboard is spends the top third
of the screen telling you what you can already see; what a column means lives in
its tooltip instead. For the same reason the page runs **full bleed** — a
three-pane layout and an eleven-column table both want the screen, not a 1440px
column with a hand's width of background either side of it.

### Two figures, side by side

Every row carries the same pair, and they are adjacent on purpose:

- **Last price** — the most recent change TEFAS published. It runs one business
  day behind the market it reflects, so today is not in it.
- **Live** — what the fund's actual holdings have done since, from share prices
  delayed 15 minutes. The same number the fund page shows, computed the same way,
  with the same gates: no figure when the filing could not be read, when under
  10% of the portfolio can be priced, or when the weights do not reconcile.

The second is an estimate of the move the first has not caught up with yet. That
is the whole reason the dashboard exists, and it is why a fund with no readable
filing shows "—" rather than a zero.

**One market scan covers the whole page.** Borsa İstanbul comes back whole in a
single request, so the cost of another row is one holdings file, not another
round trip to the exchange. Holdings and price history are both cached for the
session, so going to a fund and back costs nothing.

### The seven-day window

`fl7` and `iv7` are new alongside the thirty-day figures, because on a page you
open daily the monthly number barely moves. Same measure as the popular page:
**money in, not growth in size** — a fund that grew because its price rose took
nothing in. Same floor too, funds traded on TEFAS at risk 4 and above, without
which the ranking is money-market funds all the way down.

One subtlety the test pins down: the window runs back from **the fund's own last
print**, not from today. Every fund in the ranking prints daily and ends on the
same date, so they stay comparable — but the figure is not "the last seven days"
in the calendar sense, and nothing should assume it is.

### The charts

**One chart per fund, not one chart with every fund on it.** A shared axis asks
two things of you before it says anything: every line has to be rebased to 100,
since a ₺8,600 unit and a ₺1.05 one cannot share a scale, and then six colours
have to be held in your head to know which line is whose. Six small charts, each
over its own price under its own code, ask for neither.

Each tile carries the fund's code, its name, the change across the window, and
the window's two ends under the line. It is scaled to its own window rather than
to zero — a fund that moved 2% would otherwise draw a flat line — and takes its
colour from the direction it went, so the line and the wash under it are red or
green together.

The dates are not decoration. A fund younger than the window draws whatever
history it has, and without them **a six-week-old fund looks like a fund that
went nowhere for a year**. They switch from days to months as the window grows,
because "17 Ağu … 17 Ağu" over a year reads as a single day.

### Money in, and money out

One rail with a direction toggle rather than two panes. Arriving and leaving are
the same question asked twice, and a reader comparing them wants both in the
same place at the same size. Prices for both directions are fetched together, so
switching does not go back to the exchange.

The risk floor that already governs this rail is doing real work here: money-market
funds hold the bulk of the industry's cash and therefore dominate both ends of
any weekly flow ranking — ₺14.1bn left one of them in a week — which says
something about the treasury and nothing about the fund.

### Against the money market

The hurdle sits at the top of the funds you actually hold, because that is the
one place on the site where "did this beat doing nothing" is a question about
your own money.

The **median**, not the average. One fund up 600% would otherwise report a
portfolio comfortably ahead of cash when most of it was behind, so the count of
how many actually clear the hurdle sits under it. The gap is in **points**,
because it is the difference between two percentages.

It is equal-weighted and has to be: the site knows which funds you follow, not
how much of each you hold. That is why it says "median of your funds" rather
than "your return", which would be a number nobody could act on.

### Themes today, and the movers

Both come out of the scan the dashboard **already makes** — it asks the scanner
for the whole exchange to price the rails — so this row costs no network at all.
What the browser was missing was only which ticker belongs to what, and that now
travels in `meta.json`: 611 companies with their weight inside a theme, and the
100 index members. Together about 4KB gzipped, against the 950KB of
`stocks.json` it saves the home page from fetching.

A theme's move is **weighted by market value**, not averaged. An equal-weighted
"banks" figure lets the smallest listed bank move the number as far as the
largest. Weights are renormalised over the members that actually have a quote, so
a suspended share shrinks the theme rather than dragging it toward zero, and a
theme with less than half of itself priced reports nothing.

Worth knowing when reading it: some themes are one company. ASELS is 97% of
defence by market value, so "defence today" is very nearly "ASELS today" — which
is true of the sector itself, not an artefact of the measure.

### Trending, which is the week rather than the day

The three panels above it are about today, which is what a live quote can
answer. A week is not: it needs a price from a week ago for every listing on the
exchange. So it is computed once a day into `meta.json` — about 1.5KB in a file
the page already loads — and draws before the first quote arrives.

**A sector is cap-weighted; a share is itself**, and the two fail in opposite
directions. No single listing can carry a sector, which is why that half needs
no filter beyond a three-member floor: cap-weighting a group of two makes the
bigger of them the whole answer. The share half has the opposite problem, the
same one the movers list has — the biggest movers on the exchange are always its
smallest listings.

So the share half runs over **the half of the exchange that trades at least as
much as the typical listed company**, by average daily turnover. A median rather
than a number somebody picked: it moves with the exchange, and what it excludes
is the half that could not absorb an order rather than the half below an
arbitrary line. Today it sits at ₺22m a day, keeps 309 of 618 companies, and
drops a listing up 37% on a turnover of ₺1m a day.

**Only what is actually up.** Over a week the whole market fell, the least bad
company is not trending, and a green heading over a red list would be the panel
lying about its own subject.

Three of today's eight carry the **[speculative-board](#speculative-boards)
mark**, and that is the point of carrying it through. A list of what is running
is exactly where a name that is running for the wrong reasons turns up, and a
site that flags RTALB on its own page and then prints it here unmarked would be
contradicting itself.

The movers list is deliberately **confined to the BIST 100**. The biggest movers
on the whole exchange are always its smallest listings, hitting their price limit
on a few thousand lira of trade, and a home page that leads with those is
reporting noise as news.

The tiles are coloured by the same `moveColor()` the market map uses, but with a
lower ceiling on the mix. A map tile labels itself with a ticker; a theme tile
carries the theme's name, and at the map's full saturation the worst tile
measured **4.17:1** against the page's ink in the dark theme — under the 4.5:1
that text this size needs. At the lower ceiling both themes clear it at better
than 6.7:1 and the colour still runs a full gradient.

### Each tile, its own window

A share and a fund are not asking the same question, so they do not open on the
same window:

| | opens on | shows |
|---|---|---|
| **a share** | today | the session so far, and the live price |
| **a fund** | the month | daily NAVs, which is all a fund has |

A fund's price is published once a night; there is no such thing as a fund's
afternoon. Every tile carries its own picker between the two ends of its window,
and the choice is remembered per code.

**The intraday line comes from a feed with no history.** TradingView's scanner
will not give you a series, but it will tell you what a share has done over the
last 1, 5, 15, 30, 60, 120 and 240 minutes — and a price now with a change over
the last N minutes *is* the price N minutes ago. Chained, those seven numbers
plus the opening price are a real path through the session, from the same request
that prices fund holdings. Four hours is the feed's limit (300, 360, 480 and 720
all come back null), so on a long session the morning between the open and the
earliest step is the straight line it is.

Yahoo's chart endpoint would have given proper minute bars and is what the build
uses for daily history — but it sends no CORS headers, so the browser cannot ask
it. Everything intraday here comes from the one feed that answers a browser.

The previous close is left off the line even though the arithmetic needs it: a
line that starts at yesterday draws the overnight gap as though it were a trade
and flattens the session beside it. The figure above the chart is the day's
change, measured against that close, so nothing is lost.

The windows on offer are the fund chart's — 1 month, 3, 6, a year — plus a day
for shares, and minus its "all", since the history files are little more than a year long and it
would nearly be the 1Y option under a second name. Changing one is a redraw and not a
fetch; the daily histories are already in hand.

The grid is **sized against the pane, not the window** — a container query, since
this pane sits between two fixed rails and its width and the viewport's are not
the same question. At a 1250px viewport the screen is wide and this pane is
458px, which is two tiles with a readable name on them, not three.

With nothing starred the pane borrows the week's inflows and says so in its one
surviving line of prose. `renderChart` — the fund page's big chart — stays
series-agnostic and knows nothing about funds, which is what shares will need
later.

## Shares

Borsa İstanbul, 624 companies, read the other way through the same filings.

Any share page can tell you what ASELS costs. **What none of them can tell you is
that 205 Turkish funds hold it, that between them they own 0.63% of the company,
and that of the 196 who filed a comparable position last month 63 added to it and
65 trimmed it.**
That takes every fund's KAP filing at once, which is the one thing this project
already has. So the ownership half comes from us, and the rest comes from the
same feeds the fund side already uses.

| | |
|---|---|
| **figures** | TradingView's scanner — the same feed `quotes.js` prices holdings from and `fetch-sectors.mjs` reads industries from. One request, ninety columns, the whole exchange |
| **history** | Yahoo Finance's chart endpoint, one request per share, a year of daily closes |
| **live price** | the 15-minute delayed scan, the same one a fund page prices its holdings with — so a share's move on its own page can never disagree with its move inside a fund |
| **statements** | the same scanner request — eight years of quarters and twenty of years, written per company to `data/stocks/<CODE>.fin.json`, 4KB apiece |
| **ownership** | `data/holdings/*.json` — the 770 filings that reconcile and are at most 80 days old, aggregated by ticker |

### Prices are adjusted, and the file says so

Turkish companies issue bonus shares constantly. A raw close series reads a 1:10
bonus issue as a **90% crash**, so what is stored is Yahoo's adjusted close:
the same number as the raw one on the last day, and the only one that survives a
split. Yahoo misses some of them, so a one-day jump the exchange's price limits
do not allow is checked against TradingView's own return and rescaled. `data/stocks.json` carries `priceBasis: "adjusted"` rather than leaving
the reader to assume. It makes the series a total-return one, which is also what
the fund NAVs on the other side of the chart are.

Yahoo responses use separate pre-close and post-close cache generations in
Europe/Istanbul. A post-close response is cached only if it
contains the session TradingView stamped for that symbol. On weekends and
exchange holidays that stamp—not the calendar—is the target date.

### Who owns it

The panel that leads a share page, because it is the one nobody else can draw:

- **how many funds** hold it, and **what they hold between them** in lira
- **how much of the company** that is. `pctShares` divides share counts from the
  filings by the count on the exchange's listing; `pctCap` prices those same
  shares today and divides by market value. A bonus issue after a fund's latest
  filing understates both until it files again.
- **which way they moved it**: how many funds added and how many trimmed since
  the previous filing, out of the ones that filed a comparable position.
- the **twelve largest holders**, each with its weight and its move in points,
  linking back to the fund.

**The movement is a count and never a sum of lira.** Pricing each weight change
at the fund's current size is arithmetic anyone can do, and it produces nonsense:
one fund's previous ASELS weight of 22.69% against today's 0.14% valued the sale
at ₺63bn, more than the company is worth. A weight from a filing a month old
cannot be multiplied by a portfolio value from today. Counting how many funds
went each way is robust to exactly the errors that break the product.

Three data traps sit under that panel, and all three are handled where they
happen rather than papered over in the display:

1. **A filing said last month's ASELS weight was 2,070,000%.** A position cannot
   move further than the whole portfolio it sits in, so a move past 100 points is
   read as a filing error: the fund still counts as a holder, it just casts no
   vote on direction. Unguarded, that one row moved the exchange's estimated flow
   by ₺1.3 trillion.
2. **A blank previous weight is not a new position.** Three quarters of filings
   carry one; the rest leave the column empty. Reading empty as "opened this
   month" would have every share on the exchange being bought by everybody, so
   `compared` counts the ones that can actually be compared and the page says so.
3. **The same holding is filed under an ISIN on one line and a ticker on the
   next.** Weights and lira are summed across a split position; the previous
   weight is *taken*, not summed, because the field already holds the position's
   total — summing double-counted it.

### The statements

Eight years of quarters and twenty years of years, per company, for **no extra
request**. TradingView's scanner takes a `_h` suffix on its fundamental columns
and answers with the whole history as an array — so the same one call that
already prices the exchange now also returns revenue, gross profit, EBITDA, net
income, earnings per share, free cash flow, capital spending, total assets and
total debt, quarter by quarter, for 606 of the 648 listings.

The panel is one set of controls over one dataset: pick **quarterly, trailing
twelve months or annual**, pick a line, and the chart, the three figures under it
and the eight-column table beneath all move together. A chart panel and a table
panel with separate controls could disagree with each other, and would.

**Bars, not a line.** A price is continuous — it had a value at every moment
between two points, so joining them says something true. A quarter's revenue is
one number for a three-month block, and a slope drawn between two of them claims
the company earned its way smoothly from one to the other. The zero line sits
wherever zero falls rather than at the foot of the box, so a quarter of negative
free cash flow hangs below it and reads as one.

**Trailing twelve months is one click, and worth it.** Ford Otosan's fourth
quarter is always its biggest; the shape of the quarterly bars says more about
the calendar than about the company. Four consecutive quarters added together
removes the season. The first three periods have nothing behind them and are
**null, not partial sums**.

### The arrays have no dates on them

This is the part that had to be got right, because everything else on the panel
hangs off it. The scanner returns `total_revenue_fq_h` as thirty-two bare
numbers, newest first, with no periods attached. Its own `fiscal_period_current`
field is not usable: it disagrees with the last reported quarter for **36 of the
105** Borsa İstanbul companies that carry both.

So the anchor is `fiscal_period_end_fq` — the actual end date of the last filed
quarter — walked back three months at a time. Two things make that non-trivial:

- **Not every Turkish company closes its books in December.** Beşiktaş ends its
  year on 31 May, Mavi and Kayseri Şeker in April. Three months back from 31 May
  is 28 February, and a naive date subtraction lands on 3 March — dating every
  one of their quarters to the wrong period.
- **The arrays are not all the same length.** A company can have thirty-two
  quarters of revenue and twenty-four of EBITDA. Since index 0 is the latest for
  every one of them, they are padded at the *old* end and then reversed.

`revenues_fq_h` is the check. It is the one series that labels its own periods,
so the build cross-checks the derived dates against it every run and reports what
it found:

```
dating check over 1388 labelled quarters: 715 match on date, 68 one quarter back, 113 one forward
```

Not "do they agree" but "**which shift agrees best**". Turkish inflation
accounting restates prior periods constantly, so a mismatch at the right date is
normal and says nothing; a mismatch that would go away one quarter to the side is
the alarm. If that first number ever stops dominating the other two, the build
says so in capitals.

### The lira are nominal, and the page says so

Turkey has applied inflation accounting since 2023. A 2019 lira and a 2026 lira
are not the same lira, and every lira series on the page carries a note saying
exactly that. [Real terms](#real-terms) is the switch that deflates them.

It shows most plainly in the twenty-year dividend chart, where the last two bars
tower over the first fifteen. Ford Otosan has not raised its dividend
seventy-fold since 2012; the lira has fallen. The bars still answer the question
the panel is actually for — **has it kept paying** — and the unbroken-run figure
answers it in words.

### Forecast against reported

106 companies have broker revenue forecasts on file, quarter by quarter, going
back to 2021 — and the next unreported quarter's forecast sits at the top of the
table, which is the row a reader is looking for.

**Revenue only.** The scanner offers the same structure for earnings per share
and it does not survive checking: of 370 quarters where both it and the company's
own statements carry a figure, **148 disagree by more than 5%**. Ford Otosan's
March quarter comes back exactly ten times too large; İş Bankası's is out by a
factor of 280. Revenue agrees wherever both are present, so revenue is what gets
published and the earnings series is left alone.

A quarter the feed marks reported but files no revenue for is dropped rather than
shown with a dash: the panel is a comparison, and a forecast with nothing beside
it is not one.

### The rest of the page

| Panel | What it is for |
|---|---|
| **balance sheet** | assets, liabilities, equity, cash, short and long-term debt, net debt and book value per share. A company with more cash than borrowings is described as holding **net cash**, not as owing a negative amount — and it gets no net-debt-to-EBITDA row, because "minus 1.2 years to repay" is not a sentence |
| **what analysts expect** | the target as the middle of a range with the price marked in it, and a buy/hold/sell bar. The count leads: one broker's number and the middle of eleven are different objects, and only the spread says which you are looking at. 74 companies have coverage |
| **financial strength** | Altman Z and Piotroski F, each with its band named beside it. A score whose scale a reader has to look up elsewhere is not information |
| **companies in the same line** | the largest others in the same **industry** — not sector, because "Finance" holds both a bank and a property trust — with the industry median on its own row. A P/E of 14 is cheap for a bank and dear for a steel mill, and a multiple with no neighbours beside it is not a judgement |

Everything degrades by disappearing. A bank files no gross profit, no EBITDA and
no Altman Z, so those lines are not offered and that panel is not drawn. An
exchange-traded fund has no statements at all — and `stocks.json` carries a flag
saying so, so its page never opens by asking for a file that was never written.

### Two more things the scanner had been asked for all along

`indexes` gives index membership, so a page can say **BIST 30** — the narrowest
headline index a share is in, since every BIST 30 member is also in the 50 and
the 100. `submarket` gives the exchange's own market, which matters most when it
reads **Yakın İzleme Pazarı**: the exchange puts a company there when something
about it needs supervising, and that belongs above the P/E rather than nowhere.

One figure got dropped on the way in. The scanner reports a payout ratio of
**exactly zero for 179 companies that also report a positive dividend yield** —
Ford Otosan yields 11% and is filed as paying out none of its earnings. The yield
is the half that can be checked against a price, so the ratio is dropped rather
than printed as a fact.

### The pages

`#/hisseler` is the list: search, theme filter, "only ones funds hold", and every
column sortable — a share table is read by ranking it.

`#/hisse/CODE` is one company, in the order the questions get asked: what it
costs, what the price has done against BIST 100, **what the company earns**, then
who owns it and what the market charges for those earnings — valuation, the
business, the balance sheet, trading, analysts, financial strength — then the
dividend record, the forecasts, and the neighbours. The statements come before
the multiples on purpose: every ratio in the grid below them is a ratio to those
numbers. Neither page carries a heading; the nav already says which one you are
on.

### Two searches

The **masthead** field covers everything — 2,016 funds and 624 shares — and takes
you to a page. Type `ASELS`, press Enter, you are on it; arrow keys move through
the eight suggestions. Each **list** has its own field that narrows the table in
front of you.

They used to be one control, which meant the only way to search was to be on the
fund list and the only thing you could find was a fund.

Ranking alone was not enough. Best match first — exact code, then code prefix,
then name prefix, then name anywhere, biggest first inside each tier — meant
"garanti" returned eight Garanti Portföy funds and not the bank, because a fund
whose name *starts* with the word outranks a company whose name merely contains
it. **Each kind now keeps three of the eight places** when both have matches, and
the list is sorted by rank again afterwards, so the reservation decides who
appears and never in what order.

Both searches go through one matcher in `core.js`, and it **folds** rather than
upper-cases. This is not a style preference: `'ism'.toLocaleUpperCase('tr')` is
`"İSM"` — Turkish's dotted capital — which is not a substring of `ISMEN` and
never will be. The share list did exactly that, so typing a code in lower case
found nothing while typing it in capitals worked. Folding maps `ı İ ş ğ ü ö ç â`
down on both sides at once, so `şişe`, `sise` and `ŞİŞE` all reach SISE, and a
test pins it.

Every line in a **fund's holdings table that has a page here is now a link**, and
a filing lists three kinds of thing that do:

| The row is | It goes to |
|---|---|
| another fund — `PKT`, `ACU - İSTANBUL` | `#/fon/PKT`, checked against the fund universe already in memory |
| a share — `ASELS`, `Tem.Ver. SASA` | `#/hisse/ASELS` |
| an exchange-traded fund — `ZPLIB` | `#/hisse/ZPLIB` |

The last one is why `data/stocks.json` carries the exchange's 20 ETFs and 4
closed-end trusts alongside its 624 companies: they are what a fund holds, they
have a price and a chart, and without them "ZPLIB" led to a page saying the fund
did not exist. They are marked `kind` and kept out of the share **list**, which
has a P/E column an ETF can never fill.

**A row only links to a code the exchange actually lists.** The share index is
close to a megabyte and a fund page has no other use for it, so `meta.json` — which
every visitor loads anyway — carries the bare list of 648 codes, about 5KB. Fourteen
Turkish tickers across the 994 filings are not on it (ZPX30 and APLIB among them: small
ETFs and delisted names the scanner has never carried), and those rows stay plain
text rather than promising a page that does not exist.

### Codes tell the two apart

Every TEFAS fund code is exactly three letters and every Borsa İstanbul ticker is
four or five, so **one favourites list holds both** and can never confuse them.
Star a share and it joins your funds on the dashboard chart; the code decides
which file its history comes from and which page it links to.

## The portfolio

`#/portfoy` is its own list. **A favourite and a position are not the same
thing** — you can follow a fund for a year without owning any of it, and you can
hold something you have no interest in watching — so the star and the portfolio
are two lists in two storage keys:

```
fh-favs       ["AK3", "ASELS"]
fh-positions  { AK3: [ { at: "2026-08-21", units: 1250, price: 53.51 },
                       { at: "2026-09-01", units: -500, price: 53.85 } ] }
```

**A position is a list of lots, not a number.** You buy the same fund twice at
two prices, and one `units` field can only answer that by throwing away what
each of them cost. Each lot is a day, a size, and what **one unit** changed
hands at — `units` is negative on a sale, where `price` is what it sold at.
Everything the page shows — how much is held, at what average, what it is worth
— is derived from the list on every draw rather than stored beside it, so the
two cannot disagree.

**A unit price, not a total.** It is the number on the confirmation, it is what
the row already prints as an average, and it is the one that survives editing:
correct the size of a lot and what you paid per unit is still what you paid per
unit, where a stored total would silently restate it as something else.

They were one list before this, keyed by code and carrying one size each. The
migration keeps every code as a favourite and promotes the entries that carried
units into a single-lot position — an entry with no size was never a holding.

### Average cost, and what a sale does to it

**Average cost, not FIFO.** Ten units at ₺100 and twenty at ₺90 is thirty units
at ₺93.33. A sale takes units off at that average, which is what leaves the
average where it was: selling some of something does not change what the rest of
it cost you. FIFO answers a different question — which specific units left — and
nobody buying a fund on TEFAS is tracking share certificates.

Lots are read in **date order**, because a sale can only come out of what had
been bought by the time it happened. Entering yesterday's buy after today's sale
gives the same answer as entering them the other way round, and a test pins that.

The row shows the unrealised profit on what is still held, with what selling
already banked underneath it rather than added to it. Money you have been paid
and money you might yet be paid do not belong behind one number.

Two things it refuses to invent. A sale with no price recorded reports no
realised gain rather than assuming it went out at cost. And a buy whose day has
no price on file leaves the **whole** position without a basis rather than an
average over the lots that happened to be answerable — an average missing a
third of what was paid is not an average, it is a wrong number.

### Opening, editing and closing

The add form fills the cost in at **what the thing costs right now**, because
that is what it cost if you are buying it now, which is when somebody is most
likely to be typing there. Type your own number and it stops guessing; clear
yours and it starts again. A code already held is not refused — that is the
second lot.

The row itself carries no inputs. Clicking it opens a drawer with every lot in
it, each editable in place, each with its own `×`: the whole point of keeping
the lots is that they are separately wrong. Under them are the two forms that
change the position, and **sell all** fills the units box with everything held,
which is the number nobody wants to look up and retype. A sale is capped at what
is held — a sale of what you do not have is a typo, not a short position.

The drawer's rows are rebuilt only when the *list* changes: one added, one
deleted, one moved to another day. Rebuilding them on every keystroke would
replace the input being typed into, which is the trap every other live-editing
surface here had to be written around.

```
Total value  ₺310.1k     Cost  ₺213.5k     Profit  ₺96.6k  (+45.3%)
The same money in cash  9.6%  (₺233.9k)    Gap  +35.7 points
```

### The ring

The page opens on what you hold, drawn as one ring — a slice per position,
largest first, clockwise from twelve — with the two figures the page exists to
answer in the hole in the middle:

```
                 TOTAL VALUE
                   ₺1.8 M
              SINCE THE LAST CLOSE
              ▲ 1.05%  ·  ₺18.8 K
```

**The move is measured backwards, from today's value to the last close.** A
holding worth ₺102 after a 2% day gained ₺2, not ₺2.04. Taking two per cent of
what something is worth *now* is the easy version and it overstates every green
day; the ring divides today's value by the move to recover the previous close
and subtracts.

**Shares are live; funds are the last published price.** A fund's move today can
be estimated from what its shares are trading at — the dashboard does exactly
that, and says how much of the portfolio it could price. That estimate has no
business inside a figure printed in lira next to a total, so the ring takes the
last net asset value TEFAS published instead. It runs a business day behind, and
which half is which is a tooltip on the figure rather than a paragraph under the
chart.

A position nobody could price is left out of both sides rather than counted as
flat, and the value that leaves out is named underneath. A fund that could not
be priced did not stand still.

**Angles come from the values, never from the rounded shares.** Eight roundings
of two decimals leave a visible wedge of unpainted ring at the end.

Past eight holdings the tail becomes one grey slice that says how many are in
it. Eight is the palette and roughly the limit of what anyone can hold against a
legend; a portfolio of thirty positions drawn as thirty slices is a colour
wheel. The geometry lives in `core.js` beside `squarify()` for the same reason
that does — a label column that silently prints two names on top of each other
is something a test should catch rather than an eye.

Two layouts, picked off one media query that both the stylesheet and `ui.js`
read. Wide, the ring puts its labels around the outside on leader lines. Narrow,
there is no room for them, so it drops them, hands the naming to a legend and
spends the width on a bigger ring instead of on empty margins.

### It is one browser's local storage

Nothing leaves the machine. There is no account, no sync and no backup: clear
your browser data and the portfolio is gone.

### What it costs, when you do not type it

**Picking a day costs the lot at that day's price** — units times the close on
file. Somebody who remembers when they bought usually does not remember what
they paid, and the price is on file either way. `priceOn()` answers with the
last price on or before the date, so a Saturday resolves to Friday's close
rather than to nothing. With no day picked, it is today's price, which is what a
lot being typed in right now cost.

Every number written into one of these fields goes in **in the notation the
field reads back** — comma decimal, no grouping. Typed by hand, either notation
works: with both separators present the last one is the decimal, a lone comma is
a decimal, and a lone dot is one too unless the text is a clean thousands pattern
(`1.234` is 1234; `12.5` and `0.125` are decimals).

Leave the cost blank anyway and the lot is valued from the price on the day
it was added — the honest default for a portfolio typed in from a watchlist.
Rows priced that way are marked `assumed cost`, because a guess presented as a
receipt is worse than either.

A lot dated before the price history reaches back that far leaves its position
with a value and no profit: how much it is worth is known, what it cost is not,
and inventing the difference would be inventing a gain.

**The total profit is taken over only the positions that have a basis.** Value
minus cost across the whole portfolio would credit a holding whose cost is
unknown with its entire value as profit — ₺500 of somebody's money turning into
₺500 of somebody's gain. A test caught that one; the page now says how many
positions were left out.

### The date a figure is measured from is the date it says

A position dated to a Saturday is measured from Friday's close, because that is
the last price there was. `priceEntryOn()` returns the date it actually used and
the row prints that date — the first version asked for Saturday, got Friday's
number and labelled it "since Saturday", which is a figure stated against a day
it was not measured from.

### The cash comparison is money-weighted

Not one cash return over the earliest position. Positions are opened on
different days, so each one's basis is grown at the money-market return over
**its own** window and the whole is compared with the whole. Taking the earliest
date for everything credited later money with weeks it never had — in the
example above that was the difference between 11.3% and 9.6%.

### What the sizes unlock

| | |
|---|---|
| **What you actually hold** | every fund's own composition, weighted by how much of it you hold. The dashboard's version has to be equal-weighted because it only knows *which* funds you follow; this is the real mix |
| **Exposure to speculative shares** | the same [speculative-board](#speculative-boards) flags, weighted by your money rather than by fund count |

### Typing into a live table

Every row carries two text inputs, and the table recomputes on every keystroke.
The inputs are built once and never replaced — only the derived cells are — for
the same reason the chart pickers and both search boxes had to be: re-rendering
an input takes the caret out of the field being typed into. Verified by
dispatching real key events one at a time and checking `document.activeElement`
and `selectionStart` after each.

Both decimal separators are accepted. A Turkish keyboard produces `12,5`, and
`Number('12,5')` is `NaN` — which would have silently cleared the field as you
typed.

## Speculative boards

"Tahta" is Turkish market slang for a share whose price board a small group can
move at will. **Nothing in any dataset can prove that anyone did**, and this does
not try to. What it measures is not conduct but condition: how little of a
company actually trades, how much of it one holder has, how far the price has
run, and how little in the accounts anchors it anywhere.

Every one of the six is a figure the exchange itself publishes, and every
threshold sits at roughly the top decile of Borsa İstanbul — so a flag means
"unusual for this exchange", not "unusual anywhere".

| Condition | Threshold |
|---|---|
| **Sharp run-up** | +75% over a quarter, or +200% over a year |
| **Thin free float** | a quarter or less of the shares actually trade |
| **One fund holds a large stake** | a single fund holds ≥5% of the whole company |
| **No earnings behind the price** | the company loses money, or P/E ≥ 100 |
| **Far above book value** | P/B ≥ 10 |
| **Violent daily moves** | monthly volatility ≥ 8%, close to twice the exchange's median |

**Any three is the bar**, and **16 of 624 companies** clear it. The run-up used to
be required on top of two others, and that excluded the clearest cases: DSTKF, a
quarter-float company at 134× earnings, had run hard just outside both windows.
At two conditions 116 companies qualify, at which point the flag says nothing
except that the exchange is expensive.

A test that cannot run is never counted as passed or failed, and exchange-traded
funds are excluded outright: a tracker has no float, no earnings and no book
value, so it would score two out of two and be called speculative for doing its
job.

All sixteen currently on file meet exactly three. One of them:

```
BIGEN   20.0% float · loses money · 12.0% monthly volatility
```

### The half that matters: which funds are in them

A share page can show the conditions. **Only this project can tell you that a
tenth of a fund you might buy is in shares like that**, because that needs every
fund's KAP filing at once.

```
DJA   10.6% of the portfolio — 10.8% of its equity — across 2 shares
GIH    3.1%
TAR    1.7%
```

16 funds hold at least one; none holds a quarter or more of itself in them. Two
figures rather than one, because either alone misleads: 30% of a portfolio is a
very different sentence when the fund is 35% shares than when it is 95%.

**Equity only.** A fund holding a company's commercial paper or lending against
it in reverse repo is not holding the share. The first version of this counted
`code` matches and put three *money-market* funds at the top of the list, which
would have been a serious thing to publish and completely wrong — `isPriceable()`
already gated on the filing's own group, and the fix was to use it.

Index trackers appear here too, and the panel says why: a BIST Technology fund
holds what the index holds. It did not pick those names, but its investors are
exposed to those prices either way.

### Filtering on it, in both directions

The fund list carries one control with both questions in it, because they are
one question:

| | |
|---|---|
| **Holds none** | 344 funds — read, holding shares, and none of them flagged |
| **At least 5 / 10 / 25 / 50%** | 1 · 1 · 0 · 0 funds |

The steps read "at least", not "over", because 25% is the same line the fund
page draws in red: picking that step returns the funds whose own panel calls the
exposure their defining feature, and a fund sitting exactly on it belongs in
both.

**"Holds none" needs a fund that was actually looked at.** A fund whose KAP
filing could not be read is not clean, it is unknown, and it drops out of both
directions rather than passing unchecked — the same rule the fee cap follows,
where an unknown fee is not a cheap one.

It also needs the fund to hold shares. Without a floor the answer is 377 funds,
the extra ones bond and money-market funds carrying a rounding error's worth of
equity: a fund that is 2% shares has not avoided these companies, it has avoided
the stock market. Five per cent of the portfolio is the floor.

A fund that clears it and holds none of them gets told so on its own page, the
same way the dashboard says when the funds you follow do not repeat each other.

### What this deliberately does not claim

The exchange keeps its own **Watchlist Market** for companies that need
supervising, and 25 companies are on it. **None of them is flagged here** — the
two lists are looking at different problems. The exchange watchlists distress:
companies that have already collapsed, or failed to file. This looks at how easily
a price could be moved and how little anchors it, and the median watchlisted
company meets one of the six conditions, the same as the market.

The concentration test sees **funds only**. A company controlled by one family
shows up here as a thin float and not as concentration, because KAP filings are
fund portfolios and there is no equivalent public feed for individual holders.

## The market

`#/piyasa` is the two things the tape can only hint at.

### The four lines

BIST 100, gram gold, the dollar, the euro — and the money-market index, because
it is the one line on the chart you can hold without taking any risk at all.
Indexed to 100 at the window's start, on the same chart component the fund pages
use, so the comparison is a year's worth of "which of these actually kept up".

Over the last year that reads: money market +44.6%, dollar +20.4%, euro
+8.7%, BIST 100 +2.9%, gold −1.4%. A saver who did nothing but roll a
money-market fund beat the index by forty-two points.

### The map

The hundred largest companies, **area by market value, colour by today's move,
grouped by line of business** — a squarified treemap, two levels deep.

One level would say which companies moved. Two says which *industries* did, which
is the only thing a market map is really for: a red block where the banks are
tells you something a list of a hundred percentages never will.

The layout lives in `core.js` as `squarify()` and has tests, because a treemap
that silently overlaps or overflows its box is exactly the kind of bug an eye
skips over. The algorithm is Bruls, Huizing and van Wijk's — the naive
slice-and-dice layout gives twenty equal tiles in a 2:1 box an aspect ratio of
10:1 each, and a map made of slivers cannot be read or clicked.

Colour saturates at ±4% with a floor under it, so a share that moved 0.05% still
reads as green rather than as a hole. The scale is drawn under the map, because a
colour that means a number should say which number.

Tiles smaller than 46×26px lose their label — a clipped ticker is worse than
none — and everything is a link to the share behind it. The whole thing is
coloured from the same 15-minute-delayed scan that prices fund holdings, so it
never disagrees with a fund page about what a share did today.

## Pages

Ten routes, all client-side off the same data, under five nav entries — a row
in the masthead on a desktop, a **bottom tab bar** on a phone, where a thumb
is. Icon over label, and a pill behind the section you are on, because colour
alone on a 10px label is not a signal on a moving bus.

**Popular and Market falls are two questions about the fund list**, and the
market is a question about the shares, so each sits behind a strip of tabs on
the page it belongs to rather than on a masthead carrying eight names. Every
route still resolves on its own — links to them are out in the world.

| Route | What it is |
|---|---|
| `#/` | **[the dashboard](#the-dashboard)** — what you follow, and what took money in this week |
| `#/fonlar` | the full universe, filtered and ranked |
| `#/populer` | *(under Funds)* biggest 30-day net inflow, most new investors, newest launches — **traded on TEFAS, risk 4 and above** |
| `#/dusus` | *(under Funds)* BIST's ten falls of the last three years, and which funds came through them — **[crash protection](#crash-protection)** |
| `#/hisseler` | **[Borsa İstanbul shares](#shares)** — sortable on any column, filterable by theme |
| `#/piyasa` | *(under Shares)* **[the market](#the-market)** — index, gold, dollar and euro on one chart, and BIST as a heat map |
| `#/favoriler` | your starred **funds and shares** — the fund list with a code restriction, so the filter bar and preferences apply inside it, and a panel of shares under it |
| `#/fon/CODE` | one fund: composition, **which lines of business it is in**, **what it actually holds**, quality, prediction, **its record through every fall**, price and benchmarks |
| `#/hisse/CODE` | one company: **which funds hold it and which way they moved**, valuation, the business, trading, price against BIST 100 |
| `#/karsilastir/A,B,C` | **[two to six funds side by side](#comparing-funds)** — one indexed axis, their mixes stacked, every figure that differs, and whether they are actually the same bet |
| `#/portfoy` | what you hold: value, cost, **[the rate it earned](#the-rate-and-the-fees)**, **[what you own once the funds are opened up](#what-you-actually-own)**, and whether those funds are different bets |

Everything the filter bar is set to rides in the hash after the route —
`#/fonlar?risk=4&fee=1.5&stance=defensive&on=cash` — so a screen is a link you
can bookmark or send. Nothing in it is trusted on the way back in: a value that
is not one the control could have produced is dropped, and the URL is rewritten
to match what is actually on screen, so a link carrying `risk=99` becomes a
plain `#/fonlar` rather than claiming a filter that was refused. Favourites
deliberately do not travel; they stay in `localStorage`.

The tab bar is the same five `<a>` elements, moved by CSS rather than built
twice. It cost one thing worth writing down: `backdrop-filter` on the masthead
makes it a containing block for anything `position: fixed` inside it, so the
first version pinned the bar to the bottom of the *masthead* and it sat there
covering the search box. The blur comes off up there on a phone; the bar
carries its own.

"Popular" ranks on **net flow, not growth in size**: a fund whose size doubled
because its price doubled took in nothing. The page also says outright that it
measures attention rather than quality — the two are frequently opposites.

Favourites live in `localStorage` and hold **both kinds**: a three-letter code is
a fund, a four or five letter one is a listing, so one list can never confuse
them. The page shows whichever halves you have — starring only shares used to be
reported as having no favourites at all. Nothing leaves the browser, and a saved
code whose fund has since been delisted is counted out of the heading rather than
making it disagree with the table.

Charts carry a crosshair readout driven by pointer **or** arrow keys; a chart
whose only readout is hover cannot be read without a pointer at all.

### The fund chart

One panel covers the fund's price *and* its benchmarks, with a checkbox per
series and a range control. The rule that lets one chart do both jobs:

- **one series** draws in its own units — ₺ for a NAV or a gram gold price, index
  points for BIST — because that is the number people look up;
- **two or more** index to 100 at the window start, which is the only way a NAV,
  an index, a gram price and an FX rate share a linear axis.

Untick every benchmark and you have a plain price chart. Every series shares one
window, floored at the latest first-observation among the *ticked* ones, and
unticked series still show their change over that same window — otherwise gram
gold reports +153.7% over its own two years beside the fund's +45.0% over one, in
the same row.

### What a fund holds

Below the asset-class breakdown, the individual positions from the fund's KAP
filing — the actual shares, bonds and certificates — **grouped by asset class,
heaviest group first**, because "what is this fund really betting on" is the
question being asked. Each group heading carries its own share of the portfolio,
and that figure counts the whole group including any rows the fold is hiding: a
heading that agreed only with what is on screen would misstate the fund.

**One row per position, not per filed line.** Managers split a single holding
across several lines — a long and a short leg, lots bought on different dates, a
slice lent out — and LPH files AEFES, AKBNK, AKSEN, ALARK and ARCLK more than once.
A table that repeats them is answering a bookkeeping question rather than "what
does this fund own", so lines are summed by ISIN: PRY's 811 rows are 101 positions.

**The groups are ours, not the filings'.** Filers use around sixty different group
labels for the same dozen kinds of thing: `BORÇLANMA SENETLERİ`, `FİNANSMAN
BONOLARI`, `DEVLET TAHVİLİ VE` and `DÖVİZE ENDEKSLİ TAHVİLLER` are all debt. Nine
buckets cover 99.7% of holdings weight, and anything unrecognised lands in
"Other" rather than in a bucket that merely looks plausible — the heading is
visible, so a misfiling would be read as fact.

Two of the labels needed the data checked rather than assumed. `Kısa` and `Uzun`
("short" and "long") turn out to be single-stock futures legs, filed with a weight
of zero because a future's weight is stated against the portfolio's value rather
than the contract's size. `VADELİ` reads as "forward" but every row filed under it
is a time deposit, so it is cash.

Two filter rails sit above the table: one per asset class, one for which way a
position moved today — and, where last month's filing could be read, which
positions are new. Both carry counts, and the counts are of the whole fund rather
than of the current filter, so a chip can be used to navigate rather than only to
narrow.

A fund that holds other funds is a different animal from one that picks
securities, so a held fund is marked as such on its own row and links straight
through to it. Where a filing's own percentages do not reach 100%, the page says
so rather than quietly presenting a short list as complete.

Funds whose report could not be read simply have no panel; the section is absent
rather than empty.

### What changed since last month

Where the previous month's filing could also be read, each position shows what it
weighed then and the change, and positions the fund did not hold last month are
marked new. It is the one thing a list of holdings cannot tell you on its own:
whether a manager has been buying or selling.

The change is stated in **percentage points**, and the column says so in its
heading. A position going from 14.17% to 32.59% of a portfolio did not move "by
18.42%" — that is the project's existing rule for the gap between two
percentages, and the commercial sites all print it with a percent sign.

Only the earlier month's **weights** are kept, one number per position. Holding
two months of positions for a thousand funds to show two extra columns would double the
data directory for a comparison.

A fund whose earlier filing could not be read shows no comparison at all rather
than treating every position as new — those two columns simply do not appear for
it. The month-over-month coverage is therefore a subset of the holdings coverage,
and the two are independent: a readable July with an unreadable June is common.

### What it is doing right now

Every position that trades on Borsa İstanbul or a US exchange carries its last
price and the day's move, and above the table the fund's own estimated move is
built from them.

The figure is stated **at the level of the fund, not the position**. A fund with a
fifth of its money in shares that rose 3% had a 0.6% day; printing 3% beside its
name would be a different claim altogether. The share of the portfolio behind the
number sits next to it, so a thin estimate reads as thin, and below 10% no figure
is given at all — a money-market fund with 2% in shares would produce a real
number that a reader would take for the fund's own.

Three things are said plainly rather than buried, because each of them changes
what the number means:

- **The prices are 15 minutes delayed.** Borsa İstanbul's real-time feed is
  licensed. The delay is not hard-coded — the source states it per row
  (`update_mode: "delayed_streaming_900"`) and the page prints what it finds.
- **When the exchange is shut, the same figure is the last session's move**, and
  it says so. The feed keeps stamping rows for hours after the close, so a page
  that trusted that stamp would announce a "market time" of 22:10 and call a
  closed session's move today's.
- **It is not the price the fund is about to publish.** The holdings are a month
  old, the unpriced remainder is assumed flat, and TEFAS dates a NAV a business
  day behind the market it reflects. The next-published-price question has its
  own panel, answered by the factor model.
- **A foreign holding moves twice.** A lira fund holding NVDA earns the share's
  move *and* the dollar's, so the two are compounded rather than added and the
  page says so. Each market is also read in its own session: New York opens at
  16:30 Istanbul, so through a Turkish morning the panel is showing one live
  session and one closed one, and it names which is which.

**A ticker-shaped code is not enough to price a row.** Two funds proved it. A
money-market fund names its repo counterparty in the code column — DSTKF is a
listed company, but that row is a repo, and it was contributing 446 "priced
positions" to one fund. A gold fund codes its bars `ALTIN LBMA 995`, and ALTIN is
also a listed company, so that fund reported 88% of its portfolio priced at ₺73 a
gram. The group has to agree the row is a shareholding, and the allow-list is
deliberate: a group nobody has catalogued yet goes unpriced rather than being
priced on a guess.

Coverage above 100% is left alone rather than clamped. Nine funds borrow to hold
more shares than they have net assets, and a fund with 175% of itself in shares
really does move 1.75 times what the market does — the page names the leverage
instead of hiding it.

Of the 979 funds with a filing, 554 hold at least one position on a market this
prices and 485 clear the coverage floor — 3.5% of the industry's money. 142 funds
hold at least one US name, and the second scan is what takes 46 of them past the
floor; 31 of them hold nothing Turkish at all and would otherwise show no price
anywhere. 906 distinct US tickers are needed and 845 still resolve, the rest
having been delisted or renamed since the filing.

Only 3.5% of the industry's money is the honest shape of this market rather than a
gap in the feature: most Turkish fund money sits in money-market and debt funds
that own nothing an exchange quotes.

The other exchanges in the filings — London, Frankfurt, Paris, Zurich, Tokyo,
Hong Kong, Copenhagen, Stockholm, Oslo, Toronto, Warsaw — are 1.0% of all holdings
weight between them, against 4.5% for the US. They stay unpriced and are counted
as unpriced, rather than each getting a scanner, a session and a currency leg.

### Where the share prices come from

`POST https://scanner.tradingview.com/turkey/scan` returns all 648 symbols the
exchange lists — 624 shares, 20 exchange-traded funds, 4 closed-end funds — for
16KB gzipped. One request serves every fund on the site, so switching funds costs
nothing and the whole page makes one call a minute while a holdings table is open.

The US comes from `…/america/scan`, which is thousands of symbols, so that one is
asked only for the tickers the open fund holds: a `name in_range` filter, because
the filings never say which exchange a name is on and `NASDAQ:NVDA` would have to
be guessed. The largest fund needs 114 names and gets 113 back in under 2KB — one
request, no paging.

Reading the listing out of the row is the fiddly part. Filers write foreign
holdings Bloomberg-style — `MSFT US`, `NVDA US EQUITY`, `700 HK`, `BA/ LN` — and
that two-letter code is the only thing saying where the name trades; `AIR US` is
AAR Corp on the NYSE while `AIR FP` is Airbus in Paris. When the code column holds
an ISIN instead, the same pattern is read out of the name.

The detail that makes it work from a browser at all: the request sends
`Content-Type: text/plain`, which keeps it a CORS *simple* request. The endpoint's
preflight reply allows only `Referer` and `Accept`, so `application/json` would
fail preflight and return nothing.

If it goes away, the table loses two columns and the estimate, and everything
else on the page is unaffected — the same rule `live.js` follows.

### Table layout

`table-layout: fixed`. An auto table inside an `overflow-x: auto` wrapper is given
unlimited width and sizes itself to max-content, so the list was a rigid 1639px at
every viewport and scrolled sideways even on a 1600px screen. Optional columns
drop at 1200px; below 820px each row becomes a card, because eight columns on a
phone leave the fund name at 38px.

## What you actually own

Every other page here answers "what does this fund hold". The portfolio page
answers "what do **I** hold", which is not the same question and is the one
nobody else can answer: it needs the KAP filings and your own position sizes at
the same time.

Four funds bought for four different reasons are routinely the same six
companies. Opened up, one row per company, they say so — ASELS at 7.2% of the
money, arriving through two funds that looked unrelated on the shelf.

Three things are counted rather than assumed away, because each would otherwise
turn a partial answer into a confident one. **Coverage**: a fund with no filing
is still money you hold and still counts toward the total, but the percentages
are shares of what could actually be seen into, and the difference is printed in
lira. **Funds inside funds** are followed through a second filing on the build's
own resolution, with a cycle guard, because "you own 42% of another fund" answers
nothing. **A holding with no code** is a stated residual, never pooled by name —
the same refusal the overlap panel already makes. A bond behind a repo stays apart
from the same bond held outright, and deposits stay apart by bank.

Concentration is published as a count, not an index: the number of equal-sized
positions your money is really spread over. Reported twice, over everything and
over the shares alone, because forty government bonds are not diversification in
any sense worth printing.

### Portfolio overlap

**The panel no fund page can ever draw**, because it needs every fund's filing at
once.

Two funds sharing most of their portfolio are one position wearing two names, and
someone holding both believes they have diversified. Index trackers aside, the
worst pair among the equity funds that file is:

```
YCP + DDA   86% the same
in both:  AKBNK 28.0%   YKBNK 19.0%   GARAN 15.2%   ISCTR 13.6%  …
```

The measure is the **sum of the smaller weight wherever both hold the same
thing** — two funds each 40% in a share overlap 40 points there; one at 40% and
one at 5% overlap 5. That is the amount of the pair which is not a second
position at all, and it runs 0 to 100 the way a reader expects. Not correlation,
which two funds holding entirely different banks would score high on and which
says nothing about owning the same shares twice.

The median pair of equity funds overlaps **about 5%**, so on most watchlists this
draws one line saying the funds do not repeat each other — which is itself worth
reading once. A filing that could not be read is counted beside it, never taken
for "no overlap". It is checked only against your own funds: two strangers in the popular
rail overlapping is not your problem.

Positions match on ISIN, then on ticker. Rows with neither are left out rather
than matched by name, so every figure is a floor. Cash posted as margin and the
bonds standing behind a repo are left out too: neither is something the fund owns
a view on.

### Are those funds different bets

A second panel answers the other half, and they are genuinely different
questions. Two funds can share no position at all and still be one bet: a Turkish
equity fund and a Turkish equity fund are both a bet on Turkish equity whichever
companies they picked. Correlating their daily returns — on the days both
actually printed, never on a carried-forward price — gives the number that can be
acted on: **four funds averaging 0.46 behave like 1.7 independent positions.**

## The rate, and the fees

Value over cost says 38.4% on a portfolio whose money actually earned 58.4%,
because half of it had only been in a few months. Every lot is a cash flow on the
day it was bought or sold, what is still held is one closing flow, and the
internal rate of return is what a platform would call your return. Newton first,
bisection second — and the fallback is load-bearing rather than decorative,
because this market prints 684% years.

Beside it, in lira: what the management fees have already taken. Not a bill — a
Turkish fund's expense ratio comes out inside the unit price, so the money has
gone — but 2.56% on a fund page reads as nothing and ₺433 against a real holding
does not. Charged against the mean of what you paid and what you hold, because it
accrued daily on a value that moved between the two.

And what selling today would cost in withholding. Turkish fund gains carry two
rates and nothing between them: **17.5%, or nothing at all.**

Nothing is inferred about which applies. A **hisse senedi yoğun fon** is a
designation the fund holds, and TEFAS states it in the fund's official title:

```
HSBC PORTFÖY HİSSE SENEDİ (TL) FONU (HİSSE SENEDİ YOĞUN FON)
```

Gains on one of those are exempt **outright** — no holding period, no conditions.
Bought this morning and sold this afternoon, the gain is untaxed. **469 of 2,016
funds** carry the designation, and the title was already in `funds.json`, so
reading it costs nothing.

Two earlier attempts at this were wrong, and instructively so — both tried to
re-derive a legal status from data that only describes a portfolio:

1. **Requiring the gain to be held a year.** That is a different exemption. An
   HSYF needs no holding period, and demanding one billed funds that owe nothing.
2. **Deriving the designation from composition** — "an equity-umbrella fund at
   80% equity every week". Wrong twice over. **263 of the 469 designated funds
   sit under the *Serbest* umbrella**, not the equity one, so a category test
   drops them outright; and PHE files one week at 62% and THF one at 66% in the
   middle of years spent above 90%, because funds park cash before redemptions
   and hold equity through instruments TEFAS files elsewhere. A weekly
   allocation snapshot is a noisy observation of a portfolio. It is not a
   licence, and it cannot be read as one.

| | designated | rate |
|---|---|---|
| HVS, TTE, GAF | yes | **0%** |
| AFA — 97.6% equity, all American | no | 17.5% |
| DFI — serbest | no | 17.5% |

What is **not** modelled: the izahname clause under which a fund committing to at
least 51% Borsa İstanbul equity is exempt on units held over a year. It is real,
and detecting it means reading each fund's izahname off KAP — a fetch stage of
its own, like the holdings were. Until that exists those funds show as taxed,
which overstates what is owed rather than understating it.

Lot ages are still printed in the position drawer, but as plain facts: the
exemption modelled here has no holding period, so a countdown to it would invent
a decision nobody has.

A loss is not netted against another position's gain — whether it can be depends
on the holder's whole year, which a page about four funds does not know.

## Comparing funds

Two to six funds on one axis, indexed to 100 from a shared date — which is the
one thing three browser tabs cannot do. The chart needed nothing added to it: it
was written knowing about series rather than about funds, and a comparison is
that function handed more than one.

Underneath: their composition bars stacked so the shapes line up, every figure
that differs with the best in each row marked, and the panel that matters most —
whether they are the same thing. The pairwise overlap says how much is
duplicated; the list under it says what, ordered by how many of them hold each
name, because three funds can overlap 8% pair by pair and still be one bet
between them.

A row is only marked "best" where better has a direction. Returns over a stated
window, the money-market excess, the expense ratio and the crash figure do.
Price, size, investor count, volatility, risk value and stance deliberately do
not — somebody comparing two equity funds may well want the livelier one, and a
tick beside the calmer one would be a taste presented as a finding. Winners are
decided at the precision the cell prints, so two funds both showing ▲%5,3 are
both marked.

## How often, not how much

A trailing return is one window, chosen by the calendar, and it is the easiest
number on a fund page to be fooled by: eleven months behind the money market and
one enormous fortnight prints the same figure as a fund that was ahead the whole
way.

So every fund page also asks the question at every start date. **AFA finished
ahead of cash in 14 of 46 six-month windows** — with a positive trailing return.
Windows overlap, so the count is not a count of independent trials and nothing
is dressed up as a significance test; the denominator is printed beside every
percentage, which is what lets it be read as the hit rate it is. The median
excess sits under it, because a fund can win 60% of its windows by a hair and
lose the other 40% badly.

## Real terms

Every lira series on a share page was nominal, and for Turkey that is not a
footnote: a 2005 lira is 27 of today's, which is why a twenty-year dividend chart
has fifteen invisible bars.

The deflator is annual, because the only free, keyless, authoritative Turkish CPI
is annual — OECD carries no Türkiye series in its prices dataflow, IMF's
endpoints have moved, TÜİK publishes bulletins rather than a series, and TCMB's
EVDS wants an API key this project will not take. That constraint shapes the
arithmetic rather than being papered over: **nothing is interpolated inside a
year**, so all four quarters of 2019 carry 2019's index, and periods after the
last published year cannot be deflated at all — they stay nominal and the note
counts how many of the bars on screen they are. Growth into such a year is left
out rather than shown nominal, and quarters are deflated before they are added
into a trailing twelve months.

ASELS reports 2025 revenue up 50.1% nominal and 11.3% real. That the two differ
is also what confirms the model: had the stored series already been restated into
one year's lira throughout, they would be equal.

## Roadmap

"Tahta" detection landed with the KAP holdings. What is left: individual holdings
still cover 979 funds of 2,016, which is the ceiling on the look-through, the
themes and the overlap panels alike — every one of them gets better the same way,
by reading more filings. Monthly CPI would sharpen the deflator if TÜİK or EVDS
ever serves plain JSON.

---

## Data & disclaimer

Fund data from [TEFAS](https://www.tefas.gov.tr) (Takasbank). Benchmark history
from Yahoo Finance. Consumer prices from the
[World Bank](https://data.worldbank.org/indicator/FP.CPI.TOTL?locations=TR). Tape quotes from [Truncgil](https://finans.truncgil.com);
share prices from [TradingView](https://www.tradingview.com/markets/stocks-turkey/),
delayed 15 minutes as Borsa İstanbul's real-time feed is licensed. This is an
independent project with no affiliation to any of them.

**Not investment advice.** Past performance does not guarantee future results.

### Licence

The source is [MIT](LICENSE).

That covers the code, not the contents of `data/`, which is fetched from the
sources above and republished unchanged. Each remains subject to its own
source's terms — and none of them is affiliated with this project.
