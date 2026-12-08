import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { readPackFile } from '../../lib/proof/cli/check.mjs';
import { CURRENT_REASONS } from '../../lib/proof/http-api.mjs';
import { CRITERION_STATUS, canonicalJson as hubCanonicalJson, statementDigest } from '../../lib/proof/pack.mjs';
import { VERDICTS, verdictOf } from '../../lib/proof/render/model.mjs';
import {
  BADGE_OF, CRITERION_STATUSES, EXPORTS, PROOF_VERDICTS, assembleStatement, canonicalJson, criterionStatus, expectedExitOf, exportFileName, finalTree, freshnessOf,
  packChoice, packVerdict, proofQuery, proofVerdict, receiptOutcome, receiptPlace, receiptTree, sha256Hex, shortId, shownStatus, shownVerdict, statusCounts, statusTone,
  tamperFlags, treeKey, trustBlock, trustedCommands, verdictTone,
} from '../src/lib/proof-view.ts';

// What the Proof tab shows of a pack (P5 pod-34, docs/PROOF-HUB-API.md): the statuses and the verdict by the rule of the Hub's reports, evidence about a tree that is
// not on disk any more shown as stale, the tamper flags, what the owner is asked to trust, and an export whose sha256 is the pack's digest. Where the Hub has the rule,
// the test holds the page to the Hub's own code (lib/proof), on the two packs the renderers are tested with (tests/fixtures/proof-render). It imports TypeScript of
// ui/src/lib and the Hub's lib only (no node_modules), so tests/ui-proof-view-for-mutation.mjs can run it in the mutation tool's copy; the words are in proof-tab.test.mjs.

const PACKS = Object.fromEntries(['evidenced', 'hostile'].map((name) => [name, readPackFile(fs.readFileSync(new URL(`../../tests/fixtures/proof-render/${name}.pack.json`, import.meta.url)))]));
const NOW = { same: { state: 'same', reason: null, tree: null, at: 'x' }, changed: { state: 'changed', reason: null, tree: null, at: 'x' }, unknown: { state: 'unknown', reason: 'run_in_progress', tree: null, at: 'x' } };
const STRANGE = [undefined, null, '', 'EVIDENCED', 'passed', '__proto__', 'toString', 'constructor', 1, true, {}, []];
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const ids = (tree, treeAlgorithm = 'git-pinned-v1', objectFormat = 'sha1') => ({ treeAlgorithm, objectFormat, tree });

// ---- statuses and the verdict ----------------------------------------------------------------------------------------------------------------------

test('the statuses and the verdicts are the Hub’s, in its order; anything else is unknown and never a pass', () => {
  assert.deepEqual(CRITERION_STATUSES, [...CRITERION_STATUS]);
  assert.deepEqual([...PROOF_VERDICTS].sort(), [...VERDICTS].sort());
  for (const status of CRITERION_STATUS) assert.equal(criterionStatus(status), status);
  for (const value of STRANGE) {
    assert.equal(criterionStatus(value), 'unknown', `status ${JSON.stringify(value)}`);
    assert.equal(proofVerdict(value), 'unknown', `verdict ${JSON.stringify(value)}`);
    assert.equal(shownStatus(value, NOW.changed), 'unknown');
    assert.equal(shownVerdict(value, NOW.changed), 'unknown');
  }
  assert.equal(statusTone('unknown'), 'neutral');
  assert.equal(verdictTone('unknown'), 'neutral');
  assert.deepEqual(Object.fromEntries(CRITERION_STATUS.map((status) => [status, BADGE_OF[statusTone(status)]])), {
    evidenced: 'success', owner_accepted: 'success', unverified: 'warning', failed: 'danger', stale: 'warning', checks_modified: 'danger',
  });
  assert.deepEqual(Object.fromEntries(VERDICTS.map((verdict) => [verdict, BADGE_OF[verdictTone(verdict)]])), {
    no_criteria: 'warning', failed: 'danger', checks_modified: 'danger', evidenced: 'success', accepted: 'success', not_evidenced: 'warning',
  });
});

