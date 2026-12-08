// What the Proof tab shows of a proof pack and of the acceptance file (P5 pod-34; the routes: docs/PROOF-HUB-API.md, the statement: docs/spec/agent-change-v0.1.md).
// Pure: the components draw these and the tests read them. The page shows what the Hub answers and nothing it guesses: a status this page does not know is
// "unknown", never a pass, and evidence about a tree that is not the one on disk any more is stale.

import type { TaskProof } from '../types/index';

// ---- the answers of the Hub ------------------------------------------------------------------------------------------------------------------------

export interface TreeIds { treeAlgorithm: string; objectFormat: string; tree: string }

/** `tree=current`: the files compared with the pack's final tree when the page asked. */
export interface CurrentTree { state: 'same' | 'changed' | 'unknown'; reason: string | null; tree: TreeIds | null; at: string }

export interface ProofCheck {
  index: number; run: string; cwd: string; commandSha256: string; expectExit: number; repeat: number; result: string; passes: number; receipts: number[];
}
export interface ProofReason { code: string; check: number | null; detail: string | null }
export interface ProofCriterion { id: string; kind: 'checks' | 'manual'; status: string; checks: ProofCheck[]; reasons: ProofReason[]; omittedReasons: number }
export interface ProofReceipt {
  seq: number; hash: string; ts: string; command: string; commandTruncated: boolean; commandSha256: string; cwd: string; shell: string;
  exit: number | null; signal: string | null; timedOut: boolean; cancelled: boolean; durationMs: number;
  treeBefore: TreeIds | null; treeAfter: TreeIds | null;
}
export interface ProofStatement {
  _type: string;
  subject: Array<{ name: string; digest: Record<string, string> }>;
  predicateType: string;
  predicate: Record<string, any> & {
    criteria: ProofCriterion[];
    trees: { before: Record<string, any>; after: Record<string, any> };
    acceptance: { baselineSha256: string; trusted: boolean; edited: boolean };
    checkChanges: { reported: boolean; checksModified: boolean };
    lockfiles: Array<{ path: string; status: string; sha256Before: string | null; sha256After: string | null }>;
    ledger: { present: boolean; verified: boolean; records: number; brokenAt: number | null; reason: string | null; omittedReceipts: number; omittedUncertain: number };
    uncertain: Array<{ seq: number; reason: string }>;
  };
}
/** GET /api/tasks/:id/proof (json): the statement without its receipts, and a page of them. */
export interface ProofAnswer {
  format: string; taskId: string; run: number; at: string; digest: string; proof: TaskProof;
  statement: ProofStatement;
  receipts: { total: number; omitted: number; from: number; limit: number; next: number | null; items: ProofReceipt[] };
  files: Array<{ name: string; bytes: number; sha256: string }>;
  current: CurrentTree | null;
  masked: boolean;
}

/** GET /api/proof/acceptance: the acceptance file of the open project as it is on disk now. */
export interface AcceptanceAnswer {
  format: string; file: string; state: 'present' | 'missing' | 'outside' | 'too_large' | 'invalid'; sha256: string | null; bytes: number | null;
  trusted: boolean; approvedBy: string | null; at: string | null;
  criteria: Array<{
    id: string; text: string; masked: boolean;
    checks: Array<{ run: string; cwd: string; timeout: number; expectExit: number; repeat: number; masked: boolean }>;
    manual: { note: string | null; inspect: string[]; masked: boolean } | null;
  }>;
  protected: Array<{ path: string; masked: boolean }>;
  setup: Array<{ run: string; masked: boolean }>;
  problem: { line: number | null; reason: string } | null;
  masked: boolean;
}

// ---- statuses and the verdict ----------------------------------------------------------------------------------------------------------------------

export type CriterionStatus = 'evidenced' | 'owner_accepted' | 'unverified' | 'failed' | 'stale' | 'checks_modified';
export type ProofVerdict = 'no_criteria' | 'failed' | 'checks_modified' | 'evidenced' | 'accepted' | 'not_evidenced';
/** How a status reads: a pass, a warning, a failure, or nothing known. */
export type Tone = 'pass' | 'warn' | 'fail' | 'neutral';

