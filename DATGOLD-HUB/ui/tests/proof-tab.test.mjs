import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readPackFile } from '../../lib/proof/cli/check.mjs';
import { PACK_REASONS } from '../../lib/proof/hub-pack.mjs';
import { CURRENT_REASONS, PROOF_FORMAT } from '../../lib/proof/http-api.mjs';
import { CHECK_RESULTS, CRITERION_STATUS } from '../../lib/proof/pack.mjs';
import { VERDICTS } from '../../lib/proof/render/model.mjs';
import { bundleTsx, renderPrelude } from './support/bundle.mjs';

// The Proof tab drawn by React from answers shaped like the Hub's (P5 pod-34): the two packs the renderers are tested with (tests/fixtures/proof-render), the
// files on disk the same or changed, the acceptance file in each state, and the trust dialog. The texts of a pack are the agent's: they are drawn as text, with
// their hidden characters shown, never as markup.

const plain = await bundleTsx(`${renderPrelude}\nexport { ProofTab } from './src/components/inspector/ProofTab';\nexport { translations } from './src/lib/i18n';`, 'chatmcp-proof-tab-');
const { translations } = plain.loaded;
// The dialog opens on a click, which a server render never makes: a bundle of its own starts with it open.
const opened = await bundleTsx(`${renderPrelude}\nexport { ProofTab } from './src/components/inspector/ProofTab';`, 'chatmcp-proof-tab-open-', {
  rewrites: [{ file: 'AcceptanceTrust.tsx', from: 'const [open, setOpen] = useState(false);', to: 'const [open, setOpen] = useState(true);' }],
});
after(async () => { await plain.dispose(); await opened.dispose(); });

const TASK = '0b0c5a52-6f0c-4b0e-9d0e-3a4a5b6c7d8e';
const WORKSPACE = 'F:/work/project';
const PACKS = Object.fromEntries(['evidenced', 'hostile'].map((name) => [name, readPackFile(fs.readFileSync(new URL(`../../tests/fixtures/proof-render/${name}.pack.json`, import.meta.url)))]));
const final = (pack) => pack.statement.subject.find((subject) => subject.name === 'workspace-tree-after').digest.gitTree;
const OTHER = '9'.repeat(40);

const proofOf = (pack, more = {}) => ({ status: 'ready', reason: null, run: 1, at: '2026-11-23T08:00:00.000Z', digest: pack.digest, verdict: 'evidenced', counts: null, checksModified: false, coverage: 'task', earlier: null, ...more });
function answerOf(pack, { current = null, from = 0, limit = 50, masked = false, run = 1 } = {}) {
  const { receipts, ...predicate } = pack.statement.predicate;
  const next = from + limit < receipts.length ? from + limit : null;
  return {
    format: PROOF_FORMAT, taskId: TASK, run, at: '2026-11-23T08:00:00.000Z', digest: pack.digest, proof: proofOf(pack, { run }),
    statement: { ...pack.statement, predicate }, receipts: { total: receipts.length, omitted: predicate.ledger.omittedReceipts, from, limit, next, items: receipts.slice(from, from + limit) },
    files: [], current, masked,
  };
}
const currentOf = (pack, state, reason = null) => ({
  state, reason, at: '2026-11-23T09:00:00.000Z',
  tree: state === 'unknown' ? null : { treeAlgorithm: pack.statement.predicate.trees.after.treeAlgorithm, objectFormat: pack.statement.predicate.trees.after.objectFormat, tree: state === 'same' ? final(pack) : OTHER },
});
const acceptanceOf = (more = {}) => ({
  format: 'chatmcp.acceptance/1', file: '.chatmcp/acceptance.yml', state: 'present', sha256: 'e'.repeat(64), bytes: 321, trusted: false, approvedBy: null, at: null,
  criteria: [
    { id: 'tests', text: 'The tests <b>pass</b>', masked: false, checks: [{ run: 'npm test -- --grep "<script>"', cwd: '.', timeout: 600, expectExit: 0, repeat: 2, masked: false }], manual: null },
    { id: 'docs', text: 'Docs read right', masked: false, checks: [], manual: { note: 'Open the guide', inspect: ['docs/GUIDE.md'], masked: false } },
  ],
  protected: [{ path: 'tests/**', masked: false }], setup: [{ run: 'npm ci', masked: true }], problem: null, masked: true, ...more,
});