test('evidence about a tree that is not on disk any more is stale; a failure and modified checks stay what they are', () => {
  const expected = { evidenced: 'stale', owner_accepted: 'stale', unverified: 'unverified', failed: 'failed', stale: 'stale', checks_modified: 'checks_modified' };
  for (const status of CRITERION_STATUS) {
    assert.equal(shownStatus(status, NOW.changed), expected[status], status);
    for (const current of [null, undefined, NOW.same, NOW.unknown]) assert.equal(shownStatus(status, current), status, `${status} with ${current?.state}`);
  }
  const verdicts = { evidenced: 'not_evidenced', accepted: 'not_evidenced', no_criteria: 'no_criteria', failed: 'failed', checks_modified: 'checks_modified', not_evidenced: 'not_evidenced' };
  for (const verdict of VERDICTS) {
    assert.equal(shownVerdict(verdict, NOW.changed), verdicts[verdict], verdict);
    for (const current of [null, NOW.same, NOW.unknown]) assert.equal(shownVerdict(verdict, current), verdict);
  }
});

test('the verdict of the criteria is the Hub’s verdictOf for every list of up to three statuses, and stays so when the files changed', () => {
  const statuses = [...CRITERION_STATUS, 'mystery'];
  const lists = [[]];
  for (let size = 1; size <= 3; size++) for (const list of lists.filter((item) => item.length === size - 1)) for (const status of statuses) lists.push([...list, status]);
  assert.equal(lists.length, 1 + 7 + 49 + 343);
  for (const list of lists) {
    const criteria = list.map((status) => ({ status }));
    assert.equal(packVerdict(criteria), verdictOf(criteria).kind, list.join(','));
    // what the head shows when the files changed is the verdict of what the criteria show then
    assert.equal(shownVerdict(packVerdict(criteria), NOW.changed), verdictOf(list.map((status) => ({ status: shownStatus(status, NOW.changed) }))).kind, `changed: ${list.join(',')}`);
  }
  assert.equal(packVerdict(null), 'no_criteria');
  assert.equal(packVerdict(undefined), 'no_criteria');
  for (const pack of Object.values(PACKS)) assert.equal(packVerdict(pack.statement.predicate.criteria), verdictOf(pack.statement.predicate.criteria).kind);
});

test('the chips of the head count what the criteria show now, in the order of the spec, unknown last', () => {
  const criteria = ['failed', 'evidenced', 'mystery', 'evidenced', 'owner_accepted', 'stale'].map((status) => ({ status }));
  assert.deepEqual(statusCounts(criteria, null), [
    { status: 'evidenced', count: 2 }, { status: 'owner_accepted', count: 1 }, { status: 'failed', count: 1 }, { status: 'stale', count: 1 }, { status: 'unknown', count: 1 },
  ]);
  assert.deepEqual(statusCounts(criteria, NOW.changed), [{ status: 'failed', count: 1 }, { status: 'stale', count: 4 }, { status: 'unknown', count: 1 }]);
  assert.deepEqual(statusCounts([], NOW.same), []);
});

// ---- which pack, and the files now -----------------------------------------------------------------------------------------------------------------

test('the tab asks for the last run’s pack when it is ready, else the earlier one the task names, else says why there is none', () => {
  const earlier = { run: 2, at: 'x', digest: 'd'.repeat(64), verdict: 'evidenced' };
  const cases = [
    [undefined, { kind: 'not_recorded' }],
    [null, { kind: 'not_recorded' }],
    ['ready', { kind: 'not_recorded' }],
    [{ status: 'ready', reason: null, run: 3 }, { kind: 'pack', run: 3, earlier: false }],
    [{ status: 'ready', reason: null, run: 3, earlier }, { kind: 'pack', run: 3, earlier: false }],
    [{ status: 'ready', reason: null, run: 0 }, { kind: 'none', reason: null }],
    [{ status: 'ready', reason: null, run: 1.5 }, { kind: 'none', reason: null }],
    [{ status: 'ready', reason: null, run: '3' }, { kind: 'none', reason: null }],
    [{ status: 'none', reason: 'no_acceptance', run: 3, earlier }, { kind: 'pack', run: 2, earlier: true }],
    [{ status: 'building', reason: null, run: 3, earlier }, { kind: 'pack', run: 2, earlier: true }],
    [{ status: 'none', reason: 'no_acceptance', run: 3, earlier: { ...earlier, run: 0 } }, { kind: 'none', reason: 'no_acceptance' }],
    [{ status: 'building', reason: null, run: 3 }, { kind: 'building' }],
    [{ status: 'none', reason: 'readonly', run: 3 }, { kind: 'none', reason: 'readonly' }],
    [{ status: 'none', reason: 7, run: 3 }, { kind: 'none', reason: null }],
    [{ status: 'mystery', reason: 'x', run: 3 }, { kind: 'none', reason: 'x' }],
  ];
  for (const [proof, expected] of cases) assert.deepEqual(packChoice(proof), expected, JSON.stringify(proof));
});