// In the order of the spec (CRITERION_STATUS of lib/proof/pack.mjs): the chips of the head follow it.
const STATUS_TONE: Record<CriterionStatus, Tone> = { evidenced: 'pass', owner_accepted: 'pass', unverified: 'warn', failed: 'fail', stale: 'warn', checks_modified: 'fail' };
export const CRITERION_STATUSES = Object.keys(STATUS_TONE) as CriterionStatus[];
// The verdict of docs/PROOF-RENDER.md ("The verdict") and how a report shows it.
const VERDICT_TONE: Record<ProofVerdict, Tone> = { no_criteria: 'warn', failed: 'fail', checks_modified: 'fail', evidenced: 'pass', accepted: 'pass', not_evidenced: 'warn' };
export const PROOF_VERDICTS = Object.keys(VERDICT_TONE) as ProofVerdict[];

const has = (table: object, key: unknown): key is string => typeof key === 'string' && Object.hasOwn(table, key);

/** A status of the spec, or `unknown` for anything else (a newer Hub, a damaged answer): never shown as a pass. */
export function criterionStatus(value: unknown): CriterionStatus | 'unknown' {
  return has(STATUS_TONE, value) ? value as CriterionStatus : 'unknown';
}

/** Whether the files on disk are known to be another tree than the pack's final one. */
const filesChanged = (current: CurrentTree | null | undefined) => current?.state === 'changed';

/**
 * What a criterion is shown as now: the pack's status, but evidence (a pass or the owner's acceptance) of a tree that is not on disk any more is stale. A failure
 * stays a failure and modified checks stay modified: what went wrong on an earlier tree is not hidden by a later change of the files.
 */
export function shownStatus(status: unknown, current: CurrentTree | null | undefined): CriterionStatus | 'unknown' {
  const known = criterionStatus(status);
  return filesChanged(current) && STATUS_TONE[known as CriterionStatus] === 'pass' ? 'stale' : known;
}

export const statusTone = (status: CriterionStatus | 'unknown'): Tone => (status === 'unknown' ? 'neutral' : STATUS_TONE[status]);

export function proofVerdict(value: unknown): ProofVerdict | 'unknown' {
  return has(VERDICT_TONE, value) ? value as ProofVerdict : 'unknown';
}

/** The verdict shown now: a pass about a tree that is not on disk any more is no pass. */
export function shownVerdict(verdict: unknown, current: CurrentTree | null | undefined): ProofVerdict | 'unknown' {
  const known = proofVerdict(verdict);
  return filesChanged(current) && VERDICT_TONE[known as ProofVerdict] === 'pass' ? 'not_evidenced' : known;
}

export const verdictTone = (verdict: ProofVerdict | 'unknown'): Tone => (verdict === 'unknown' ? 'neutral' : VERDICT_TONE[verdict]);

/**
 * The verdict of a pack's criteria, by the rule of the reports (verdictOf of lib/proof/render/model.mjs): none, else a failure, else modified checks, else every
 * criterion evidenced or accepted by the owner, else not evidenced. A status this page does not know counts as open, never as a pass.
 */
export function packVerdict(criteria: Array<{ status: unknown }> | null | undefined): ProofVerdict {
  const list = Array.isArray(criteria) ? criteria : [];
  const count = (status: CriterionStatus) => list.filter((criterion) => criterion?.status === status).length;
  const accepted = count('owner_accepted');
  if (list.length === 0) return 'no_criteria';
  if (count('failed') > 0) return 'failed';
  if (count('checks_modified') > 0) return 'checks_modified';
  if (list.length - count('evidenced') - accepted === 0) return accepted > 0 ? 'accepted' : 'evidenced';
  return 'not_evidenced';
}

/** The variant of a Badge for a tone. */
export const BADGE_OF: Record<Tone, 'success' | 'warning' | 'danger' | 'neutral'> = { pass: 'success', warn: 'warning', fail: 'danger', neutral: 'neutral' };

