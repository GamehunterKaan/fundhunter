import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  parseReport, check, numberStyle, parseNumber, joinWrapped, columnGuide,
  pctColumnAt, readPeriod, periodName,
} from '../scripts/lib/portfolio.mjs';
import {
  parseAttachments, publishDay, unwrap, PORTFOLIO_SUBJECT, dueFor, KapClient, istanbulDay, reportPeriod,
} from '../scripts/lib/kap.mjs';
import { extractRows } from '../scripts/lib/pdf.mjs';

// A real "Portföy Dağılım Raporu" as filed on KAP — QNB Portföy Altın Fonu,
// July 2026. Kept as a fixture because every rule in the parser exists to handle
// something this file actually does.
const FIXTURE = new URL('./fixtures/kap-portfolio-report.pdf', import.meta.url);
const pdf = await fs.readFile(FIXTURE);

test('number style is detected, not assumed', () => {
  // Filers use both conventions and reading one as the other multiplies a value
  // by a thousand without any sign that anything went wrong.
  assert.equal(numberStyle(['1.048.506.784,64', '3,96']), 'tr');
  assert.equal(numberStyle(['4,796,951.96', '68.73']), 'us');
  // Both separators present: the last one is the decimal point.
  assert.equal(numberStyle(['1.234,56']), 'tr');
  assert.equal(numberStyle(['1,234.56']), 'us');
  // A lone separator followed by three digits could be either, so it abstains
  // rather than voting badly; the default stands.
  assert.equal(numberStyle(['1.234']), 'tr');

  assert.equal(parseNumber('1.048.506.784,64', 'tr'), 1048506784.64);
  assert.equal(parseNumber('4,796,951.96', 'us'), 4796951.96);
  assert.equal(parseNumber('-547.000,00', 'tr'), -547000);
  assert.equal(parseNumber('68.73%', 'us'), 68.73);
  assert.equal(parseNumber('HAZİNE', 'tr'), null);
  assert.equal(parseNumber('', 'tr'), null);
});

test('names wrapped mid-word are put back together', () => {
  // The issuer column wraps on character count, so spaces vanish at the break.
  assert.equal(
    joinWrapped(['MEDİCAL', 'PARK', 'SAĞLIK', 'HİZMETLE', 'Rİ A.Ş']),
    'MEDİCAL PARK SAĞLIK HİZMETLERİ A.Ş');
  assert.equal(joinWrapped(['HAZİNE']), 'HAZİNE');
  assert.equal(joinWrapped([]), '');
});

test('the holdings table columns are read from its own header', () => {
  const rows = extractRows(pdf);
  const guide = columnGuide(rows);
  assert.ok(guide, 'header not located');
  // The three percentage columns must be told apart: only FPD is a portfolio
  // weight. GRUP is a share of the group and FTD a share of the fund's total.
  assert.ok(guide.pct.group < guide.pct.fpd, 'GRUP must sit left of FPD');
  assert.ok(guide.pct.fpd < guide.pct.ftd, 'FPD must sit left of FTD');
  assert.ok(guide.anchors.value < guide.pct.group, 'value column must precede the percentages');
});

test('a real report parses into individual positions', () => {
  const report = parseReport(pdf);
  assert.equal(report.form, 'A');
  assert.equal(report.ok, true, report.problems.join('; '));
  assert.equal(report.period, 'Temmuz-2026');
  assert.match(report.fund.name ?? '', /Alt.n Fonu/);
  assert.equal(report.portfolioValue, 43204504130.42);

  // The point of the whole feature: securities, not asset classes.
  const bond = report.holdings.find((h) => h.isin === 'TRT270127T15');
  assert.ok(bond, 'government bond holding not found');
  assert.equal(bond.value, 1049302504.0);
  assert.equal(bond.currency, 'AU1');
  assert.match(bond.group ?? '', /BOR.LANMA/i);

  const stock = report.holdings.find((h) => h.code === 'MPARK');
  assert.ok(stock, 'equity holding not found');
  assert.equal(stock.isin, 'TREMLPC00021');
  assert.equal(stock.name, 'MEDİCAL PARK SAĞLIK HİZMETLERİ A.Ş');
});