test('the banner says whether the files were compared, and what came of it', () => {
  assert.deepEqual(freshnessOf(null), { kind: 'not_checked', reason: null });
  assert.deepEqual(freshnessOf(undefined), { kind: 'not_checked', reason: null });
  assert.deepEqual(freshnessOf(NOW.same), { kind: 'same', reason: null });
  assert.deepEqual(freshnessOf(NOW.changed), { kind: 'changed', reason: null });
  for (const reason of CURRENT_REASONS) assert.deepEqual(freshnessOf({ state: 'unknown', reason, tree: null, at: 'x' }), { kind: 'unknown', reason });
  assert.deepEqual(freshnessOf({ state: 'mystery', reason: 5, tree: null, at: 'x' }), { kind: 'unknown', reason: null });
});

// ---- trees and receipts ----------------------------------------------------------------------------------------------------------------------------

test('a tree is known only with a whole id, its algorithm and its object format; a short id is twelve digits of one', () => {
  assert.equal(treeKey(ids(A)), `git-pinned-v1:sha1:${A}`);
  assert.equal(treeKey(ids('c'.repeat(64), 'git-pinned-v1', 'sha256')), `git-pinned-v1:sha256:${'c'.repeat(64)}`);
  for (const bad of [null, undefined, {}, ids('a'.repeat(39)), ids('A'.repeat(40)), ids('g'.repeat(40)), ids('a'.repeat(41)), ids(A, null), ids(A, 'x', 5), { tree: A }]) {
    assert.equal(treeKey(bad), null, JSON.stringify(bad));
  }
  assert.equal(shortId(A), 'aaaaaaaaaaaa');
  assert.equal(shortId('0123456789abcdef'.repeat(4)), '0123456789ab');
  for (const bad of [null, '', 'xyz', 'a'.repeat(12), 'A'.repeat(40), 42]) assert.equal(shortId(bad), null);
});

test('the final tree of a pack is its subject workspace-tree-after with the algorithm of trees.after', () => {
  for (const pack of Object.values(PACKS)) {
    const final = finalTree(pack.statement);
    assert.equal(final.tree, pack.statement.subject.find((subject) => subject.name === 'workspace-tree-after').digest.gitTree);
    assert.equal(final.treeAlgorithm, pack.statement.predicate.trees.after.treeAlgorithm);
    assert.equal(final.objectFormat, pack.statement.predicate.trees.after.objectFormat);
  }
  const statement = { subject: [{ name: 'workspace-tree-after', digest: { gitTree: A } }], predicate: { trees: { after: { treeAlgorithm: 'git-pinned-v1', objectFormat: 'sha1' } } } };
  assert.deepEqual(finalTree(statement), ids(A));
  assert.equal(finalTree({ ...statement, subject: [] }), null);
  assert.equal(finalTree({ ...statement, predicate: { trees: { after: {} } } }), null);
  assert.equal(finalTree(null), null);
});

