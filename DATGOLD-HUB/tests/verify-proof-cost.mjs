// lib/proof/cost.mjs: the cost per verified criterion of a proof pack (P5 pod-31, docs/PROOF-RENDER.md, "Cost per verified criterion"),
// worked out when a report is made from what a v0.1 pack already records, and the lines of the report that say it.
//
// What it proves:
//   1. why there is no amount, in a fixed order: an unknown cost, an incomplete cost (never divided, its known subtotal kept), no
//      evidenced criterion (nothing is divided by zero, not even a cost of 0);
//   2. what counts: only `evidenced` criteria, one, two and many of them, among every other status (`owner_accepted` does not count);
//   3. the rounding: half up to 8 decimals (1e-8), the boundary at exactly half, `exact` when nothing was rounded, a quotient above 0 that
//      rounds to 0 is `belowUnit` with no amount (never 0), a cost with more decimals than 8, the smallest double; then 2,000 quotients
//      against an oracle of the suite's own (integer units of 1e-8, no decimal parsing);
//   4. very large amounts (digits a double does not hold), a known subtotal of 0;
//   5. dong: whole dong half up from the exact quotient (never from the rounded amount), only for US dollars and only at the caller's rate;
//   6. what it refuses: anything a statement does not hold, a rate that is not one;
//   7. the report: every sentence in Markdown and HTML, English and Vietnamese, the amounts in the report's own spelling, the division said
//      to be one, no amount where there is none; `chatmcp verify show --pack` prints it;
//   8. the docs say what it is, how it is rounded and what it does not claim.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CRITERION_STATUS, validateStatement } from '../lib/proof/pack.mjs';
import { COST_DECIMALS, COST_REASONS, COST_UNIT, costPerCriterion } from '../lib/proof/cost.mjs';
import { readPackFile } from '../lib/proof/cli/check.mjs';
import { main } from '../lib/proof/cli/index.mjs';
import { DICTIONARY } from '../lib/proof/render/i18n.mjs';
import { buildReport } from '../lib/proof/render/model.mjs';
import { mdText, renderMarkdown } from '../lib/proof/render/md.mjs';
import { renderHtml } from '../lib/proof/render/html.mjs';
import { REPORT_OPTIONS, packFile } from './fixtures/proof-render/fixture.mjs';

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Under the mutation runner the Hub is a copy without the repository around it; the runner says where it came from.
const REPO = path.resolve(process.env.CHATMCP_MUTATION_SOURCE ? path.resolve(process.env.CHATMCP_MUTATION_SOURCE) : HUB, '..');

let checks = 0;
const suiteStart = performance.now();
const elapsed = () => `${((performance.now() - suiteStart) / 1000).toFixed(1)} s`;
const ok = (label) => { checks += 1; console.log(`  ok - ${label} [${elapsed()}]`); };
setTimeout(() => { console.error('FAIL: the proof cost suite exceeded its own time budget'); process.exit(2); }, 120_000).unref();

const clone = (value) => JSON.parse(JSON.stringify(value));
const usd = (knownSubtotal, complete = true) => ({ currency: 'USD', knownSubtotal, complete });
/** `evidenced` criteria and then criteria of the other statuses given. */
const criteria = (evidenced, ...others) => [...Array.from({ length: evidenced }, () => ({ status: 'evidenced' })), ...others.map((status) => ({ status }))];
const per = (cost, list, options) => costPerCriterion(cost, list, options);
const UNKNOWN = { amount: null, exact: null, belowUnit: null, vnd: null };
const known = (fields) => ({ known: true, reason: null, belowUnit: false, vnd: null, ...fields });