test('weights come from the FPD column, so derivatives do not inflate a fund', () => {
  const report = parseReport(pdf);
  // This fund holds futures with billions in notional value and no portfolio
  // weight at all. Deriving weights from value instead would have it holding
  // several times its own size.
  const futures = report.holdings.filter((h) => h.code.startsWith('F_'));
  assert.ok(futures.length, 'no futures in this fixture');
  assert.ok(futures.some((f) => f.value > 1e8), 'expected a large notional');
  for (const f of futures) assert.equal(f.weight, 0);

  const total = report.holdings.reduce((t, h) => t + h.weight, 0);
  assert.ok(Math.abs(total - 100) < 0.5, `weights sum to ${total}, not 100`);
});

test('reconciliation passes on a good parse', () => {
  const verdict = check(parseReport(pdf));
  assert.equal(verdict.ok, true, verdict.problems.join('; '));
  assert.deepEqual(verdict.warnings, []);
  assert.ok(Math.abs(verdict.weightTotal - 100) < 0.5);
});

test('reconciliation rejects a parse that stops adding up', () => {
  const report = parseReport(pdf);
  // Losing a row is the failure mode that would otherwise publish quietly wrong
  // holdings, so the subtotals have to catch it.
  const damaged = { ...report, holdings: report.holdings.slice(1) };
  const verdict = check(damaged);
  assert.equal(verdict.ok, false, 'a dropped holding went unnoticed');
  assert.ok(verdict.problems.some((p) => /sums to/.test(p)), verdict.problems.join('; '));
});

test('a report whose own totals disagree is flagged, not discarded', () => {
  const report = parseReport(pdf);
  // Every subtotal still reconciles; only the overall total is short. That means
  // the reading is right and the filer's arithmetic is not, so the fund should
  // still publish — with the discrepancy recorded.
  const shrunk = {
    ...report,
    holdings: report.holdings.map((h) => ({ ...h, weight: h.weight * 0.9 })),
    groups: report.groups.map((g) => ({ ...g, weight: g.weight == null ? null : g.weight * 0.9 })),
  };
  const verdict = check(shrunk);
  assert.equal(verdict.ok, true, verdict.problems.join('; '));
  assert.ok(verdict.warnings.some((w) => /not 100%/.test(w)), 'discrepancy was not recorded');
});

test('an unreadable report fails cleanly instead of returning nothing', () => {
  // Some filers submit a scan; there is no text layer to read at all.
  const notAPdf = Buffer.from('%PDF-1.4\nnothing here\n%%EOF');
  const report = parseReport(notAPdf);
  assert.equal(report.ok, false);
  assert.equal(report.holdings.length, 0);
  assert.ok(report.problems.length, 'no reason given for the failure');
});