test('a run of a check is on the final tree only when it started and ended on it (the strict pass rule)', () => {
  const final = ids(A);
  assert.equal(receiptPlace({ treeBefore: ids(A), treeAfter: ids(A) }, final), 'final');
  assert.equal(receiptPlace({ treeBefore: ids(A), treeAfter: ids(B) }, final), 'left_final');
  assert.equal(receiptPlace({ treeBefore: ids(A), treeAfter: null }, final), 'left_final');
  assert.equal(receiptPlace({ treeBefore: ids(B), treeAfter: ids(A) }, final), 'other');
  assert.equal(receiptPlace({ treeBefore: ids(B, 'raw-v1'), treeAfter: ids(B, 'raw-v1') }, final), 'unknown');
  assert.equal(receiptPlace({ treeBefore: ids(B, 'git-pinned-v1', 'sha256'), treeAfter: null }, final), 'unknown');
  assert.equal(receiptPlace({ treeBefore: null, treeAfter: ids(A) }, final), 'unknown');
  assert.equal(receiptPlace({ treeBefore: ids(A), treeAfter: ids(A) }, null), 'unknown');
  assert.equal(receiptTree({ treeBefore: ids(A), treeAfter: ids(B) }), 'bbbbbbbbbbbb');
  assert.equal(receiptTree({ treeBefore: ids(A), treeAfter: null }), 'aaaaaaaaaaaa');
  assert.equal(receiptTree({ treeBefore: null, treeAfter: null }), null);
  // every receipt of the fixture packs has a place, and each run a check counted as a pass of the final tree is on it
  for (const pack of Object.values(PACKS)) {
    const { criteria, receipts } = pack.statement.predicate;
    const final = finalTree(pack.statement);
    for (const criterion of criteria) for (const check of criterion.checks) {
      if (check.result !== 'passed') continue;
      const onFinal = check.receipts.filter((seq) => receiptPlace(receipts.find((receipt) => receipt.seq === seq), final) === 'final');
      assert.ok(onFinal.length >= check.repeat, `${criterion.id}#${check.index}: ${onFinal.length} runs on the final tree`);
    }
  }
});

test('a time-out, a stop or a signal is never a pass; the exit is judged only against the code its check expects', () => {
  const run = (more) => ({ exit: 0, signal: null, timedOut: false, cancelled: false, ...more });
  assert.deepEqual(receiptOutcome(run({}), 0), { kind: 'passed', tone: 'pass' });
  assert.deepEqual(receiptOutcome(run({ exit: 1 }), 1), { kind: 'passed', tone: 'pass' });
  assert.deepEqual(receiptOutcome(run({ exit: 1 }), 0), { kind: 'failed', tone: 'fail' });
  assert.deepEqual(receiptOutcome(run({ exit: 0 }), 2), { kind: 'failed', tone: 'fail' });
  assert.deepEqual(receiptOutcome(run({ timedOut: true }), 0), { kind: 'timed_out', tone: 'fail' });
  assert.deepEqual(receiptOutcome(run({ cancelled: true }), 0), { kind: 'cancelled', tone: 'warn' });
  assert.deepEqual(receiptOutcome(run({ signal: 'SIGKILL' }), 0), { kind: 'signal', tone: 'fail' });
  assert.deepEqual(receiptOutcome(run({ signal: '' }), 0), { kind: 'passed', tone: 'pass' });
  assert.deepEqual(receiptOutcome(run({ exit: null }), 0), { kind: 'no_exit', tone: 'neutral' });
  assert.deepEqual(receiptOutcome(run({ exit: 1.5 }), 0), { kind: 'no_exit', tone: 'neutral' });
  assert.deepEqual(receiptOutcome(run({}), null), { kind: 'exit', tone: 'neutral' });
  assert.deepEqual(receiptOutcome(run({ timedOut: 'yes' }), 0), { kind: 'passed', tone: 'pass' }, 'only true is a time-out');
});

test('the exit a run had to give comes from the checks that list it, and only when they agree', () => {
  const check = (receipts, expectExit) => ({ index: 0, run: 'x', cwd: '.', commandSha256: '', expectExit, repeat: 1, result: 'passed', passes: 1, receipts });
  const criteria = [{ id: 'a', checks: [check([1, 2], 0), check([3], 1)] }, { id: 'b', checks: [check([2], 0), check([4], 2)] }, { id: 'c', checks: [check([4], 3)] }];
  assert.equal(expectedExitOf(1, criteria), 0);
  assert.equal(expectedExitOf(2, criteria), 0, 'two checks that agree');
  assert.equal(expectedExitOf(3, criteria), 1);
  assert.equal(expectedExitOf(4, criteria), null, 'two checks that disagree');
  assert.equal(expectedExitOf(5, criteria), null, 'a run no check rests on');
  assert.equal(expectedExitOf(1, [{ id: 'd', checks: [check([1], 1.5)] }]), null);
  assert.equal(expectedExitOf(1, null), null);
});

// ---- tamper flags ----------------------------------------------------------------------------------------------------------------------------------