// =====================================================================================================================
// 1. the reasons, and their order
// =====================================================================================================================
{
  assert.deepEqual([...COST_REASONS], ['cost_unknown', 'cost_incomplete', 'no_verified_criterion']);
  assert.ok(Object.isFrozen(COST_REASONS));
  assert.deepEqual([COST_DECIMALS, COST_UNIT], [8, '0.00000001']);
  assert.deepEqual(per('unknown', criteria(1)), { known: false, reason: 'cost_unknown', currency: null, knownSubtotal: null, verified: 1, ...UNKNOWN });
  assert.deepEqual(per('unknown', criteria(0, 'owner_accepted'), { vndRate: '25400' }), { known: false, reason: 'cost_unknown', currency: null, knownSubtotal: null, verified: 0, ...UNKNOWN }, 'an unknown cost comes first');
  // a known subtotal is a part of a whole nobody knows: kept as it is, never divided
  assert.deepEqual(per(usd(0.0000125, false), criteria(2), { vndRate: '25400' }), { known: false, reason: 'cost_incomplete', currency: 'USD', knownSubtotal: 0.0000125, verified: 2, ...UNKNOWN });
  assert.deepEqual(per(usd(1234.5678, false), criteria(1)), { known: false, reason: 'cost_incomplete', currency: 'USD', knownSubtotal: 1234.5678, verified: 1, ...UNKNOWN });
  assert.deepEqual(per(usd(0, false), criteria(3)), { known: false, reason: 'cost_incomplete', currency: 'USD', knownSubtotal: 0, verified: 3, ...UNKNOWN }, 'not even a subtotal of 0');
  assert.deepEqual(per({ currency: 'EUR', knownSubtotal: 7, complete: false }, criteria(0)), { known: false, reason: 'cost_incomplete', currency: 'EUR', knownSubtotal: 7, verified: 0, ...UNKNOWN }, 'an incomplete cost comes before the criteria');
  // nothing is divided by zero
  assert.deepEqual(per(usd(3), []), { known: false, reason: 'no_verified_criterion', currency: 'USD', knownSubtotal: 3, verified: 0, ...UNKNOWN }, 'no criterion at all');
  assert.deepEqual(per(usd(0), []), { known: false, reason: 'no_verified_criterion', currency: 'USD', knownSubtotal: 0, verified: 0, ...UNKNOWN }, 'not even 0 by 0');
  for (const status of CRITERION_STATUS.filter((value) => value !== 'evidenced')) {
    assert.deepEqual(per(usd(3), criteria(0, status, status)), { known: false, reason: 'no_verified_criterion', currency: 'USD', knownSubtotal: 3, verified: 0, ...UNKNOWN }, `${status} is not verified`);
  }
  assert.deepEqual(per(usd(3), criteria(0, ...CRITERION_STATUS.filter((value) => value !== 'evidenced')), { vndRate: '25400' }).reason, 'no_verified_criterion');
  ok('the reasons, in their order: an unknown cost, an incomplete one (its subtotal kept, never divided), no evidenced criterion (nothing divided by zero)');
}

// =====================================================================================================================
// 2. what counts
// =====================================================================================================================
{
  assert.deepEqual(per(usd(3), criteria(1)), known({ currency: 'USD', knownSubtotal: 3, verified: 1, amount: '3', exact: true }), 'one: the whole cost');
  assert.deepEqual(per(usd(3), criteria(2)), known({ currency: 'USD', knownSubtotal: 3, verified: 2, amount: '1.5', exact: true }), 'two');
  assert.deepEqual(per(usd(1), criteria(100)), known({ currency: 'USD', knownSubtotal: 1, verified: 100, amount: '0.01', exact: true }), 'a hundred');
  assert.deepEqual(per(usd(1), criteria(1000)), known({ currency: 'USD', knownSubtotal: 1, verified: 1000, amount: '0.001', exact: true }), 'a thousand');
  assert.deepEqual(per(usd(1234.5678), criteria(2, 'owner_accepted')), known({ currency: 'USD', knownSubtotal: 1234.5678, verified: 2, amount: '617.2839', exact: true }), 'an owner acceptance does not count');
  const mixed = criteria(0, 'owner_accepted', 'evidenced', 'failed', 'stale', 'evidenced', 'unverified', 'checks_modified', 'owner_accepted');
  assert.deepEqual(per(usd(10), mixed), known({ currency: 'USD', knownSubtotal: 10, verified: 2, amount: '5', exact: true }), 'every status beside evidenced, in any order');
  // only the status is read
  assert.deepEqual(per(usd(10), [{ status: 'evidenced', id: 'C1', checks: [] }, { status: 'failed', reasons: [{ code: 'owner_accepted' }] }]).verified, 1);
  ok('only evidenced criteria count, one, two, a hundred, a thousand, among every other status; an owner acceptance does not count');
}

