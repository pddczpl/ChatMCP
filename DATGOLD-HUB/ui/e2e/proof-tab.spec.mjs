// The Proof tab (P5 pod-34) against the real Hub and the production build, with a scripted model. The owner trusts the acceptance file in a dialog that shows the
// sha256 the Hub reports for the bytes on disk and the command it will run; the request sends exactly that sha256. A run then passes the done-gate (the trusted
// check ran), the tab shows the criterion evidenced on the final tree, a file written outside the Hub turns it stale, and the exports are the pack: the JSON file
// is a valid statement whose sha256 is the pack's digest, the reports are downloads. Revoking the trust is the owner's click too. Nothing is intercepted.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, onboard, send, taskByPrompt, openWorkTab } from './fixtures.mjs';
import { answerApprovals, waitFor } from '../../tests/e2e/hub-process.mjs';
import { git } from '../../tests/e2e/fixtures.mjs';
import { call, sequence, shaOf } from '../../tests/e2e/scenarios.mjs';
import { statementDigest, validateStatement } from '../../lib/proof/pack.mjs';

const ACCEPT = 'version: 1\ncriteria:\n  - id: sum\n    text: "add() returns the sum <b>of two numbers</b>"\n    checks:\n      - run: "node test.js"\n';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const PROMPT = 'Sửa add() trong calc.js cho đúng.';