const predicate = (more = {}) => ({
  criteria: [], checkChanges: { reported: true, checksModified: false }, acceptance: { baselineSha256: null, trusted: true, edited: false }, lockfiles: [],
  ledger: { present: true, verified: true, records: 3, brokenAt: null, reason: null, omittedReceipts: 0, omittedUncertain: 0 }, uncertain: [], ...more,
});

test('the tamper flags say what could make the evidence untrue, in their order', () => {
  assert.deepEqual(tamperFlags({ predicate: predicate() }), []);
  assert.deepEqual(tamperFlags(null), []);
  assert.deepEqual(tamperFlags({}), []);
  const modified = predicate({
    checkChanges: { reported: true, checksModified: true },
    criteria: [{ reasons: [{ code: 'checks_modified', check: 0, detail: 'tests/a.test.mjs' }, { code: 'check_failed', check: 0, detail: 'no' }] }, { reasons: [{ code: 'checks_modified', check: null, detail: 'b.mjs' }] }],
    acceptance: { baselineSha256: null, trusted: false, edited: true },
    lockfiles: [{ path: 'package-lock.json', status: 'unchanged' }, { path: 'pnpm-lock.yaml', status: 'modified' }, { path: 'yarn.lock', status: 'added' }],
    ledger: { present: true, verified: false, records: 3, brokenAt: 2, reason: 'hash_mismatch', omittedReceipts: 0, omittedUncertain: 2 },
    uncertain: [{ seq: 1, reason: 'x' }],
  });
  assert.deepEqual(tamperFlags({ predicate: modified }), [
    { code: 'checks_modified', tone: 'fail', detail: 'tests/a.test.mjs, b.mjs', count: 2 },
    { code: 'acceptance_edited', tone: 'fail', detail: null, count: null },
    { code: 'acceptance_untrusted', tone: 'warn', detail: null, count: null },
    { code: 'lockfile_changed', tone: 'warn', detail: 'pnpm-lock.yaml (modified)', count: null },
    { code: 'lockfile_changed', tone: 'warn', detail: 'yarn.lock (added)', count: null },
    { code: 'ledger_not_verified', tone: 'fail', detail: 'hash_mismatch', count: 2 },
    { code: 'uncertain_events', tone: 'warn', detail: null, count: 3 },
  ]);
  assert.deepEqual(tamperFlags({ predicate: predicate({ checkChanges: { reported: true, checksModified: true } }) }), [{ code: 'checks_modified', tone: 'fail', detail: null, count: 0 }]);
  assert.deepEqual(tamperFlags({ predicate: predicate({ checkChanges: { reported: false, checksModified: false } }) }), [{ code: 'check_changes_unknown', tone: 'warn', detail: null, count: null }]);
  assert.deepEqual(tamperFlags({ predicate: predicate({ ledger: { ...predicate().ledger, omittedUncertain: 4 } }) }), [{ code: 'uncertain_events', tone: 'warn', detail: null, count: 4 }]);
  // what is not said to be so is not taken to be so: a trust or a verified chain that is missing is no trust and no chain
  assert.deepEqual(tamperFlags({ predicate: predicate({ acceptance: { baselineSha256: null, edited: false } }) }).map((flag) => flag.code), ['acceptance_untrusted']);
  assert.deepEqual(tamperFlags({ predicate: predicate({ ledger: { present: false } }) }), [{ code: 'ledger_not_verified', tone: 'fail', detail: null, count: null }]);
  assert.deepEqual(tamperFlags({ predicate: predicate({ acceptance: { baselineSha256: null, trusted: true, edited: 'yes' } }) }), []);
  // the packs of the renderers: the evidenced one is clean, the hostile one flags its modified checks
  assert.deepEqual(tamperFlags(PACKS.evidenced.statement), []);
  assert.deepEqual(tamperFlags(PACKS.hostile.statement).map((flag) => [flag.code, flag.tone, flag.count]), [
    ['checks_modified', 'fail', 3], ['acceptance_edited', 'fail', null], ['lockfile_changed', 'warn', null], ['lockfile_changed', 'warn', null], ['lockfile_changed', 'warn', null],
    ['uncertain_events', 'warn', 2],
  ]);
  for (const pack of Object.values(PACKS)) {
    for (const flag of tamperFlags(pack.statement)) assert.notEqual(flag.tone, 'pass', flag.code);
  }
});