test('KAP responses are decoded the way KAP actually sends them', () => {
  assert.equal(PORTFOLIO_SUBJECT, 'Portföy Dağılım Raporu');
  assert.equal(publishDay('18.08.2026 13:33:28'), '2026-08-18');
  assert.equal(publishDay(''), null);

  // The disclosure page carries its attachments inside a Next.js flight payload,
  // sometimes with the quotes escaped and sometimes not depending on which
  // streaming chunk it lands in.
  const plain = '…,"attachments":[{"objId":"4028328c9f52dc40019fed272d0a663d","fileName":"SHU_2026.07.pdf","fileExtension":"pdf"}],"lang":"tr"';
  const escaped = plain.replace(/"/g, '\\"');
  for (const html of [plain, escaped]) {
    const found = parseAttachments(html);
    assert.equal(found.length, 1);
    assert.equal(found[0].objId, '4028328c9f52dc40019fed272d0a663d');
    assert.equal(found[0].fileName, 'SHU_2026.07.pdf');
  }
  assert.deepEqual(parseAttachments('{"attachments":[]}'), []);

  // The file endpoint answers with a Java-serialised byte[], not a raw file.
  const wrapped = Buffer.concat([Buffer.from([0xac, 0xed, 0x00, 0x05]), Buffer.from('%PDF-1.5\nx')]);
  assert.equal(unwrap(wrapped).toString('latin1'), '%PDF-1.5\nx');
  assert.equal(unwrap(Buffer.from('not a pdf')), null);
});

test('a filing is skipped only when it cannot be new', () => {
  const aug = (d) => new Date(Date.UTC(2026, 7, d));
  const held = { disclosure: 111, filedAt: aug(4) };

  // The same disclosure is never fetched twice, whatever type the ids arrive as.
  assert.ok(dueFor(held, { disclosureIndex: 111 }, aug(13)));
  assert.ok(dueFor(held, { disclosureIndex: '111' }, aug(13)));

  // A correction filed inside the four weeks is a disclosure we have never seen.
  // Skipping it would lose it for good once the month rolls over.
  assert.equal(dueFor(held, { disclosureIndex: 222 }, aug(13)), null);

  // Not knowing which disclosure we hold falls back to the four-week wait.
  const unknown = { disclosure: null, filedAt: aug(4) };
  assert.ok(dueFor(unknown, { disclosureIndex: 222 }, aug(13)));
  assert.equal(dueFor(unknown, { disclosureIndex: 222 }, new Date(Date.UTC(2026, 8, 2))), null);

  // Nothing held at all: fetch.
  assert.equal(dueFor(null, { disclosureIndex: 222 }, aug(13)), null);
});

test('a missing KAP file fails at once instead of being read as throttling', async () => {
  // A 404 on a withdrawn attachment used to be retried and penalised like a
  // dropped connection, stretching the spacing of every later request to 8s.
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('', { status: 404 }); };
  try {
    const kap = new KapClient({ minIntervalMs: 0, maxRetry: 3 });
    await assert.rejects(kap._fetch('https://example.test/missing'), /HTTP 404/);
    assert.equal(calls, 1);
    assert.equal(kap.stats.throttled, 0);
    assert.equal(kap.minIntervalMs, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// The other template in the wild: a narrow portrait table with lettered asset
// classes, English number formatting, and the whole page drawn through a
// vertical flip. Ata Portföy Fon Sepeti Serbest Fonu, July 2026.
const FORM_B = new URL('./fixtures/kap-report-form-b.pdf', import.meta.url);
const pdfB = await fs.readFile(FORM_B);

test('the second report template parses too', () => {
  const report = parseReport(pdfB);
  assert.equal(report.form, 'B');
  assert.equal(report.ok, true, report.problems.join('; '));
  assert.equal(check(report).ok, true);

  // Numbers here are 1,234.56 rather than 1.234,56. Reading one as the other
  // would be out by a factor of a thousand with nothing to show for it.
  assert.equal(report.portfolioValue, 17830326.03);
  assert.equal(report.fund.netAssetValue, 16608397.93);
  assert.equal(report.fund.name, 'AAS-ATA PORTFÖY FON SEPETİ SERBEST FONU');

  // The month is folded into a title line here and stands alone in Form A;
  // both normalise to the same shape so the site need not know the difference.
  assert.equal(report.period, 'Temmuz-2026');

  const spy = report.holdings.find((h) => h.isin === 'US78462F1030');
  assert.ok(spy, 'foreign ETF holding not found');
  assert.equal(spy.value, 2422411.48);
  assert.equal(spy.weight, 13.59);
});

test('a fund of funds links to the funds it holds', () => {
  const report = parseReport(pdfB);
  // "Which other funds does this one hold" is answerable because the report
  // carries their TEFAS codes.
  const held = report.holdings.filter((h) => h.ref);
  assert.ok(held.length >= 2, `expected fund references, got ${held.length}`);
  assert.deepEqual(held.map((h) => h.ref).sort(), ['AAL', 'URA']);
  // A currency line looks identical at a glance and must not be mistaken for one.
  assert.ok(!report.holdings.some((h) => h.ref === 'TRY'), 'a currency was taken for a fund');
});

test('Turkish dotted capitals are matched, not silently missed', () => {
  // JavaScript's `i` flag does not fold İ onto i, so a pattern ending in a
  // literal "i" reads the mixed-case reports and misses every upper-case one.
  // Form A prints "Net Varlık Değeri"; Form B prints "NET VARLIK DEĞERİ".
  assert.ok(parseReport(pdf).fund.netAssetValue > 0, 'Form A net asset value lost');
  assert.ok(parseReport(pdfB).fund.netAssetValue > 0, 'Form B net asset value lost');
});

test('a weight written as a fraction is read as one', () => {
  // Form B is not consistent even inside one document: securities print "1.75%"
  // while repo and deposit rows print the bare fraction "0.069767681" for the
  // same quantity. Read literally, a money-market fund loses a third of itself.
  const report = parseReport(pdfB);
  const total = report.holdings.reduce((t, h) => t + (h.weight ?? 0), 0);
  assert.ok(Math.abs(total - 100) < 1, `weights sum to ${total.toFixed(2)}, not 100`);
  // Every weight should read as a percentage, never as a leftover fraction.
  assert.ok(report.holdings.every((h) => h.weight == null || Math.abs(h.weight) <= 100.5));
});

test('a percentage belongs to the last heading left of it, not the nearest', () => {
  // Real geometry from İş Portföy's template, measured off IJC's July 2026
  // filing. The headings are 57 and 78 apart; the figures sit 40 to the right of
  // their own heading, which puts the group percentage nearer the FPD heading
  // than its own. A midpoint split read it as the portfolio weight, so every
  // fund on this template published each group summing to 100% and itself to
  // 400%, and IJC's holdings were wrong by exactly that factor.
  const pct = { group: 1275.06, fpd: 1332.4, ftd: 1409.75 };
  assert.equal(pctColumnAt(pct, 1315), 'group');
  assert.equal(pctColumnAt(pct, 1392), 'fpd');
  assert.equal(pctColumnAt(pct, 1469), 'ftd');
  // The midpoint rule this replaced put 1315 in the FPD column:
  assert.notEqual(pctColumnAt(pct, 1315), 'fpd');

  // A figure flush under its own heading still lands in it — the common case,
  // and the one the old rule got right.
  assert.equal(pctColumnAt(pct, 1276), 'group');
  assert.equal(pctColumnAt(pct, 1333), 'fpd');

  // A figure wider than its column may start a whisker left of the heading.
  assert.equal(pctColumnAt(pct, 1329), 'fpd');
  // Anything left of the first heading is not a percentage column at all.
  assert.equal(pctColumnAt(pct, 1100), null);

  // Templates that print only two of the three columns still resolve.
  assert.equal(pctColumnAt({ fpd: 1332, ftd: 1409 }, 1392), 'fpd');
  assert.equal(pctColumnAt({ fpd: 1332 }, 1500), 'fpd');
  assert.equal(pctColumnAt({}, 1500), null);
});

test('a date is not a reporting period', () => {
  const line = (text) => ({ text });

  // Form A prints the period on its own line, Form B folds it into a title.
  assert.equal(readPeriod([line('TEMMUZ-2026')]), 'Temmuz-2026');
  assert.equal(readPeriod([line('AAS FON TEMMUZ 2026 PORTFÖY DAĞILIM RAPORU')]), 'Temmuz-2026');
  assert.equal(readPeriod([line('Haziran 2026')]), 'Haziran-2026');

  // İş Portföy abbreviates its own period to "T-2026", so the only full month
  // name in the document is the fund's founding date. A July 2026 report was
  // being published as May 2021 on the strength of that one line.
  assert.equal(readPeriod([line('F-)Fonun Kuruluş Tarihi : 25 Mayıs 2021')]), null);
  assert.equal(readPeriod([line('Kuruluş: 1 Ocak 2020')]), null);
  // The date must not shadow a real period stated elsewhere.
  assert.equal(
    readPeriod([line('F-)Fonun Kuruluş Tarihi : 25 Mayıs 2021'), line('TEMMUZ-2026')]),
    'Temmuz-2026');

  assert.equal(readPeriod([line('nothing here')]), null);
  assert.equal(readPeriod([]), null);
});

test('the month asked for can stand in for a period the filing does not print', () => {
  assert.equal(periodName('2026-07'), 'Temmuz-2026');
  assert.equal(periodName('2026-01'), 'Ocak-2026');
  assert.equal(periodName('2026-12'), 'Aralık-2026');
  assert.equal(periodName('nonsense'), null);
  assert.equal(periodName(null), null);
});

/**
 * A one-page Form B report, from rows of [x, text] cells.
 *
 * The real filings on this layout are half a megabyte each, so the tests below
 * keep the part that matters: the positions, copied off the filing named.
 */
function formB(rows, portfolioValue) {
  // Letters outside Latin-1 travel through a ToUnicode map, as in a real report.
  const special = { 1: 'İ', 2: 'ı', 3: 'Ş', 4: 'Ğ', 5: 'ğ' };
  const codes = Object.entries(special);
  const encode = (t) => [...t].map((ch) => {
    const hit = codes.find(([, c]) => c === ch);
    return (hit ? Number(hit[0]) : ch.charCodeAt(0)).toString(16).padStart(2, '0');
  }).join('');
  const all = [
    [[52, '3- FON PORTFÖY DEĞERİ TABLOSU']],
    ...rows,
    [[52, '4- FON TOPLAM DEĞERİ TABLOSU']],
    [[57, 'A. FON PORTFÖY DEĞERİ'], [448, portfolioValue]],
  ];
  const content = all.flatMap((cells, i) => cells.map(([x, t]) =>
    `BT /F1 6 Tf 1 0 0 1 ${x} ${800 - i * 12} Tm <${encode(t)}> Tj ET`)).join('\n');
  const cmap = `begincmap 1 begincodespacerange <00> <ff> endcodespacerange beginbfrange
<06> <ff> <0006> endbfrange beginbfchar
${codes.map(([n, c]) => `<0${n}> <${c.charCodeAt(0).toString(16).padStart(4, '0')}>`).join('\n')} endbfchar endcmap`;
  return Buffer.from([
    '%PDF-1.4',
    '1 0 obj << /Type /Pages /Kids [2 0 R] /Count 1 >> endobj',
    '2 0 obj << /Type /Page /Parent 1 0 R /Contents 3 0 R /Resources << /Font << /F1 4 0 R >> >> >> endobj',
    `3 0 obj << >> stream\n${content}\nendstream endobj`,
    '4 0 obj << /Type /Font /ToUnicode 5 0 R >> endobj',
    `5 0 obj << >> stream\n${cmap}\nendstream endobj`,
    '%%EOF',
  ].join('\n'), 'latin1');
}

test('on a narrow Form B every figure stays under its own heading', () => {
  // ODG, July 2026. The headings are 40 to 45 apart, so the nominal was within
  // reach of the value heading: 10,000 shares were published as a value of
  // 10,000 and the value as a weight of 1,495,000%. The TOPLAM shifted with
  // them, so every subtotal still agreed.
  const report = parseReport(formB([
    [[162, 'İhraççı'], [405, 'Nominal Değeri'], [450, 'Rayiç Değeri'], [490, '%']],
    [[56, 'A) HİSSE SENETLERİ']],
    [[61, 'GLRMK'], [162, 'GÜLERMAK A.Ş.'], [415, '10,000.00'], [451, '1,495,000.00'], [483, '59.87%']],
    [[61, 'RGYAS'], [162, 'RÖNESANS GYO A.Ş.'], [417, '5,000.00'], [451, '1,002,000.00'], [483, '40.13%']],
    [[61, 'TOPLAM:'], [414, '15,000.00'], [450, '2,497,000.00']],
  ], '2,497,000.00'));
  assert.equal(check(report).ok, true, check(report).problems.join('; '));
  const [first] = report.holdings;
  assert.deepEqual([first.nominal, first.value, first.weight], [10000, 1495000, 59.87]);
  assert.equal(report.groups[0].value, 2497000);
});

test('repo rows set left of the headings are read by order', () => {
  // SUB, June 2026: the repo value sits 41 left of its heading and the
  // percentage only 29 right of it, so by distance the percentage was the value.
  const report = parseReport(formB([
    [[116, 'İhraççı'], [330, 'Nominal Değeri'], [407, 'Rayiç Değeri'], [463, '%']],
    [[57, 'A) HİSSE SENETLERİ']],
    [[64, 'AEFES'], [116, 'ANADOLU EFES'], [341, '130.000,00'], [407, '84.074.902,10'], [454, '82,35%']],
    [[64, 'TOPLAM:'], [341, '130.000,00'], [404, '84.074.902,10']],
    [[57, 'P) REPO / TERS REPO']],
    [[64, 'TERS REPO -'], [122, 'Hazine ve Maliye Bakanlığı'], [245, '18019721,1'], [366, '18019721,1'], [436, '0,1765']],
    [[64, 'TOPLAM:'], [370, '18.019.721,10'], [404, '18.019.721,10']],
  ], '102.094.623,20'));
  assert.equal(check(report).ok, true, check(report).problems.join('; '));
  const repo = report.holdings[1];
  assert.equal(repo.value, 18019721.1);
  assert.equal(Math.round(repo.weight * 100) / 100, 17.65);
});

test('a figure is never taken for the issuer beside it', () => {
  // YTY, YLB and 30 more: with an ISIN and a maturity column in the way the issuer
  // heading is 42 from the nominal's, and a wide nominal starts close enough to
  // both to have been read as the position's name.
  const row = (nominal, x, value, pct, issuer) => [
    [72, 'TRT030327F17'], [222, 'TRT030327F17'], [308, '03/03/27'],
    ...(issuer ? [[381, issuer]] : []), [x, nominal], [489, value], [581, pct]];
  const report = parseReport(formB([
    [[222, 'Isin Kodu'], [308, 'Vade'], [381, 'İhraçcı'], [423, 'Nominal Değeri'], [493, 'Rayiç Değeri'], [581, '%']],
    [[56, 'C) DEVLET TAHVİLİ VE BONOLAR']],
    row('14,450,000.00', 425, '14,000,000.00', '70.00%', 'HAZİNE'),
    row('6,000,000.00', 425, '6,000,000.00', '30.00%', null),
    [[72, 'TOPLAM:'], [425, '20,450,000.00'], [489, '20,000,000.00']],
  ], '20,000,000.00'));
  assert.equal(check(report).ok, true, check(report).problems.join('; '));
  assert.deepEqual(report.holdings.map((h) => h.name), ['HAZİNE', null]);
  assert.deepEqual(report.holdings.map((h) => h.nominal), [14450000, 6000000]);
});

test('a Form B whose weights disagree with its own values is rejected', () => {
  const holdings = [
    { value: 10000, weight: 1495000 },
    { value: 5000, weight: 1002000 },
  ];
  const report = {
    form: 'B', problems: [], portfolioValue: 2497000, holdings,
    groups: [{ group: 'HİSSE SENETLERİ', value: 15000, weight: null, members: 2 }],
  };
  // The subtotal reconciles; only the comparison with the portfolio does not.
  const verdict = check(report);
  assert.equal(verdict.ok, false);
  assert.match(verdict.problems[0], /Weights sum to/);

  // Far from 100 is not by itself wrong. RIA is short the shares it holds, at
  // full notional, and its weights sum to 14% in the filing exactly as here.
  const hedged = check({
    ...report,
    portfolioValue: 20706291.45,
    holdings: [{ value: 20385275.59, weight: 98.45 }, { value: -17706800, weight: -85.51 }, { value: 321017.86, weight: 1.55 }],
    groups: [{ group: 'x', value: 2999493.45, weight: null, members: 3 }],
  });
  assert.equal(hedged.ok, true, hedged.problems.join('; '));
  assert.equal(hedged.warnings.length, 1);
});

test('fraction weights are recognised in a fund that does not sum to 100', () => {
  // SUB, July 2026: a leveraged fund whose values come to 113% of the portfolio.
  // Scaling its repo from 0.18 to 18% moves the total away from 100, so testing
  // against 100 left the fund's second largest position at 0.18%.
  const report = parseReport(formB([
    [[124, 'İhraççı'], [365, 'Nominal Değeri'], [430, 'Rayiç Değeri'], [490, '%']],
    [[57, 'A) HİSSE SENETLERİ']],
    [[65, 'AEFES'], [124, 'ANADOLU EFES'], [377, '130.000,00'], [431, '95.000.000,00'], [478, '95,00%']],
    [[65, 'TOPLAM:'], [377, '130.000,00'], [427, '95.000.000,00']],
    [[57, 'P) REPO / TERS REPO']],
    [[65, 'TERS REPO -'], [131, 'Hazine'], [267, '18000000,14'], [404, '18000000,14'], [462, '0,18']],
    [[65, 'TOPLAM:'], [370, '18.000.000,14'], [427, '18.000.000,14']],
  ], '100.000.000,00'));
  assert.equal(report.holdings[1].weight, 18);
});

test('a listing says which month or week a report covers', () => {
  assert.equal(reportPeriod({ year: 2026, period: 8, ruleType: '8. Ay' }), '2026-08');
  // January filings are on December, and KAP dates them to December's year.
  assert.equal(reportPeriod({ year: 2025, period: 12, ruleType: '12. Ay' }), '2025-12');
  // `period` is the bare number for weeks too: week 1 must never read as January.
  assert.equal(reportPeriod({ year: 2027, period: 1, ruleType: '1. Hafta' }), '2027-W01');
  assert.equal(reportPeriod({ year: 2026, period: 0, ruleType: '0. Ay' }), null);
  assert.equal(reportPeriod({}), null);
});

/** A client whose network is `answer(body)`, returning the rows for a query. */
async function withKap(answer, run, opts = {}) {
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    asked.push(body);
    return new Response(JSON.stringify(answer(body)));
  };
  try {
    return await run(new KapClient({ minIntervalMs: 0, maxRetry: 1, ...opts }), asked);
  } finally {
    globalThis.fetch = realFetch;
  }
}

const listed = (fundCode, publishDate, ruleType, disclosureIndex, attachmentCount = 1) => ({
  subject: PORTFOLIO_SUBJECT, fundCode, publishDate, ruleType, year: 2026,
  period: Number.parseInt(ruleType, 10), disclosureIndex, attachmentCount,
});

test('the month-end report wins, and a weekly one stands in where there is none', async () => {
  const rows = [
    // Newer weekly and wrong-month filings do not displace the month's own.
    listed('KHJ', '16.09.2026 18:00:00', '36. Hafta', 3),
    listed('KHJ', '08.09.2026 18:00:00', '8. Ay', 2),
    listed('KHJ', '09.09.2026 18:00:00', '7. Ay', 1),
    listed('RPD', '07.09.2026 18:00:00', '0. Ay', 5),
    listed('RPD', '04.09.2026 18:00:00', '8. Ay', 4),
    // Some 400 funds file weekly instead of monthly: the newest of those.
    listed('YTY', '09.09.2026 18:00:00', '35. Hafta', 6),
    listed('YTY', '16.09.2026 18:00:00', '36. Hafta', 7),
    // Week 8 is not August.
    listed('WKO', '16.09.2026 18:00:00', '36. Hafta', 9),
    listed('WKO', '09.09.2026 18:00:00', '8. Hafta', 8),
    // A late July report is not August's, even with nothing else to go on.
    listed('GJH', '09.09.2026 18:00:00', '7. Ay', 10),
  ];
  const best = await withKap(() => rows, (kap) => kap.latestReports(['2026-09-16'], '2026-08'));
  const got = Object.fromEntries([...best].map(([code, r]) => [code, r.disclosureIndex]));
  assert.deepEqual(got, { KHJ: 2, RPD: 4, YTY: 7, WKO: 9 });
});

test('a list KAP cut short is refused, not taken for the whole day', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kap-'));
  try {
    const full = Array.from({ length: 2000 }, (_, i) => listed(`F${i}`, '08.07.2026 13:49:47', '6. Ay', i));
    await withKap(() => full, async (kap, asked) => {
      await assert.rejects(kap.portfolioReports('2026-07-08'), /short at 2000 rows/);
      // One subject only, which is what keeps a real day well under the cap.
      assert.equal(asked[0].subjectList.length, 1);
    }, { cacheDir: dir });
    // Nor is it cached, to be believed on the next run.
    await withKap(() => full.slice(1), async (kap) => {
      assert.equal((await kap.portfolioReports('2026-07-08')).length, 1999);
    }, { cacheDir: dir });
  } finally {
    await fs.rm(dir, { recursive: true });
  }
});

test('a day still in progress is asked about again', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kap-'));
  try {
    const today = istanbulDay();
    await withKap(() => [], async (kap, asked) => {
      await kap.portfolioReports(today);
      await kap.portfolioReports(today);
      assert.equal(asked.length, 2, 'an unfinished day was cached');
      await kap.portfolioReports('2026-07-05');
      await kap.portfolioReports('2026-07-05');
      assert.equal(asked.length, 3, 'a finished day was asked for twice');
    }, { cacheDir: dir });
  } finally {
    await fs.rm(dir, { recursive: true });
  }
  // Half past ten at night UTC is already tomorrow in Istanbul.
  assert.equal(istanbulDay(new Date('2026-12-31T22:30:00Z')), '2027-01-01');
});