// =====================================================================================================================
// 3. the rounding
// =====================================================================================================================
{
  // worked out by hand: 1/3 = 0.333333333..., 2/3 = 0.666666666..., 1.25/3 = 0.416666666..., 1/7 = 0.142857142857...
  assert.deepEqual(per(usd(1), criteria(3)), known({ currency: 'USD', knownSubtotal: 1, verified: 3, amount: '0.33333333', exact: false }));
  assert.deepEqual(per(usd(2), criteria(3)), known({ currency: 'USD', knownSubtotal: 2, verified: 3, amount: '0.66666667', exact: false }), 'rounded up');
  assert.equal(per(usd(1.25), criteria(3)).amount, '0.41666667');
  assert.equal(per(usd(1), criteria(7)).amount, '0.14285714', 'rounded down');
  // exactly half of the unit goes up; the unit itself, and three halves
  assert.deepEqual(per(usd(0.00000001), criteria(1)), known({ currency: 'USD', knownSubtotal: 1e-8, verified: 1, amount: '0.00000001', exact: true }));
  assert.deepEqual(per(usd(0.00000001), criteria(2)), known({ currency: 'USD', knownSubtotal: 1e-8, verified: 2, amount: '0.00000001', exact: false }), 'half goes up');
  assert.equal(per(usd(0.00000002), criteria(4)).amount, '0.00000001', 'half goes up');
  assert.equal(per(usd(0.00000003), criteria(2)).amount, '0.00000002', 'three halves go up');
  assert.equal(per(usd(0.00000005), criteria(2)).amount, '0.00000003', 'five halves go up');
  assert.equal(per(usd(0.0000001), criteria(4)).amount, '0.00000003', '2.5 units go up');
  assert.equal(per(usd(0.00000003), criteria(5)).amount, '0.00000001', '0.6 of the unit goes up');
  // a quotient above 0 that rounds to 0 has no amount: it is never shown as 0
  assert.deepEqual(per(usd(0.00000001), criteria(3)), known({ currency: 'USD', knownSubtotal: 1e-8, verified: 3, amount: null, exact: false, belowUnit: true }));
  assert.deepEqual(per(usd(0.00000003), criteria(7)), known({ currency: 'USD', knownSubtotal: 3e-8, verified: 7, amount: null, exact: false, belowUnit: true }));
  assert.deepEqual(per(usd(5e-324), criteria(1)), known({ currency: 'USD', knownSubtotal: 5e-324, verified: 1, amount: null, exact: false, belowUnit: true }), 'the smallest double');
  assert.deepEqual(per(usd(1.5e-9), criteria(1)), known({ currency: 'USD', knownSubtotal: 1.5e-9, verified: 1, amount: null, exact: false, belowUnit: true }), 'less than half a unit, alone');
  // a cost with more decimals than 8: the amount never has more
  assert.deepEqual(per(usd(0.30000000000000004), criteria(1)), known({ currency: 'USD', knownSubtotal: 0.30000000000000004, verified: 1, amount: '0.3', exact: false }));
  assert.equal(per(usd(0.123456785), criteria(1)).amount, '0.12345679', 'half up on the ninth decimal');
  assert.equal(per(usd(0.123456784999), criteria(1)).amount, '0.12345678');
  assert.equal(per(usd(5e-9), criteria(1)).amount, '0.00000001', 'exactly half a unit, alone');
  assert.deepEqual(per(usd(1.10000000), criteria(1)), known({ currency: 'USD', knownSubtotal: 1.1, verified: 1, amount: '1.1', exact: true }), 'no trailing zeros');
  assert.equal(per(usd(1.5), criteria(3)).amount, '0.5');

  // an oracle of the suite's own: a cost of u units of 1e-8 (15 digits at most, so the double prints them back), divided by n: the amount
  // in units is floor((2u + n) / 2n), written with the point placed by hand; exact when n divides u
  let seed = 20261208;
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
  for (let i = 0; i < 2000; i += 1) {
    // every fourth a cost of a few units, so that some quotients fall below the unit
    const units = i % 4 === 0 ? BigInt(next() % 20000) : BigInt(next()) * BigInt(next() % 46567) + BigInt(next() % 100);
    const count = 1 + (i < 1000 ? next() % 12 : next() % 5000);
    const digits = String(units).padStart(9, '0');
    const cost = Number(`${digits.slice(0, -8)}.${digits.slice(-8)}`);
    const n = BigInt(count);
    const rounded = (2n * units + n) / (2n * n);
    const got = per(usd(cost), criteria(count));
    const where = `${units} units / ${count}: ${JSON.stringify(got)}`;
    assert.equal(got.exact, units % n === 0n, where);
    assert.equal(got.belowUnit, rounded === 0n && units > 0n, where);
    if (got.belowUnit) { assert.equal(got.amount, null, where); continue; }
    const [whole, fraction = ''] = got.amount.split('.');
    assert.ok(fraction.length <= 8 && !fraction.endsWith('0') && /^(?:0|[1-9][0-9]*)$/.test(whole), where);
    assert.equal(BigInt(whole + fraction.padEnd(8, '0')), rounded, where);
  }
  ok('half up to 8 decimals: the boundary at half, exact when nothing is rounded, below the unit never 0, more decimals than 8, the smallest double; 2,000 quotients against the suite\'s own oracle');
}