test('trust the file shown, a run is evidenced, a change outside the Hub makes it stale, the exports are the pack, and trust can be revoked', async ({ page, app, context }) => {
  test.setTimeout(150_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  fs.mkdirSync(path.join(app.project, '.chatmcp'), { recursive: true });
  fs.writeFileSync(path.join(app.project, '.chatmcp', 'acceptance.yml'), ACCEPT);
  git(app.project, app.scratch, ['add', '-A']);
  git(app.project, app.scratch, ['commit', '-q', '-m', 'acceptance']);
  app.mock.define('proof-fix', sequence([
    call('read_file', { path: 'calc.js' }),
    ({ last }) => call('edit_file', { path: 'calc.js', old_string: 'a - b', new_string: 'a + b', expected_sha256: shaOf(last) }),
  ], { final: 'Đã sửa add().' }));
  app.mock.setScenario('proof-fix');
  await onboard(page, app);
  app.mock.setScenario('proof-fix'); // the connection check of the first-run dialog is not part of the script

  // ---- the acceptance file, and the owner's trust in exactly the bytes shown ----------------------------------------------------------------
  await openWorkTab(page, 'Bằng chứng');
  const tab = page.getByTestId('proof-tab');
  await expect(tab).toContainText('Chọn một cuộc trò chuyện để xem bằng chứng của nó.'); // no conversation yet: no pack is asked for
  await expect(tab.getByTestId('proof-acceptance-trust')).toHaveText('Chưa được tin: các lệnh kiểm tra của nó không chạy');
  const reported = (await app.hub.get('/api/proof/acceptance')).json;
  expect([reported.state, reported.trusted, reported.sha256]).toEqual(['present', false, sha256(ACCEPT)]);
  await tab.getByTestId('proof-trust-open').click();
  const dialog = page.getByRole('alertdialog', { name: 'Tin tệp tiêu chí chấp nhận?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('proof-trust-sha256')).toHaveText(reported.sha256);
  await expect(dialog.getByTestId('proof-trust-command')).toHaveText(['node test.js']);
  await expect(dialog.getByText('add() returns the sum <b>of two numbers</b>', { exact: true })).toBeVisible();
  const trusting = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/proof/trust-acceptance');
  await dialog.getByTestId('proof-trust-confirm').click();
  expect(JSON.parse((await trusting).postData())).toEqual({ sha256: reported.sha256 });
  await expect(dialog).toHaveCount(0);
  await expect(tab.getByTestId('proof-acceptance-trust')).toHaveText('Bạn đã tin bản này');
  expect((await app.hub.get('/api/proof/acceptance')).json.trusted).toBe(true);

  // ---- a run: the trusted check gates it, and the pack says evidenced on the final tree -------------------------------------------------------
  await send(page, PROMPT);
  const started = await taskByPrompt(app, PROMPT);
  const { task } = await answerApprovals(app.hub, started.id, () => true);
  expect(task.state).toBe('completed');
  const done = await waitFor(async () => { const now = await app.hub.task(started.id); return now.proof?.status === 'ready' ? now : null; }, { timeoutMs: 60_000, label: 'the pack of the run' });
  expect(done.proofGate.status).toBe('passed');
  expect(fs.readFileSync(path.join(app.project, 'calc.js'), 'utf8')).toContain('return a + b;');
  await openWorkTab(page, 'Bằng chứng');
  await expect(tab.getByTestId('proof-verdict')).toHaveAttribute('data-verdict', 'evidenced', { timeout: 30_000 });
  const criterion = tab.getByTestId('proof-criterion');
  await expect(criterion).toHaveCount(1);
  await expect(criterion).toHaveAttribute('data-status', 'evidenced');
  await expect(criterion.getByTestId('proof-check')).toHaveAttribute('data-result', 'passed');
  await expect(criterion).toContainText('add() returns the sum <b>of two numbers</b>'); // the file on disk is the one the pack was judged by
  await expect(tab.getByTestId('proof-freshness')).toHaveAttribute('data-state', 'same');
  const page1 = (await app.hub.get(`/api/tasks/${started.id}/proof`)).json;
  const final = page1.statement.subject.find((subject) => subject.name === 'workspace-tree-after').digest.gitTree;
  await expect(tab.getByTestId('proof-freshness')).toContainText(final.slice(0, 12));
  const gateRuns = tab.locator('[data-testid="proof-receipt"][data-place="final"][data-outcome="passed"]');
  await expect(gateRuns).toHaveCount(page1.statement.predicate.criteria[0].checks[0].passes);
  await expect(gateRuns.first().getByTestId('proof-receipt-tree')).toHaveText(`cây ${final.slice(0, 12)}`);
  await expect(tab.getByTestId('proof-flag')).toHaveCount(0);

  // ---- a file changed outside the Hub: the evidence is about a tree that is not on disk any more --------------------------------------------
  fs.writeFileSync(path.join(app.project, 'notes.txt'), 'written by hand\n');
  await tab.getByTestId('proof-compare').click();
  await expect(tab.getByTestId('proof-freshness')).toHaveAttribute('data-state', 'changed');
  await expect(criterion).toHaveAttribute('data-status', 'stale');
  await expect(criterion).toContainText('Trong gói: Có bằng chứng');
  await expect(tab.getByTestId('proof-verdict')).toHaveAttribute('data-verdict', 'not_evidenced');
  await expect(tab.getByTestId('proof-freshness')).toContainText(final.slice(0, 12));
  fs.rmSync(path.join(app.project, 'notes.txt'));
  await tab.getByTestId('proof-compare').click();
  await expect(tab.getByTestId('proof-freshness')).toHaveAttribute('data-state', 'same');
  await expect(criterion).toHaveAttribute('data-status', 'evidenced');

  // ---- the exports: the statement is the pack's, the reports are files ------------------------------------------------------------------------
  await tab.getByTestId('proof-export').locator('summary').click();
  const [json] = await Promise.all([page.waitForEvent('download'), tab.getByTestId('proof-export-json').click()]);
  expect(json.suggestedFilename()).toBe(`DATGOLD-PROOF-${started.id}-run1.statement.json`);
  const text = fs.readFileSync(await json.path(), 'utf8');
  const statement = JSON.parse(text);
  expect(validateStatement(statement).valid).toBe(true);
  expect(statementDigest(statement)).toBe(done.proof.digest);
  expect(sha256(text)).toBe(done.proof.digest);
  expect(statement.predicate.receipts).toHaveLength(page1.receipts.total);
  for (const [key, ext] of [['md-en', 'en.md'], ['html-vi', 'vi.html']]) {
    const [report] = await Promise.all([page.waitForEvent('download'), tab.getByTestId(`proof-export-${key}`).click()]);
    expect(report.suggestedFilename()).toBe(`DATGOLD-PROOF-${started.id}-run1.${ext}`);
    const body = fs.readFileSync(await report.path(), 'utf8');
    expect(body).toContain('node test.js');
    if (ext.endsWith('html')) expect(body).not.toContain('<b>of two numbers</b>'); // the criterion's markup is text in the HTML report too
  }
  await tab.getByTestId('proof-export-copy').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('node test.js');
  // the reports went to files: the page holds no frame and no document of theirs
  await expect(page.locator('iframe')).toHaveCount(0);

  // ---- the owner revokes the trust: a confirm that names the version, then the Hub stops trusting it -------------------------------------------
  await tab.getByTestId('proof-revoke').click();
  const confirm = page.getByRole('alertdialog', { name: 'Rút lại sự tin cậy?' });
  await expect(confirm).toContainText(reported.sha256.slice(0, 12));
  await confirm.getByRole('button', { name: 'Rút lại sự tin cậy', exact: true }).click();
  await expect(tab.getByTestId('proof-acceptance-trust')).toHaveText('Chưa được tin: các lệnh kiểm tra của nó không chạy');
  expect((await app.hub.get('/api/proof/acceptance')).json.trusted).toBe(false);
});
