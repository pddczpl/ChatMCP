// The cost per verified criterion of a proof pack (plan task pod-31, docs/PROOF-RENDER.md, "Cost per verified criterion"), worked out when a
// report is made, from what the pack already records: the cost of the whole run (`predicate.cost`) and the status of each criterion. A v0.1
// statement has no field for it, and none is added.
//
// What it is: the cost of the whole run divided by the number of criteria whose status is `evidenced`. A plain division, never what one
// criterion cost: the pack records one cost for the whole run, and nothing in it says which calls served which criterion. A criterion the
// owner accepted (`owner_accepted`) does not count: no check verified it. Only a cost that covers every call is divided: a known subtotal is
// a part of a whole nobody knows, and a share of a part would read as a share of the whole. Nothing is ever divided by zero.
//
// The numbers. The quotient is worked out exactly from the decimal digits of the pack's number as ECMAScript prints it (BigInt, never a
// floating-point division) and rounded half up to 8 decimals: the finest unit of a complete cost that a pack is made with (the Hub's cost
// ledger, lib/model-cost.mjs, keeps 8 decimals; `--cost-usd` takes at most 6; the `claude` adapter's cost, which can have more, is never
// complete), so more decimals would look more exact than what was divided. `exact` says whether the rounding changed nothing.
// A quotient above 0 that rounds to 0 has no amount, and `belowUnit` says so: it is never shown as 0. A cost of 0 is 0 per criterion,
// exactly. The amount in dong (whole dong, half up) is worked out from the same exact quotient times the caller's rate, never from the
// rounded amount; there is no built-in rate and none is fetched.
import { CRITERION_STATUS } from './pack.mjs';
import { RATE_RULES, decimalOf } from './render/text.mjs';

/** The decimals of an amount per criterion, and its unit as decimal text. */
export const COST_DECIMALS = 8;
/** Why there is no amount, in the order they are looked at: the first that holds is the reason. */
export const COST_REASONS = Object.freeze(['cost_unknown', 'cost_incomplete', 'no_verified_criterion']);
// the largest knownSubtotal of the statement's schema (lib/proof/pack.mjs)
const MAX_COST = 1e9;
const CURRENCY = /^[A-Z]{3}$/;
const STATUSES = new Set(CRITERION_STATUS);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A whole number of units of 10^-decimals as decimal text without trailing zeros: (41666667n, 8) is '0.41666667', (50000000n, 8) is '0.5'. */
function decimalText(units, decimals) {
  const padded = String(units).padStart(decimals + 1, '0');
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return fraction ? `${padded.slice(0, -decimals)}.${fraction}` : padded.slice(0, -decimals);
}

export const COST_UNIT = decimalText(1n, COST_DECIMALS);

/** `numerator / denominator` (BigInts from 0, the denominator above 0) rounded half up to a whole number. */
const halfUp = (numerator, denominator) => (numerator * 2n + denominator) / (denominator * 2n);

/** The cost of a statement's predicate: null for `unknown`, else {currency, knownSubtotal, complete} as the schema has it. */
function readCost(cost) {
  if (cost === 'unknown') return null;
  if (!isPlainObject(cost)) throw new TypeError('cost is "unknown" or {currency, knownSubtotal, complete}');
  const { currency, knownSubtotal, complete } = cost;
  if (typeof currency !== 'string' || !CURRENCY.test(currency)) throw new TypeError('cost.currency is three capital letters (ISO 4217)');
  // Number.isFinite is false for whatever is not a number (a numeric string, a BigInt)
  if (!Number.isFinite(knownSubtotal) || knownSubtotal < 0 || knownSubtotal > MAX_COST) throw new TypeError(`cost.knownSubtotal is a finite number from 0 to ${MAX_COST}`);
  if (typeof complete !== 'boolean') throw new TypeError('cost.complete is a boolean');
  return { currency, knownSubtotal, complete };
}

/** The number of criteria whose status is `evidenced`; every status must be one of the schema's. */
function countVerified(criteria) {
  if (!Array.isArray(criteria)) throw new TypeError('criteria is the list of the predicate');
  let verified = 0;
  for (const criterion of criteria) {
    if (!isPlainObject(criterion) || !STATUSES.has(criterion.status)) throw new TypeError(`a criterion's status is one of ${CRITERION_STATUS.join(', ')}`);
    if (criterion.status === 'evidenced') verified += 1;
  }
  return verified;
}

/** The caller's rate (dong per US dollar, decimal text, as readRate of ./render/text.mjs keeps it), or null (undefined is null by the default). */
function readVndRate(rate) {
  if (rate === null) return null;
  if (typeof rate !== 'string' || !RATE_RULES.rate.holds(rate)) throw new TypeError(`vndRate is ${RATE_RULES.rate.expected}`);
  return rate;
}

/** The exact quotient `digits / 10^scale / count` times `rate`, in whole dong, half up. */
function dongOf({ digits, scale }, count, rate) {
  const per = decimalOf(rate);
  const numerator = digits * per.digits;
  const denominator = 10n ** BigInt(scale + per.scale) * count;
  const dong = halfUp(numerator, denominator);
  const belowOne = dong === 0n && numerator > 0n;
  return { amount: belowOne ? null : String(dong), exact: numerator % denominator === 0n, belowOne };
}

/**
 * The cost per verified criterion of a statement's predicate: `cost` is its `cost` ("unknown" or {currency, knownSubtotal, complete}),
 * `criteria` its `criteria` (only `status` is read), `vndRate` the caller's rate in dong per US dollar (decimal text) or null.
 *
 * Returns {known, reason, currency, knownSubtotal, verified, amount, exact, belowUnit, vnd}:
 * - `verified` is the number of `evidenced` criteria; `currency` and `knownSubtotal` are the pack's own (null for an unknown cost);
 * - known: false with `reason` (COST_REASONS) when there is nothing to divide: amount, exact, belowUnit and vnd are then null;
 * - known: true: `amount` is decimal text (a point, no grouping) rounded half up to COST_DECIMALS, or null with `belowUnit` when a quotient
 *   above 0 rounds to 0; `exact` is true when the amount is the quotient itself; `vnd` is {amount (whole dong as text, or null), exact,
 *   belowOne} for a cost in US dollars with a rate, else null.
 * Throws TypeError for an input that is not what a statement holds.
 */
export function costPerCriterion(cost, criteria, { vndRate = null } = {}) {
  const read = readCost(cost);
  const verified = countVerified(criteria);
  const rate = readVndRate(vndRate);
  const base = { currency: read?.currency ?? null, knownSubtotal: read?.knownSubtotal ?? null, verified };
  const none = (reason) => ({ known: false, reason, ...base, amount: null, exact: null, belowUnit: null, vnd: null });
  if (read === null) return none('cost_unknown');
  if (!read.complete) return none('cost_incomplete');
  if (verified === 0) return none('no_verified_criterion');
  const subtotal = decimalOf(read.knownSubtotal);
  const count = BigInt(verified);
  // the quotient in units of 10^-COST_DECIMALS: digits / 10^scale / count * 10^COST_DECIMALS
  const numerator = subtotal.digits * 10n ** BigInt(COST_DECIMALS);
  const denominator = 10n ** BigInt(subtotal.scale) * count;
  const units = halfUp(numerator, denominator);
  const belowUnit = units === 0n && subtotal.digits > 0n;
  return {
    known: true, reason: null, ...base,
    amount: belowUnit ? null : decimalText(units, COST_DECIMALS),
    exact: numerator % denominator === 0n,
    belowUnit,
    vnd: rate === null || read.currency !== 'USD' ? null : dongOf(subtotal, count, rate),
  };
}