// =====================================================================================================================
// 4. large amounts and zero
// =====================================================================================================================
{
  assert.deepEqual(per(usd(1e9), criteria(1)), known({ currency: 'USD', knownSubtotal: 1e9, verified: 1, amount: '1000000000', exact: true }), 'the largest cost of the schema');
  assert.deepEqual(per(usd(1e9), criteria(3)), known({ currency: 'USD', knownSubtotal: 1e9, verified: 3, amount: '333333333.33333333', exact: false }), '17 digits, more than a double holds');
  assert.equal(per(usd(1e9), criteria(12345)).amount, '81004.45524504', '1e9 / 12345 = 81004.455245038...');
  assert.deepEqual(per(usd(999999999.9999999), criteria(1)), known({ currency: 'USD', knownSubtotal: 999999999.9999999, verified: 1, amount: '999999999.9999999', exact: true }));
  assert.equal(per(usd(999999999.9999999), criteria(2)).amount, '499999999.99999995');
  // 0 is a true zero, not a rounded one
  for (const count of [1, 2, 3]) assert.deepEqual(per(usd(0), criteria(count)), known({ currency: 'USD', knownSubtotal: 0, verified: count, amount: '0', exact: true }), `0 by ${count}`);
  assert.deepEqual(per(usd(0), criteria(2), { vndRate: '25400' }).vnd, { amount: '0', exact: true, belowOne: false });
  assert.deepEqual(per(usd(-0), criteria(1)).amount, '0');
  ok('very large amounts (digits a double does not hold) and a known subtotal of 0 (a true zero, in dong too)');
}

// =====================================================================================================================
// 5. dong
// =====================================================================================================================
{
  // 1234.5678 * 25400 / 2 = 15,679,011.06; 3 * 25400 / 2 = 38,100; 1 * 25400 / 3 = 8,466.67
  assert.deepEqual(per(usd(1234.5678), criteria(2), { vndRate: '25400' }).vnd, { amount: '15679011', exact: false, belowOne: false });
  assert.deepEqual(per(usd(3), criteria(2), { vndRate: '25400' }).vnd, { amount: '38100', exact: true, belowOne: false });
  assert.deepEqual(per(usd(1), criteria(3), { vndRate: '25400' }).vnd, { amount: '8467', exact: false, belowOne: false });
  assert.deepEqual(per(usd(2), criteria(1), { vndRate: '25400.5' }).vnd, { amount: '50801', exact: true, belowOne: false }, 'a rate with decimals');
  assert.deepEqual(per(usd(1), criteria(4), { vndRate: '0.0002' }).vnd, { amount: null, exact: false, belowOne: true }, '0.00005 dong');
  assert.deepEqual(per(usd(0.00002), criteria(1), { vndRate: '25000' }).vnd, { amount: '1', exact: false, belowOne: false }, 'half a dong goes up');
  assert.deepEqual(per(usd(0.00001), criteria(1), { vndRate: '25400' }), known({ currency: 'USD', knownSubtotal: 0.00001, verified: 1, amount: '0.00001', exact: true, vnd: { amount: null, exact: false, belowOne: true } }), 'less than half a dong');
  assert.deepEqual(per(usd(1e9), criteria(1), { vndRate: '99999999.9999' }).vnd, { amount: '99999999999900000', exact: true, belowOne: false }, 'past the largest safe integer, exactly');
  // from the exact quotient: 1e-8 / 2 is 0.5e-8 USD, so 0.499999995 dong at 99,999,999 (less than 1 VND), though the amount shown is 1e-8 USD
  assert.deepEqual(per(usd(0.00000001), criteria(2), { vndRate: '99999999' }), known({ currency: 'USD', knownSubtotal: 1e-8, verified: 2, amount: '0.00000001', exact: false, vnd: { amount: null, exact: false, belowOne: true } }));
  assert.deepEqual(per(usd(0.00000001), criteria(3), { vndRate: '99999999' }).vnd, { amount: null, exact: false, belowOne: true }, 'an amount below the unit still has its dong');
  assert.deepEqual(per(usd(0.00000001), criteria(3), { vndRate: '99999999.9999' }).vnd.belowOne, true);
  assert.deepEqual(per(usd(0.00000003), criteria(2), { vndRate: '99999999' }), known({ currency: 'USD', knownSubtotal: 3e-8, verified: 2, amount: '0.00000002', exact: false, vnd: { amount: '1', exact: false, belowOne: false } }), '1.4999999 dong, not 2 from the 2e-8 USD shown');
  // only US dollars, only at a rate given
  assert.deepEqual(per({ currency: 'EUR', knownSubtotal: 2, complete: true }, criteria(2), { vndRate: '25400' }), known({ currency: 'EUR', knownSubtotal: 2, verified: 2, amount: '1', exact: true }), 'a rate for dollars is not one for euros');
  assert.deepEqual(per({ currency: 'JPY', knownSubtotal: 1000, complete: true }, criteria(3)), known({ currency: 'JPY', knownSubtotal: 1000, verified: 3, amount: '333.33333333', exact: false }), '8 decimals whatever the currency');
  assert.equal(per(usd(3), criteria(2)).vnd, null, 'no rate, no dong');
  assert.equal(per(usd(3), criteria(2), {}).vnd, null);
  assert.equal(per(usd(3), criteria(2), { vndRate: null }).vnd, null);
  assert.equal(per(usd(3), criteria(2), { vndRate: undefined }).vnd, null);
  ok('dong: whole dong half up from the exact quotient (not from the rounded amount), past the largest safe integer; only US dollars, only at a rate given');
}