/** The cache of the tab: the Hub state, the task, the pack answer and the acceptance file, any of which a case leaves out. */
function entries({ task = { id: TASK, proof: proofOf(PACKS.evidenced) }, answer = answerOf(PACKS.evidenced), acceptance = acceptanceOf(), workspace = WORKSPACE } = {}) {
  const list = [[['hubState'], { version: 'x', csrfToken: 'x', workspace: workspace ? { path: workspace } : undefined }]];
  if (task) list.push([['task', TASK], task]);
  if (answer) list.push([['task-proof', TASK, answer.run], answer]);
  if (acceptance) list.push([['proof-acceptance', workspace], acceptance]);
  return list;
}
const render = (bundle, options = {}, lang = 'vi') => bundle.loaded.renderWith(bundle.loaded.ProofTab, {}, entries(options), [], { selectedTaskId: options.taskId ?? TASK, lang, activeTab: 'proof' });
const all = (html, pattern) => [...html.matchAll(pattern)].map((match) => match[1]);
const statuses = (html) => all(html, /data-testid="proof-criterion" data-id="[^"]*" data-status="([^"]+)"/g);

test('a pack of a run that is still the tree on disk: the verdict and every criterion as the pack says, the receipts with short tree ids', async () => {
  const pack = PACKS.evidenced;
  const html = await render(plain, { answer: answerOf(pack, { current: currentOf(pack, 'same') }) });
  assert.match(html, /data-testid="proof-tab"/);
  assert.match(html, /data-testid="proof-pack" data-state="pack"/);
  assert.match(html, /data-testid="proof-verdict" data-verdict="accepted"/);
  assert.deepEqual(statuses(html), pack.statement.predicate.criteria.map((criterion) => criterion.status));
  assert.match(html, /data-testid="proof-freshness" data-state="same"/);
  assert.ok(html.includes(final(pack).slice(0, 12)), 'the banner names the final tree by its short id');
  assert.ok(!html.replace(/<[^>]+>/g, ' ').includes(final(pack)), 'the whole id only in a title, never in the text');
  const receipts = all(html, /data-testid="proof-receipt" data-seq="(\d+)"/g);
  assert.deepEqual(receipts.map(Number), pack.statement.predicate.receipts.map((receipt) => receipt.seq));
  assert.equal(all(html, /data-testid="proof-receipt-tree"[^>]*>([^<]*)</g).length, pack.statement.predicate.receipts.filter((receipt) => receipt.treeAfter || receipt.treeBefore).length);
  for (const tree of all(html, /data-testid="proof-receipt-tree"[^>]*>([^<]*)</g)) assert.match(tree, /\b[0-9a-f]{12}\b/);
  assert.equal(all(html, /data-testid="proof-flag" data-code="([^"]+)"/g).length, 0, 'a clean pack has no tamper flag');
  assert.match(html, /data-testid="proof-export"/);
  for (const key of ['json', 'md-vi', 'md-en', 'html-vi', 'html-en', 'copy']) assert.match(html, new RegExp(`data-testid="proof-export-${key}"`), key);
  assert.doesNotMatch(html, /data-testid="proof-receipts-more"/, 'every receipt is on the first page');
});

test('the files changed after the pack: evidence is stale, the verdict is no pass, the banner names both trees; a failure stays a failure', async () => {
  for (const pack of Object.values(PACKS)) {
    const html = await render(plain, { task: { id: TASK, proof: proofOf(pack) }, answer: answerOf(pack, { current: currentOf(pack, 'changed') }) });
    const expected = pack.statement.predicate.criteria.map((criterion) => ({ evidenced: 'stale', owner_accepted: 'stale' })[criterion.status] ?? criterion.status);
    assert.deepEqual(statuses(html), expected);
    assert.doesNotMatch(html, /data-verdict="(evidenced|accepted)"/);
    assert.match(html, /data-testid="proof-freshness" data-state="changed" role="alert"/);
    assert.ok(html.includes(final(pack).slice(0, 12)) && html.includes(OTHER.slice(0, 12)));
    // the chip of a criterion that is stale now says what the pack said
    if (pack === PACKS.evidenced) assert.match(html, /Trong gói: Có bằng chứng/);
  }
});

test('a comparison the Hub could not make says why; one not made yet says it is comparing', async () => {
  const pack = PACKS.evidenced;
  let html = await render(plain, { answer: answerOf(pack, { current: currentOf(pack, 'unknown', 'run_in_progress') }) });
  assert.match(html, /data-testid="proof-freshness" data-state="unknown"/);
  assert.match(html, /một lượt chạy đang ghi vào thư mục/);
  assert.deepEqual(statuses(html), pack.statement.predicate.criteria.map((criterion) => criterion.status), 'not known to be changed: the statuses of the pack');
  html = await render(plain, { answer: answerOf(pack, { current: currentOf(pack, 'unknown', 'a_newer_reason') }) });
  assert.match(html, /a_newer_reason/, 'a reason this page does not know is shown as the Hub sent it');
  html = await render(plain, { answer: answerOf(pack, { current: null }) });
  assert.match(html, /data-testid="proof-freshness" data-state="not_checked"/);
});

test('the texts of a hostile pack are text: no markup gets into the page, hidden characters are shown, every flag is there', async () => {
  const pack = PACKS.hostile;
  const html = await render(plain, { task: { id: TASK, proof: proofOf(pack) }, answer: answerOf(pack, { current: currentOf(pack, 'same'), limit: 4 }) });
  assert.doesNotMatch(html, /<img|<script|<iframe|javascript:alert\(1\)"|onerror=alert\(1\)>/i);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the markup is drawn as its characters');
  for (const hidden of ['\u202e', '\u202c', '\u2066', '\u2069', '\u200e', '\u200f', '\u061c']) assert.ok(!html.includes(hidden), `U+${hidden.codePointAt(0).toString(16)} is shown, not obeyed`);
  assert.deepEqual(all(html, /data-testid="proof-flag" data-code="([^"]+)"/g), ['checks_modified', 'acceptance_edited', 'lockfile_changed', 'lockfile_changed', 'lockfile_changed', 'uncertain_events']);
  assert.match(html, /data-testid="proof-verdict" data-verdict="failed"/);
  // a page of four receipts out of eleven, and the button for the rest
  assert.equal(all(html, /data-testid="proof-receipt" data-seq="(\d+)"/g).length, 4);
  assert.match(html, /data-testid="proof-receipts-more"[^>]*>Xem thêm \(4\/11\)</);
  for (const outcome of all(html, /data-testid="proof-receipt" data-seq="\d+" data-outcome="([^"]+)"/g)) assert.ok(['passed', 'failed', 'timed_out', 'cancelled', 'signal', 'exit', 'no_exit'].includes(outcome));
});

test('the text of a criterion comes from the file on disk only when it is the version the pack was judged by', async () => {
  const pack = PACKS.evidenced;
  const baseline = pack.statement.predicate.acceptance.baselineSha256;
  const criteria = pack.statement.predicate.criteria.map((criterion) => ({ id: criterion.id, text: `Words of ${criterion.id} <i>x</i>`, masked: false, checks: [], manual: null }));
  let html = await render(plain, { acceptance: acceptanceOf({ sha256: baseline, criteria, trusted: true }) });
  for (const criterion of criteria) assert.ok(html.includes(`Words of ${criterion.id} &lt;i&gt;x&lt;/i&gt;`), criterion.id);
  assert.doesNotMatch(html, /không còn là bản của gói/);
  html = await render(plain, { acceptance: acceptanceOf({ sha256: 'f'.repeat(64), criteria, trusted: true }) });
  for (const criterion of criteria) assert.ok(!html.includes(`Words of ${criterion.id}`), criterion.id);
  assert.match(html, /không còn là bản của gói/);
});

test('without a pack the tab says why, in words when it knows the reason and as the code when it does not', async () => {
  const cases = [
    [{ id: TASK }, /data-state="not_recorded"/, /chưa có bằng chứng được ghi/],
    [{ id: TASK, proof: { status: 'building', reason: null, run: 2 } }, /data-state="building"/, /đang dựng gói bằng chứng/],
    [{ id: TASK, proof: { status: 'none', reason: 'acceptance_untrusted', run: 2 } }, /data-state="none"/, /tệp tiêu chí chưa được bạn tin/],
    [{ id: TASK, proof: { status: 'none', reason: 'git_missing', run: 2 } }, /data-state="none"/, /Lý do: git_missing/],
  ];
  for (const [task, state, words] of cases) {
    const html = await render(plain, { task, answer: null });
    assert.match(html, state);
    assert.match(html, words);
    assert.doesNotMatch(html, /data-testid="proof-verdict"/);
  }
  // the earlier run's pack, said as earlier
  const html = await render(plain, { task: { id: TASK, proof: { status: 'none', reason: 'readonly', run: 3, earlier: { run: 1, at: 'x', digest: PACKS.evidenced.digest, verdict: 'accepted' } } } });
  assert.match(html, /Gói của một lượt trước/);
  assert.match(html, /data-testid="proof-verdict"/);
  // no conversation, no folder
  const empty = await render(plain, { taskId: '', task: null, answer: null, acceptance: null, workspace: '' });
  assert.match(empty, /Chọn một cuộc trò chuyện để xem bằng chứng của nó/);
  assert.match(empty, /Mở một thư mục dự án để xem tệp tiêu chí chấp nhận của nó/);
});

test('the acceptance file: whether it is trusted, its digest, and the one act that fits', async () => {
  let html = await render(plain, { acceptance: acceptanceOf() });
  assert.match(html, /data-testid="proof-acceptance-trust"[^>]*>Chưa được tin/);
  assert.match(html, /eeeeeeeeeeee/);
  assert.match(html, /data-testid="proof-trust-open"/);
  assert.doesNotMatch(html, /data-testid="proof-revoke"/);
  assert.match(html, /2 tiêu chí, 2 lệnh/);
  html = await render(plain, { acceptance: acceptanceOf({ trusted: true, approvedBy: 'owner', at: '2026-11-23T08:00:00.000Z' }) });
  assert.match(html, /data-testid="proof-acceptance-trust"[^>]*>Bạn đã tin bản này/);
  assert.match(html, /data-testid="proof-revoke"/);
  assert.doesNotMatch(html, /data-testid="proof-trust-open"/);
  for (const [state, words] of [['missing', /Dự án không có \.chatmcp\/acceptance\.yml/], ['outside', /dẫn ra ngoài thư mục dự án/], ['too_large', /lớn hơn 64 KiB/]]) {
    html = await render(plain, { acceptance: acceptanceOf({ state, sha256: state === 'missing' ? null : 'e'.repeat(64), criteria: [], setup: [], protected: [] }) });
    assert.match(html, words, state);
    assert.doesNotMatch(html, /data-testid="proof-trust-open"/, `${state}: nothing to trust`);
  }
  html = await render(plain, { acceptance: acceptanceOf({ state: 'invalid', problem: { line: 7, reason: 'tab' }, criteria: [], setup: [], protected: [] }) });
  assert.match(html, /dòng 7: tab/);
  assert.doesNotMatch(html, /data-testid="proof-trust-open"/);
});

test('the trust dialog shows the whole sha256, every command, what was masked, and the confirm names the version it trusts', async () => {
  const html = await render(opened, { acceptance: acceptanceOf() });
  assert.match(html, /data-testid="proof-trust-dialog"/);
  assert.match(html, new RegExp(`data-testid="proof-trust-sha256"[^>]*>${'e'.repeat(64)}<`));
  const commands = all(html, /data-testid="proof-trust-command"[^>]*>([^]*?)<\/pre>/g);
  assert.deepEqual(commands, ['npm test -- --grep &quot;&lt;script&gt;&quot;', 'npm ci']);
  assert.match(html, /The tests &lt;b&gt;pass&lt;\/b&gt;/);
  assert.match(html, /tối đa 600 giây · đạt khi mã thoát 0 · cần đạt 2 lần/);
  assert.match(html, /Xem: docs\/GUIDE\.md/);
  assert.match(html, /tests\/\*\*/);
  assert.match(html, /Có phần của tệp không được hiện đầy đủ/, 'a masked file says so');
  assert.match(html, /một bí mật đã đăng ký đã được che/, 'and so does the masked command');
  assert.match(html, /data-testid="proof-trust-confirm"[^>]*>Tin bản eeeeeeeeeeee</);
  assert.doesNotMatch(html, /data-testid="proof-trust-confirm"[^>]*disabled/);
  assert.match(html, /role="alertdialog"/);
  // a file already trusted, or one that changed into one that cannot be trusted, has no confirm to press
  for (const more of [{ trusted: true }, { state: 'invalid', problem: { line: 1, reason: 'tab' } }, { sha256: 'E'.repeat(64) }]) {
    const shown = await render(opened, { acceptance: acceptanceOf(more) });
    assert.match(shown, /data-testid="proof-trust-confirm"[^>]*disabled=""/, JSON.stringify(more));
  }
});

test('on the English screen nothing reads Vietnamese and no key is shown instead of its words', async () => {
  for (const pack of Object.values(PACKS)) {
    for (const bundle of [plain, opened]) {
      const html = await render(bundle, { task: { id: TASK, proof: proofOf(pack) }, answer: answerOf(pack, { current: currentOf(pack, 'changed'), limit: 3 }) }, 'en');
      const words = html.replace(/<[^>]+>/g, '\n');
      assert.doesNotMatch(words, /\b(proof|tab)_[a-z_]+\b/, 'a key in place of its words');
      // the texts of the fixture packs are Vietnamese in places; the words of the tab are not
      const tab = words.replace(/Chạy[^\n]*|Tiêu chí[^\n]*|[^\n]*(tiếng Việt|Tiếng Việt)[^\n]*/g, '');
      for (const word of ['Bằng chứng', 'Tiêu chí', 'Lượt', 'Xuất', 'Không rõ', 'Đã cũ']) assert.ok(!tab.includes(word), `${word} on the English screen`);
    }
  }
});

// ---- the words -------------------------------------------------------------------------------------------------------------------------------------

test('every status, verdict, check result, comparison reason, outcome and place has its words in both languages; a pack reason has words only if the Hub sends it', () => {
  const keys = [
    ...CRITERION_STATUS.map((status) => `proof_status_${status}`), 'proof_status_unknown',
    ...VERDICTS.map((verdict) => `proof_verdict_${verdict}`), 'proof_verdict_unknown',
    ...CHECK_RESULTS.map((result) => `proof_check_result_${result}`),
    ...CURRENT_REASONS.map((reason) => `proof_fresh_reason_${reason}`),
    ...['passed', 'failed', 'timed_out', 'cancelled', 'signal', 'exit', 'no_exit'].map((kind) => `proof_outcome_${kind}`),
    ...['final', 'left_final', 'other', 'unknown'].map((place) => `proof_place_${place}`),
    ...['checks_modified', 'check_changes_unknown', 'acceptance_edited', 'acceptance_untrusted', 'lockfile_changed', 'ledger_not_verified', 'uncertain_events'].map((code) => `proof_flag_${code}`),
  ];
  for (const lang of ['vi', 'en']) {
    for (const key of keys) assert.ok(typeof translations[lang][key] === 'string' && translations[lang][key].length > 0, `${lang}: ${key}`);
    const reasons = Object.keys(translations[lang]).filter((key) => key.startsWith('proof_reason_')).map((key) => key.slice('proof_reason_'.length));
    assert.ok(reasons.length >= 10, `${lang}: ${reasons.length} pack reasons`);
    for (const reason of reasons) assert.ok(PACK_REASONS.includes(reason), `${lang}: proof_reason_${reason} is not a reason the Hub sends`);
    const fresh = Object.keys(translations[lang]).filter((key) => key.startsWith('proof_fresh_reason_')).map((key) => key.slice('proof_fresh_reason_'.length));
    assert.deepEqual(fresh.sort(), [...CURRENT_REASONS].sort());
  }
});