// ---- the acceptance file and the owner's trust -----------------------------------------------------------------------------------------------------

const acceptance = (more = {}) => ({
  format: 'chatmcp.acceptance/1', file: '.chatmcp/acceptance.yml', state: 'present', sha256: 'e'.repeat(64), bytes: 120, trusted: false, approvedBy: null, at: null,
  criteria: [
    { id: 'tests', text: 'Tests pass', masked: false, checks: [{ run: 'npm test', cwd: '.', timeout: 600, expectExit: 0, repeat: 1, masked: false }, { run: 'node x.mjs', cwd: 'sub', timeout: 60, expectExit: 0, repeat: 2, masked: true }], manual: null },
    { id: 'look', text: 'Looks right', masked: true, checks: [{ run: 'echo hi', cwd: '.', timeout: 60, expectExit: 0, repeat: 1, masked: false }], manual: { note: 'see', inspect: ['a.md'], masked: false } },
  ],
  protected: [{ path: 'tests/**', masked: false }], setup: [{ run: 'npm ci', masked: false }], problem: null, masked: true, ...more,
});

test('the owner is asked to trust only a file that is there, reads and has a digest; never one already trusted', () => {
  assert.equal(trustBlock(acceptance()), null);
  assert.equal(trustBlock(acceptance({ trusted: true })), 'trusted');
  assert.equal(trustBlock(acceptance({ trusted: 'yes' })), null);
  assert.equal(trustBlock(null), 'no_file');
  assert.equal(trustBlock(acceptance({ state: 'missing', sha256: null })), 'no_file');
  assert.equal(trustBlock(acceptance({ state: 'outside' })), 'outside');
  assert.equal(trustBlock(acceptance({ state: 'too_large' })), 'too_large');
  assert.equal(trustBlock(acceptance({ state: 'invalid' })), 'invalid');
  assert.equal(trustBlock(acceptance({ state: 'mystery' })), 'invalid');
  for (const sha256 of [null, '', 'E'.repeat(64), 'e'.repeat(63), 'e'.repeat(65), 'g'.repeat(64)]) assert.equal(trustBlock(acceptance({ sha256 })), 'no_digest', String(sha256));
});

test('every command the file would let run is listed, in the order of the file, with what was masked', () => {
  assert.deepEqual(trustedCommands(acceptance()), [
    { kind: 'check', criterion: 'tests', run: 'npm test', cwd: '.', masked: false },
    { kind: 'check', criterion: 'tests', run: 'node x.mjs', cwd: 'sub', masked: true },
    { kind: 'check', criterion: 'look', run: 'echo hi', cwd: '.', masked: true },
    { kind: 'setup', criterion: null, run: 'npm ci', cwd: null, masked: false },
  ]);
  assert.deepEqual(trustedCommands(null), []);
  assert.deepEqual(trustedCommands(acceptance({ criteria: [], setup: [] })), []);
});

// ---- exports ---------------------------------------------------------------------------------------------------------------------------------------

test('the query asks only for what the route knows, each key once', () => {
  assert.equal(proofQuery(), '');
  assert.equal(proofQuery({ current: true }), '?tree=current');
  assert.equal(proofQuery({ run: 3, current: true }), '?run=3&tree=current');
  assert.equal(proofQuery({ run: 3, from: 50, limit: 200 }), '?run=3&from=50&limit=200');
  assert.equal(proofQuery({ from: 0, limit: 50 }), '');
  assert.equal(proofQuery({ limit: 1 }), '?limit=1');
  for (const limit of [0, 201, 1.5, -1]) assert.equal(proofQuery({ limit }), '', `limit ${limit}`);
  for (const run of [0, -1, 1.5, null]) assert.equal(proofQuery({ run }), '', `run ${run}`);
  assert.equal(proofQuery({ format: 'md', lang: 'en', run: 2, from: 50, limit: 10, current: true }), '?format=md&lang=en&run=2', 'a report takes no page and no comparison');
  assert.equal(proofQuery({ format: 'html', lang: null }), '?format=html&lang=vi');
  assert.equal(proofQuery({ format: 'html', lang: 'fr' }), '?format=html&lang=vi');
  assert.deepEqual(EXPORTS, [{ format: 'json', lang: null }, { format: 'md', lang: 'vi' }, { format: 'md', lang: 'en' }, { format: 'html', lang: 'vi' }, { format: 'html', lang: 'en' }]);
});