// =====================================================================================================================
// 6. what it refuses
// =====================================================================================================================
{
  // each refusal by its own words, so that a guard that is gone is not hidden by a TypeError thrown further on
  const refused = (fn, message, label) => assert.throws(fn, (error) => error instanceof TypeError && message.test(error.message), label);
  const shown = (value) => String(JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? `${item}n` : item instanceof Set ? `Set(${JSON.stringify([...item])})` : item)));
  const costs = {
    '^cost is "unknown" or': [null, undefined, 'Unknown', '', 3, [], [usd(1)], Object.assign([], usd(1))],
    '^cost\\.currency is': [{ currency: 'usd', knownSubtotal: 1, complete: true }, { currency: 'USDX', knownSubtotal: 1, complete: true }, { currency: 'aUSD', knownSubtotal: 1, complete: true },
      { currency: 'US', knownSubtotal: 1, complete: true }, { currency: 840, knownSubtotal: 1, complete: true }, { currency: ['USD'], knownSubtotal: 1, complete: true }, { knownSubtotal: 1, complete: true }],
    '^cost\\.knownSubtotal is': [usd(-1), usd(-1e-9), usd(1e9 + 1), usd(1000000000.0000001), usd(NaN), usd(Infinity), usd(-Infinity), usd('1'), usd(null), usd(10n), usd([5])],
    '^cost\\.complete is': [{ currency: 'USD', knownSubtotal: 1, complete: 'yes' }, { currency: 'USD', knownSubtotal: 1, complete: 1 }, { currency: 'USD', knownSubtotal: 1 }],
  };
  for (const [message, values] of Object.entries(costs)) for (const cost of values) refused(() => per(cost, criteria(1)), new RegExp(message), `the cost ${shown(cost)}`);
  const lists = {
    '^criteria is the list': [null, undefined, {}, 'evidenced', new Set([{ status: 'evidenced' }])],
    "^a criterion's status is one of": [[null], [undefined], ['evidenced'], [{}], [{ status: 'done' }], [{ status: 'Evidenced' }], [[{ status: 'evidenced' }]],
      [Object.assign([], { status: 'evidenced' })], [{ status: 'evidenced' }, { status: 'passed' }]],
  };
  for (const [message, values] of Object.entries(lists)) for (const list of values) refused(() => per(usd(1), list), new RegExp(message), `the criteria ${shown(list)}`);
  refused(() => per('unknown', [{ status: 'done' }]), /^a criterion's status/, 'the criteria are read whatever the cost');
  const rates = [25400, 0, '', '0', '0.0', '-1', '1e5', '25,400', ' 25400', '100000000', '25400.12345', '025400', { rate: '25400' }, ['25400'], true];
  for (const vndRate of rates) refused(() => per(usd(1), criteria(1), { vndRate }), /^vndRate is dong per US dollar/, `the rate ${JSON.stringify(vndRate)}`);
  refused(() => per('unknown', criteria(1), { vndRate: 25400 }), /^vndRate is/, 'the rate is read whatever the cost');
  for (const vndRate of ['0.0001', '1', '25400', '99999999.9999']) assert.doesNotThrow(() => per(usd(1), criteria(1), { vndRate }), vndRate);
  assert.doesNotThrow(() => per(usd(1e9), criteria(1)));
  assert.doesNotThrow(() => per(usd(0), criteria(1)));
  const count = (groups) => Object.values(groups).flat().length;
  ok(`what it refuses, each in its own words: ${count(costs)} costs, ${count(lists)} lists of criteria and ${rates.length} rates that a statement or a caller does not hold`);
}