/** The number of criteria shown with each status now (the chips of the head), in the order of the spec. */
export function statusCounts(criteria: Array<{ status: unknown }>, current: CurrentTree | null | undefined): Array<{ status: CriterionStatus | 'unknown'; count: number }> {
  const counts = new Map<CriterionStatus | 'unknown', number>();
  for (const criterion of criteria) {
    const status = shownStatus(criterion.status, current);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return [...CRITERION_STATUSES, 'unknown' as const].filter((status) => counts.has(status)).map((status) => ({ status, count: counts.get(status) as number }));
}

// ---- which pack, and the files now -----------------------------------------------------------------------------------------------------------------

export type PackChoice =
  | { kind: 'pack'; run: number; earlier: boolean }
  | { kind: 'building' }
  | { kind: 'none'; reason: string | null }
  | { kind: 'not_recorded' };

const wholeFrom = (value: unknown, least: number): value is number => Number.isSafeInteger(value) && (value as number) >= least;

/**
 * Which pack the tab asks for: the last run's when it is ready, else the earlier run's the task names (said as earlier), else none and why. A task of an older Hub,
 * one that has not run and one of the Companion have no summary: nothing is asked for.
 */
export function packChoice(proof: TaskProof | null | undefined): PackChoice {
  if (!proof || typeof proof !== 'object') return { kind: 'not_recorded' };
  if (proof.status === 'ready' && wholeFrom(proof.run, 1)) return { kind: 'pack', run: proof.run, earlier: false };
  if (proof.earlier && wholeFrom(proof.earlier.run, 1)) return { kind: 'pack', run: proof.earlier.run, earlier: true };
  if (proof.status === 'building') return { kind: 'building' };
  return { kind: 'none', reason: typeof proof.reason === 'string' ? proof.reason : null };
}

export type Freshness = 'same' | 'changed' | 'unknown' | 'not_checked';

/** The banner over the criteria: whether the files were compared with the pack's final tree, and what came of it. */
export function freshnessOf(current: CurrentTree | null | undefined): { kind: Freshness; reason: string | null } {
  if (!current || typeof current !== 'object') return { kind: 'not_checked', reason: null };
  if (current.state === 'same' || current.state === 'changed') return { kind: current.state, reason: null };
  return { kind: 'unknown', reason: typeof current.reason === 'string' ? current.reason : null };
}

// ---- trees and receipts ----------------------------------------------------------------------------------------------------------------------------

const TREE_ID = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;

/** The key a tree is compared by (algorithm, object format, id: two ids compare only within one algorithm), or null without a whole id. */
export function treeKey(ids: Partial<TreeIds> | null | undefined): string | null {
  if (!ids || typeof ids.tree !== 'string' || !TREE_ID.test(ids.tree) || typeof ids.treeAlgorithm !== 'string' || typeof ids.objectFormat !== 'string') return null;
  return `${ids.treeAlgorithm}:${ids.objectFormat}:${ids.tree}`;
}

/** The first twelve digits of a tree id or a digest, or null for anything that is not one. */
export const shortId = (id: unknown): string | null => (typeof id === 'string' && TREE_ID.test(id) ? id.slice(0, 12) : null);

/** The pack's final tree: the subject `workspace-tree-after` with the algorithm and object format of `predicate.trees.after`; null when one of them is missing. */
export function finalTree(statement: Pick<ProofStatement, 'subject' | 'predicate'> | null | undefined): TreeIds | null {
  const subject = statement?.subject?.find?.((item) => item?.name === 'workspace-tree-after');
  const after = statement?.predicate?.trees?.after;
  const ids = { treeAlgorithm: after?.treeAlgorithm, objectFormat: after?.objectFormat, tree: subject?.digest?.gitTree };
  return treeKey(ids) ? ids as TreeIds : null;
}

/** Where a run of a check stood to the final tree (the strict pass rule of the spec: a pass counts only when it started and ended on it). */
export type ReceiptPlace = 'final' | 'left_final' | 'other' | 'unknown';

export function receiptPlace(receipt: Pick<ProofReceipt, 'treeBefore' | 'treeAfter'>, final: TreeIds | null): ReceiptPlace {
  const finalKey = treeKey(final);
  const before = treeKey(receipt?.treeBefore);
  if (!finalKey || !before) return 'unknown';
  if (before === finalKey) return treeKey(receipt.treeAfter) === finalKey ? 'final' : 'left_final';
  // another tree of the same algorithm and object format; ids of another algorithm say nothing either way
  return receipt.treeBefore?.treeAlgorithm === final?.treeAlgorithm && receipt.treeBefore?.objectFormat === final?.objectFormat ? 'other' : 'unknown';
}

/** The tree a receipt is shown with: the one it ended on, else the one it started on. */
export const receiptTree = (receipt: Pick<ProofReceipt, 'treeBefore' | 'treeAfter'>): string | null => shortId(receipt?.treeAfter?.tree) ?? shortId(receipt?.treeBefore?.tree);

/**
 * The exit code a run had to give: the expected exit of the checks whose result lists its seq, when they agree. Null when no check lists it (a run the pack's criteria
 * do not rest on) or when two checks that list it expect different codes.
 */
export function expectedExitOf(seq: number, criteria: ProofCriterion[]): number | null {
  const expected = new Set<number>();
  for (const criterion of criteria ?? []) for (const check of criterion?.checks ?? []) if (check?.receipts?.includes?.(seq) && Number.isInteger(check.expectExit)) expected.add(check.expectExit);
  return expected.size === 1 ? [...expected][0] : null;
}

export type OutcomeKind = 'passed' | 'failed' | 'timed_out' | 'cancelled' | 'signal' | 'exit' | 'no_exit';

/** What one run of a check did, and whether that is the pass its check asks for. A time-out, a stop or a signal is never a pass, whatever the exit code. */
export function receiptOutcome(receipt: Pick<ProofReceipt, 'exit' | 'signal' | 'timedOut' | 'cancelled'>, expectExit: number | null): { kind: OutcomeKind; tone: Tone } {
  if (receipt.timedOut === true) return { kind: 'timed_out', tone: 'fail' };
  if (receipt.cancelled === true) return { kind: 'cancelled', tone: 'warn' };
  if (typeof receipt.signal === 'string' && receipt.signal) return { kind: 'signal', tone: 'fail' };
  if (!Number.isInteger(receipt.exit)) return { kind: 'no_exit', tone: 'neutral' };
  if (expectExit === null) return { kind: 'exit', tone: 'neutral' };
  return receipt.exit === expectExit ? { kind: 'passed', tone: 'pass' } : { kind: 'failed', tone: 'fail' };
}

// ---- tamper flags ----------------------------------------------------------------------------------------------------------------------------------

export type FlagCode = 'checks_modified' | 'check_changes_unknown' | 'acceptance_edited' | 'acceptance_untrusted' | 'lockfile_changed' | 'ledger_not_verified' | 'uncertain_events';
export interface TamperFlag { code: FlagCode; tone: Tone; detail: string | null; count: number | null }

/**
 * What the pack says could make its evidence untrue: checks that were changed (or that nobody looked at), the acceptance file edited or not trusted, lockfiles
 * that changed, a ledger whose chain does not verify, uncertain events. In that order; none of them is shown as a pass.
 */
export function tamperFlags(statement: Pick<ProofStatement, 'predicate'> | null | undefined): TamperFlag[] {
  const predicate = statement?.predicate;
  if (!predicate) return [];
  const flags: TamperFlag[] = [];
  const flag = (code: FlagCode, tone: Tone, detail: string | null = null, count: number | null = null) => flags.push({ code, tone, detail, count });
  if (predicate.checkChanges?.checksModified === true) {
    const findings = (predicate.criteria ?? []).flatMap((criterion) => (criterion.reasons ?? []).filter((reason) => reason?.code === 'checks_modified').map((reason) => reason.detail).filter((detail): detail is string => typeof detail === 'string'));
    flag('checks_modified', 'fail', findings.length ? findings.join(', ') : null, findings.length);
  } else if (predicate.checkChanges?.reported !== true) flag('check_changes_unknown', 'warn');
  if (predicate.acceptance?.edited === true) flag('acceptance_edited', 'fail');
  if (predicate.acceptance?.trusted !== true) flag('acceptance_untrusted', 'warn');
  for (const lockfile of predicate.lockfiles ?? []) if (lockfile?.status !== 'unchanged') flag('lockfile_changed', 'warn', `${lockfile?.path} (${lockfile?.status})`);
  if (predicate.ledger?.verified !== true) flag('ledger_not_verified', 'fail', typeof predicate.ledger?.reason === 'string' ? predicate.ledger.reason : null, Number.isInteger(predicate.ledger?.brokenAt) ? predicate.ledger.brokenAt : null);
  const uncertain = (predicate.uncertain?.length ?? 0) + (Number.isInteger(predicate.ledger?.omittedUncertain) ? predicate.ledger.omittedUncertain : 0);
  if (uncertain > 0) flag('uncertain_events', 'warn', null, uncertain);
  return flags;
}

// ---- the acceptance file and the owner's trust -----------------------------------------------------------------------------------------------------

export type TrustBlock = 'no_file' | 'outside' | 'too_large' | 'invalid' | 'no_digest' | 'trusted' | null;

/** Whether the owner can be asked to trust the file shown, and if not, why. Only a file that is there, reads, and has a digest can be. */
export function trustBlock(answer: AcceptanceAnswer | null | undefined): TrustBlock {
  if (!answer) return 'no_file';
  if (answer.state === 'missing') return 'no_file';
  if (answer.state === 'outside') return 'outside';
  if (answer.state === 'too_large') return 'too_large';
  if (answer.state !== 'present') return 'invalid';
  if (typeof answer.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(answer.sha256)) return 'no_digest';
  return answer.trusted === true ? 'trusted' : null;
}

export interface TrustedCommand { kind: 'check' | 'setup'; criterion: string | null; run: string; cwd: string | null; masked: boolean }

/**
 * Every command the file would let run, in the order of the file: the checks of each criterion, then the setup commands. `masked`: a registered secret was taken out,
 * so the command is not shown whole and the owner should open the file before trusting it.
 */
export function trustedCommands(answer: AcceptanceAnswer | null | undefined): TrustedCommand[] {
  if (!answer) return [];
  const checks = (answer.criteria ?? []).flatMap((criterion) => (criterion.checks ?? []).map((check) => ({ kind: 'check' as const, criterion: criterion.id, run: check.run, cwd: check.cwd, masked: check.masked === true || criterion.masked === true })));
  const setup = (answer.setup ?? []).map((item) => ({ kind: 'setup' as const, criterion: null, run: item.run, cwd: null, masked: item.masked === true }));
  return [...checks, ...setup];
}

// ---- exports ---------------------------------------------------------------------------------------------------------------------------------------

export type ExportFormat = 'json' | 'md' | 'html';
export type ReportLang = 'vi' | 'en';
/** The export menu: the statement, and the reports of the Hub in each language. */
export const EXPORTS: ReadonlyArray<{ format: ExportFormat; lang: ReportLang | null }> = [
  { format: 'json', lang: null }, { format: 'md', lang: 'vi' }, { format: 'md', lang: 'en' }, { format: 'html', lang: 'vi' }, { format: 'html', lang: 'en' },
];

/**
 * The query of GET /api/tasks/:id/proof: the format and the language of a report, or for json the run, a page of the receipts and (`current`) the files compared
 * with the pack's final tree. Only the keys the route knows, each once: anything else is a 400.
 */
export function proofQuery({ format = 'json', lang = null, run = null, from = 0, limit = 50, current = false }: {
  format?: ExportFormat; lang?: ReportLang | null; run?: number | null; from?: number; limit?: number; current?: boolean;
} = {}): string {
  const query = new URLSearchParams();
  if (format !== 'json') {
    query.set('format', format);
    query.set('lang', lang === 'en' ? 'en' : 'vi');
  }
  if (wholeFrom(run, 1)) query.set('run', String(run));
  if (format === 'json') {
    if (wholeFrom(from, 1)) query.set('from', String(from));
    if (wholeFrom(limit, 1) && limit <= 200 && limit !== 50) query.set('limit', String(limit));
    if (current) query.set('tree', 'current');
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** The name of an exported file: plain letters, digits, dots and dashes only, whatever the task id holds. */
export function exportFileName({ taskId, run, format, lang }: { taskId: string; run: number; format: ExportFormat; lang: ReportLang | null }): string {
  const id = String(taskId).replace(/[^A-Za-z0-9-]/g, '').slice(0, 64) || 'task';
  const runPart = wholeFrom(run, 1) ? `-run${run}` : '';
  return format === 'json' ? `DATGOLD-PROOF-${id}${runPart}.statement.json` : `DATGOLD-PROOF-${id}${runPart}.${lang === 'en' ? 'en' : 'vi'}.${format}`;
}

/**
 * Canonical JSON (RFC 8785) of a JSON value: no white space, the keys of every object in the order of their UTF-16 code units, strings and numbers as
 * ECMAScript writes them. The digest of a statement is the sha256 of these bytes, so a statement written this way can be checked by its file's sha256.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('not_finite');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value as object).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  throw new TypeError('not_json');
}

/**
 * The whole statement of a pack from the json answer: the statement without its receipts and every page of them, put back as `predicate.receipts` in order.
 * Throws when the pages do not hold exactly `total` receipts: a statement with receipts missing is not the one its digest names.
 */
export function assembleStatement(statement: ProofStatement, items: ProofReceipt[], total: number): ProofStatement {
  if (items.length !== total) throw new RangeError('receipts_incomplete');
  return { ...statement, predicate: { ...statement.predicate, receipts: items } };
}

/** The sha256 of the UTF-8 bytes of a text, in lower-case hex. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