test('an exported file is named from the task id with nothing that could leave the folder or the name', () => {
  const taskId = '0b0c5a52-6f0c-4b0e-9d0e-3a4a5b6c7d8e';
  assert.equal(exportFileName({ taskId, run: 3, format: 'json', lang: null }), `DATGOLD-PROOF-${taskId}-run3.statement.json`);
  assert.equal(exportFileName({ taskId, run: 3, format: 'md', lang: 'vi' }), `DATGOLD-PROOF-${taskId}-run3.vi.md`);
  assert.equal(exportFileName({ taskId, run: 3, format: 'html', lang: 'en' }), `DATGOLD-PROOF-${taskId}-run3.en.html`);
  assert.equal(exportFileName({ taskId: '../..\\x:"<>|?*.', run: 0, format: 'md', lang: 'en' }), 'DATGOLD-PROOF-x.en.md');
  assert.equal(exportFileName({ taskId: '', run: 1, format: 'json', lang: null }), 'DATGOLD-PROOF-task-run1.statement.json');
  assert.equal(exportFileName({ taskId: 'a'.repeat(100), run: 1, format: 'json', lang: null }), `DATGOLD-PROOF-${'a'.repeat(64)}-run1.statement.json`);
});

test('canonical JSON is the Hub’s, byte for byte', () => {
  const values = [
    null, true, false, 0, -0, 1, -1, 0.1, 1e21, 1e-7, 123456789012345680000, Number.MAX_SAFE_INTEGER, 'x', '', '"\\\n\u0000\u001f 😀',
    [], {}, [1, [2, [3]]], { b: 1, a: 2, A: 3, _: 4, '': 5, é: 6, '😀': 7, '￿': 8, '10': 9, '9': 10 },
    { nested: { z: [{ y: null, x: 'ü' }], a: {} } },
  ];
  for (const value of values) assert.equal(canonicalJson(value), hubCanonicalJson(value), JSON.stringify(value));
  for (const pack of Object.values(PACKS)) assert.equal(canonicalJson(pack.statement), hubCanonicalJson(pack.statement));
  for (const bad of [NaN, Infinity, -Infinity, undefined, () => 1, 10n, Symbol('x')]) assert.throws(() => canonicalJson(bad), TypeError, String(bad?.toString?.() ?? bad));
  assert.throws(() => canonicalJson({ a: undefined }), TypeError);
});

test('the statement put back from pages of receipts has the pack’s digest; one receipt missing or extra is refused', async () => {
  assert.equal(await sha256Hex(''), createHash('sha256').update('').digest('hex'));
  assert.equal(await sha256Hex('é😀'), createHash('sha256').update('é😀', 'utf8').digest('hex'));
  for (const [name, pack] of Object.entries(PACKS)) {
    const { receipts, ...rest } = pack.statement.predicate;
    const without = JSON.parse(JSON.stringify({ ...pack.statement, predicate: rest }));
    // pages of two, as the json answer gives them
    const items = [];
    for (let from = 0; from < receipts.length; from += 2) items.push(...JSON.parse(JSON.stringify(receipts.slice(from, from + 2))));
    const whole = assembleStatement(without, items, receipts.length);
    assert.equal(await sha256Hex(canonicalJson(whole)), pack.digest, name);
    assert.equal(pack.digest, statementDigest(pack.statement));
    assert.equal(without.predicate.receipts, undefined, 'the statement given is not changed');
    assert.throws(() => assembleStatement(without, items.slice(1), receipts.length), RangeError);
    assert.throws(() => assembleStatement(without, [...items, items[0]], receipts.length), RangeError);
    assert.throws(() => assembleStatement(without, items, -1), RangeError);
    assert.throws(() => assembleStatement(without, items, 1.5), RangeError);
    // a receipt changed by one character is another statement
    const changed = items.map((receipt, index) => (index === 0 ? { ...receipt, cwd: `${receipt.cwd}x` } : receipt));
    assert.notEqual(await sha256Hex(canonicalJson(assembleStatement(without, changed, receipts.length))), pack.digest);
  }
});