// =====================================================================================================================
// 7. the report
// =====================================================================================================================
const READ = readPackFile(fs.readFileSync(packFile('evidenced')));
const VND = REPORT_OPTIONS.evidenced.vnd;
// the hostile pack has a criterion of every status: one of each is the model of the criteria of a variant
const HOSTILE = readPackFile(fs.readFileSync(packFile('hostile'))).statement;
const MODELS = new Map(HOSTILE.predicate.criteria.map((criterion) => [criterion.status, criterion]));
/** The hostile pack's statement with `cost` and criteria of the statuses given, asserted valid. */
function statementWith(cost, statuses) {
  assert.deepEqual([...MODELS.keys()].sort(), [...CRITERION_STATUS].sort(), '(premise) a model criterion of every status');
  const statement = clone(HOSTILE);
  statement.predicate.cost = cost;
  statement.predicate.criteria = statuses.map((status, index) => ({ ...clone(MODELS.get(status)), id: `c${index + 1}` }));
  const checked = validateStatement(statement);
  assert.ok(checked.valid, `(premise) the variant is a valid statement: ${JSON.stringify(checked.errors.slice(0, 3))}`);
  return statement;
}
// a placeholder stands for a number, with its currency or not, so that one sentence is never read as another ("about" and "more than" are words)
const says = (key, lang = 'en') => new RegExp(mdText(DICTIONARY[lang][key]).split(/\\?\{[a-zA-Z]+\\?\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[0-9.,]+(?: [A-Z]{3})?'));
/** The Cost section of the Markdown report. */
function costMd(source, { lang = 'en', vnd = null } = {}) {
  const body = renderMarkdown(buildReport(source, { lang, vnd })).text;
  const title = `### ${DICTIONARY[lang]['section.cost']}\n`;
  const at = body.indexOf(title);
  assert.ok(at >= 0, 'the report has a Cost section');
  const end = body.indexOf('\n### ', at + 4);
  return body.slice(at, end < 0 ? body.length : end);
}
const PER = Object.keys(DICTIONARY.en).filter((key) => key.startsWith('cost.per.'));
// the words themselves, written here apart from the dictionary
const WORDS = {
  en: {
    meaning: 'This is a plain division: it does not say what any one criterion cost, because the pack records one cost for the whole run. Only evidenced criteria count; a criterion the owner accepted was not verified by its checks.',
    cost_unknown: 'Cost per verified criterion: unknown, because the cost of the run is unknown.',
    cost_incomplete: 'Cost per verified criterion: unknown. The known subtotal does not cover every call, and a part of a cost is not divided as if it were the whole.',
    no_verified_criterion: 'Cost per verified criterion: none, because no criterion is evidenced (a criterion the owner accepted does not count). The cost is not divided by zero.',
  },
  vi: {
    meaning: 'Đây chỉ là một phép chia: nó không cho biết từng tiêu chí tốn bao nhiêu, vì gói chỉ ghi một chi phí cho toàn bộ lần chạy. Chỉ tính các tiêu chí có bằng chứng; tiêu chí do chủ dự án chấp nhận thì chưa được lệnh kiểm tra nào kiểm chứng.',
    cost_unknown: 'Chi phí cho mỗi tiêu chí được kiểm chứng: không rõ, vì không rõ chi phí của lần chạy.',
    cost_incomplete: 'Chi phí cho mỗi tiêu chí được kiểm chứng: không rõ. Phần chi phí đã biết không gồm mọi lời gọi, và một phần của chi phí thì không đem chia như thể đó là toàn bộ.',
    no_verified_criterion: 'Chi phí cho mỗi tiêu chí được kiểm chứng: không có, vì không tiêu chí nào có bằng chứng (tiêu chí do chủ dự án chấp nhận không được tính). Chi phí không đem chia cho 0.',
  },
};
/** The keys of the cost-per-criterion texts that the section holds. */
const perKeys = (section, lang = 'en') => PER.filter((key) => says(key, lang).test(section)).sort();
{
  assert.deepEqual(PER.sort(), ['cost.per.cost_incomplete', 'cost.per.cost_unknown', 'cost.per.exact', 'cost.per.meaning', 'cost.per.no_verified_criterion', 'cost.per.rounded', 'cost.per.small', 'cost.per.vnd', 'cost.per.vnd_small'].sort());
  assert.ok(!Object.hasOwn(DICTIONARY.en, 'cost.per_criterion'), 'the placeholder of pod-30 is gone');
  for (const reason of COST_REASONS) assert.ok(PER.includes(`cost.per.${reason}`), `a sentence for ${reason}`);

  // the pack itself: 1,234.5678 USD for the whole run, two evidenced criteria and one the owner accepted
  const checked = { ...READ, packChecked: true };
  const en = costMd(checked, { vnd: VND });
  assert.deepEqual(perKeys(en), ['cost.per.exact', 'cost.per.meaning', 'cost.per.vnd']);
  assert.ok(en.includes('Cost per verified criterion: 617.2839 USD, the cost of the whole run divided by the number of evidenced criteria (2).'), en);
  assert.ok(en.includes('In Vietnamese dong: 15,679,011 VND per verified criterion, at the rate above.'), en);
  assert.ok(en.indexOf('617.2839') > en.indexOf('31,358,022 VND'), 'after the cost of the whole run');
  const vi = costMd(checked, { vnd: VND, lang: 'vi' });
  assert.deepEqual(perKeys(vi, 'vi'), ['cost.per.exact', 'cost.per.meaning', 'cost.per.vnd']);
  assert.ok(vi.includes('Chi phí cho mỗi tiêu chí được kiểm chứng: 617,2839 USD, tức chi phí của toàn bộ lần chạy chia cho số tiêu chí có bằng chứng (2).'), vi);
  assert.ok(vi.includes('Quy ra đồng Việt Nam: 15.679.011 VND cho mỗi tiêu chí được kiểm chứng, theo tỷ giá nêu trên.'), vi);
  assert.deepEqual(perKeys(costMd(checked)), ['cost.per.exact', 'cost.per.meaning'], 'without a rate there is no dong per criterion');
  const page = renderHtml(buildReport(checked, { lang: 'en', vnd: VND })).text;
  // on the page the amounts are paragraphs, and what qualifies them a note
  assert.ok(page.includes('<p>Cost per verified criterion: 617.2839 USD, the cost of the whole run divided by the number of evidenced criteria (2).</p>'), 'the page says it too');
  assert.ok(page.includes('<p>In Vietnamese dong: 15,679,011 VND per verified criterion, at the rate above.</p>'));
  assert.ok(page.includes(`<p class="note">${WORDS.en.meaning}</p>`));
  const missing = renderHtml(buildReport({ statement: statementWith(usd(3, false), ['evidenced']) }, { lang: 'en' })).text;
  assert.ok(missing.includes(`<p class="note">${WORDS.en.cost_incomplete}</p>`), 'a missing amount is a note');
  assert.ok(renderHtml(buildReport(checked, { lang: 'vi', vnd: VND })).text.includes('617,2839 USD, tức chi phí'));

  // rounded, below the unit, below one dong, large, zero
  const alone = (cost, statuses) => ({ statement: statementWith(cost, statuses) });
  const three = ['evidenced', 'evidenced', 'evidenced'];
  const rounded = costMd(alone(usd(1), three));
  assert.deepEqual(perKeys(rounded), ['cost.per.meaning', 'cost.per.rounded']);
  assert.ok(rounded.includes('Cost per verified criterion: about 0.33333333 USD (rounded half up to 0.00000001 USD), the cost of the whole run divided by the number of evidenced criteria (3).'), rounded);
  assert.ok(costMd(alone(usd(1), three), { lang: 'vi' }).includes('khoảng 0,33333333 USD (làm tròn tới 0,00000001 USD, từ nửa đơn vị trở lên thì làm tròn lên)'));
  const small = costMd(alone(usd(0.00000001), three), { vnd: { ...VND, rate: '99999999' } });
  assert.deepEqual(perKeys(small), ['cost.per.meaning', 'cost.per.small', 'cost.per.vnd_small']);
  assert.ok(small.includes('Cost per verified criterion: more than 0 but less than 0.00000001 USD, the cost of the whole run divided by the number of evidenced criteria (3).'), small);
  assert.ok(small.includes('In Vietnamese dong: less than 1 VND per verified criterion, at the rate above.'));
  assert.doesNotMatch(small.slice(small.indexOf('Cost per verified')), /: 0 USD|\b0\.00000000/, 'never 0');
  assert.ok(costMd(alone(usd(0.00000001), three), { lang: 'vi' }).includes('lớn hơn 0 nhưng chưa tới 0,00000001 USD'));
  const large = costMd(alone(usd(1e9), three), { vnd: { ...VND, rate: '99999999.9999' }, lang: 'vi' });
  assert.ok(large.includes('khoảng 333.333.333,33333333 USD'), large);
  assert.ok(large.includes('Quy ra đồng Việt Nam: 33.333.333.333.300.000 VND cho mỗi tiêu chí'), large);
  const zero = costMd(alone(usd(0), ['evidenced', 'failed']), { vnd: VND });
  assert.deepEqual(perKeys(zero), ['cost.per.exact', 'cost.per.meaning', 'cost.per.vnd']);
  assert.ok(zero.includes('Cost per verified criterion: 0 USD, the cost of the whole run divided by the number of evidenced criteria (1).'));
  assert.ok(zero.includes('In Vietnamese dong: 0 VND per verified criterion'));
  const euro = costMd(alone({ currency: 'EUR', knownSubtotal: 2, complete: true }, ['evidenced', 'evidenced']), { vnd: VND });
  assert.deepEqual(perKeys(euro), ['cost.per.exact', 'cost.per.meaning'], 'no dong for euros');
  assert.ok(euro.includes('Cost per verified criterion: 1 EUR,'));
  assert.ok(costMd(alone(usd(1.5), three)).includes('Cost per verified criterion: 0.5 USD, the cost'), 'exact needs no "about"');

  // no amount where there is none: the reason, as a sentence, and nothing divided
  const unknown = costMd(alone('unknown', three), { vnd: VND });
  assert.deepEqual(perKeys(unknown), ['cost.per.cost_unknown']);
  const incomplete = costMd(alone(usd(3, false), three), { vnd: VND });
  assert.deepEqual(perKeys(incomplete), ['cost.per.cost_incomplete']);
  assert.doesNotMatch(incomplete, /criterion: [0-9]|about [0-9]|per verified criterion, at the rate/, 'a part of a cost is not divided');
  const none = costMd(alone(usd(3), ['owner_accepted', 'failed', 'stale']), { vnd: VND });
  assert.deepEqual(perKeys(none), ['cost.per.no_verified_criterion']);
  assert.doesNotMatch(none, /criterion: [0-9]|about [0-9]|Infinity|NaN/);
  assert.ok(en.includes(WORDS.en.meaning) && vi.includes(WORDS.vi.meaning), 'said to be a plain division, in both languages');
  for (const lang of ['en', 'vi']) {
    const cases = [['cost_unknown', alone('unknown', three)], ['cost_incomplete', alone(usd(3, false), three)], ['no_verified_criterion', alone(usd(3), [])]];
    for (const [reason, source] of cases) {
      const section = costMd(source, { lang });
      assert.deepEqual(perKeys(section, lang), [`cost.per.${reason}`], `${lang} ${reason}`);
      assert.ok(section.includes(WORDS[lang][reason]), `${lang} ${reason}: ${section}`);
    }
  }
  for (const section of [en, rounded, small, zero, unknown, incomplete, none]) assert.doesNotMatch(section, /^\|/m, 'a sentence, never a table');

  // chatmcp verify show --pack prints it
  const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'proof-cost-suite-')));
  try {
    const file = path.join(scratch, 'evidenced.pack.json');
    fs.copyFileSync(packFile('evidenced'), file);
    const chunks = [];
    const sink = { write: (chunk, done) => { chunks.push(Buffer.from(chunk)); done?.(); } };
    const errors = [];
    const status = await main(['verify', 'show', '--pack', file, '--vnd-rate', VND.rate, '--vnd-rate-date', VND.date, '--vnd-rate-source', VND.source],
      { stdout: sink, stderr: { write: (chunk, done) => { errors.push(String(chunk)); done?.(); } }, cwd: scratch, env: { ...process.env, CHATMCP_STATE_DIR: path.join(scratch, 'state') } });
    const printed = Buffer.concat(chunks).toString('utf8');
    assert.deepEqual([status, errors.join('')], [0, '']);
    assert.ok(printed.includes('Cost per verified criterion: 617.2839 USD, the cost of the whole run divided by the number of evidenced criteria (2).'), printed.slice(-2000));
    assert.ok(printed.includes('In Vietnamese dong: 15,679,011 VND per verified criterion, at the rate above.'));
  } finally { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }); }
  ok('the report: every sentence in Markdown and HTML, English and Vietnamese, amounts in the report\'s spelling, the division said to be one, no amount where there is none; chatmcp verify show --pack prints it');
}

