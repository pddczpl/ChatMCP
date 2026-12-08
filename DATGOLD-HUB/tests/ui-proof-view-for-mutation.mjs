// Runs the UI unit tests of what the Proof tab shows of a pack (P5 pod-34: ui/src/lib/proof-view.ts) so that tests/mutation/run-mutations.mjs can break that code on
// purpose and see whether they notice: tests/mutation/proof-view.json names this file as its suite. It is not a verify-*.mjs suite: run-all does not run it
// (`npm run test:unit` in ui/ runs these tests with all the others). The test file imports TypeScript of ui/src/lib and the Hub's lib/proof only, so the copy of the
// Hub that the runner makes needs no node_modules. The components are tested in ui/tests/proof-tab.test.mjs, which bundles them with esbuild and is not run here.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ui = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'ui');
// The TAP reporter prints "not ok" lines, which the mutation tool lists as the checks that noticed a mutation.
const run = spawnSync(process.execPath, ['--experimental-strip-types', '--test', '--test-reporter=tap', 'tests/proof-tab-view.test.mjs'], { cwd: ui, stdio: 'inherit', windowsHide: true });
if (run.error) console.error(`could not run the UI tests: ${run.error.message}`);
process.exit(run.status ?? 1);