// =====================================================================================================================
// 8. the docs
// =====================================================================================================================
{
  const doc = fs.readFileSync(path.join(REPO, 'docs', 'PROOF-RENDER.md'), 'utf8').replace(/\r\n/g, '\n');
  for (const phrase of ['Cost per verified criterion', 'lib/proof/cost.mjs', '`owner_accepted`', 'half up', COST_UNIT, 'plain division', ...COST_REASONS.map((reason) => `\`${reason}\``)]) assert.ok(doc.includes(phrase), `docs/PROOF-RENDER.md mentions ${phrase}`);
  assert.doesNotMatch(doc, /cost per verified criterion is not recorded in this pack/i, 'the placeholder of pod-30 is gone from the doc');
  const cli = fs.readFileSync(path.join(REPO, 'docs', 'PROOF-CLI.md'), 'utf8');
  assert.match(cli, /cost per verified criterion/i, 'docs/PROOF-CLI.md says show prints it');
  const dev = fs.readFileSync(path.join(REPO, 'docs', 'DEVELOPMENT.md'), 'utf8');
  assert.ok(dev.includes('`verify-proof-cost`') && dev.includes('tests/mutation/proof-cost.json'), 'docs/DEVELOPMENT.md lists the suite and its mutation list');
  ok('the docs: what it is, how it is rounded, what it does not claim; the CLI doc and the list of suites');
}

console.log(`verify-proof-cost: ${checks} checks passed in ${elapsed()}`);
