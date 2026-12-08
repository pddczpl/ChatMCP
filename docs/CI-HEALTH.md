# CI health

Two numbers decide whether CI can be trusted as evidence: **how many runs one push costs** and **how often CI fails on `main`**. This page says how the workflows are triggered, how that was checked without GitHub, how `scripts/ci-health.mjs` measures both numbers, and what the numbers were before the change. Gate G0 of the roadmap asks for: no duplicate run per push, and a failure share of the completed runs on `main` of at most 15%.

## Triggers after this change

| Workflow | Starts on | Skipped for | Concurrency group |
|---|---|---|---|
| `ci.yml` (CI) | `pull_request`; `push` to `main` only; `workflow_dispatch` | documentation-only changes (see below) | `ci-<PR number>`, or `ci-<ref>` on `main`; only pull request runs are cancelled by a newer push |
| `docs-gates.yml` (Documentation gates) | the same events, only when a changed path is a documentation path | any change that touches no documentation path | `docs-gates-<PR number or ref>` |
| `dco.yml` | `pull_request` (opened, reopened, synchronize, edited) | nothing | `dco-<PR number>` |
| `browser-companion-regression.yml` | `pull_request` and `push` to `main`, only for the Companion paths it lists; `workflow_dispatch` | other changes | `browser-companion-<PR number or ref>` |
| `browser-companion-package.yml` | the same, for the extension and its packaging scripts | other changes | `companion-zip-<PR number or ref>` |
| `release.yml` (Publish DatGold release) | `workflow_dispatch` only, started by the owner ([RELEASING.md](RELEASING.md)); a push never starts it | nothing: it is never started by a push or a pull request | `publish-datgold-<commit>`, never cancelled |

What was wrong: `ci.yml` ran on `push` for `main` and for `dev/**`, `fix/**`, `feat/**`, `refactor/**` **and** on `pull_request`, so every push to a branch with a pull request started it twice. `browser-companion-regression.yml` and `browser-companion-package.yml` each pinned one feature branch in `push` with the same effect. `phase1-component-tests.yml` was pinned to a branch that no longer exists; it is deleted, and the suites it ran are part of `node tests/run-all.mjs` in `ci.yml`. A branch **without** a pull request is no longer built on push; open the pull request, or start `ci.yml` by hand (`workflow_dispatch`).

### Why documentation-only changes skip `ci.yml` but not every check

`ci.yml` ignores `*.md` (top level), `docs/**`, `LICENSE`, `NOTICE` and `HUONG-DAN.txt`. Five suites read exactly those files: `verify-docs`, `verify-trust-labels`, `verify-notices`, `verify-threat-model` and, from the claims work, `verify-claims-map`. A bare `paths-ignore` would have let a README, threat model or claims-map change merge without them. `docs-gates.yml` therefore starts under the opposite condition (its `paths` list **is** the `paths-ignore` list of `ci.yml`; `tests/verify-ci-triggers.mjs` fails when the two differ) and runs those suites in about a minute. A change that touches both documentation and code runs both workflows. Files outside the list, for example `DATGOLD-HUB/tests/requirements-e2e.txt`, `DATGOLD-HUB/THIRD-PARTY-NOTICES.txt` or `DATGOLD-HUB/README.md`, still start `ci.yml`.

If branch protection makes jobs of `ci.yml` **required** status checks, a documentation-only pull request leaves them "Pending" because the workflow never starts. In that case require the check `Documentation suites` for documentation changes through a ruleset that matches the same paths, or do not require path-dependent checks; no setting of the workflow files can fix this. Whether branch protection is configured is not visible from the repository.

## How "one run per push" was checked without GitHub

`tests/verify-ci-triggers.mjs` reads the real workflow files with a small model of GitHub's trigger rules (`tests/fixtures/workflow-triggers.mjs`: branch, tag and path filters with `*`, `**` and `!`, the default activity types of `pull_request`, the rule that `paths-ignore` skips a run only when every changed file matches, and the concurrency group with its expressions). It replays the events GitHub sends for one pushed commit, and for each workflow file asserts at most one run:

- a push to a branch that has an open pull request: the `push` event and the `pull_request` "synchronize" event (nine branch names, including the two that used to be pinned);
- a code change, a documentation-only change and a mixed change;
- a merge to `main`, a push to a branch without a pull request, a tag, a manual start.

The same replay on the v3.9.0 trigger block (embedded in the test) gives **two** runs for `feat/**`, `fix/**`, `dev/**` and `refactor/**`; that is the negative control. Seven defects put into in-memory copies of the current files (an old glob back, no branch filter, a pinned branch, a documentation path lost from `docs-gates.yml`, the old concurrency group, cancelled `main` runs, documentation no longer ignored) are each detected.

**Not shown by this:** that GitHub agrees with the model. The first pull requests after the change are the proof; measure them with `ci-health.mjs --since <date of the merge>`. The model also does not cover required checks, forks or `workflow_run`.

## `scripts/ci-health.mjs`

```bash
node scripts/ci-health.mjs --repo pddczpl/DatGold-CodingAgent --workflow CI
node scripts/ci-health.mjs --repo pddczpl/DatGold-CodingAgent --since 2026-11-01 --json
node scripts/ci-health.mjs --fixture DATGOLD-HUB/tests/fixtures/ci-health/gh-output.json
```

It needs the GitHub CLI (`gh`, logged in) and only reads: the allow-list is `gh run list` and `gh pr list`, enforced before a process starts, and `tests/verify-ci-health.mjs` checks that no mutating verb can be built. `--fixture` replays a saved `{"runs": [...], "pulls": [...]}` file (the raw output of those two commands), which is how the arithmetic is tested offline.

Definitions, fixed in the script and repeated in its output:

- **window**: the N most recent runs of the workflow on `main` (pull request runs excluded), newest first, whatever their status; N is 50 and 100. Fewer runs than N is reported ("only 26 runs exist"), never padded.
- **completed**: status `completed`; queued and in-progress runs are counted apart.
- **failure**: conclusion `failure`, `timed_out` or `startup_failure`.
- **failure share** = failures ÷ (successes + failures). Cancelled, skipped, neutral and stale runs say nothing about the code and are reported on their own. The share of all completed runs (failures ÷ completed) is printed beside it, because the two differ a lot when many runs were cancelled (below). The gate text says "completed runs"; which of the two is meant is the owner's call, and the stricter one is the default.
- **runs per merged PR**: runs of the workflow whose head branch is the pull request's branch and that started between its creation and its merge, any event. A pull request with no run in the fetched history is "no data", not "zero runs", and stays out of the mean.
- **built twice**: two runs of the same workflow for the same commit (a `push` and a `pull_request` run, in practice).
- A re-run keeps its run id, so a failure turned green by a re-run shows as success; the number of re-run runs is printed.

Exit code: 0 when every limit holds (`--max-failure-share`, default 0.15; `--max-duplicated-commits`, default 0), 1 when one is exceeded, 2 for a usage or `gh` error, 3 when there is nothing to judge.

## Baseline before the change (read with `gh` on 2026-10-19)

| | Last 50 runs of CI on `main` | Last 100 |
|---|---|---|
| success / failure / cancelled | 11 / 2 / **37** | 37 / 7 / **56** |
| failure share (failures ÷ success+failure) | 15.4% (2 of 13) | 15.9% (7 of 44) |
| failure share of all completed runs | 4.0% | 7.0% |

- More than half of the recent runs on `main` were **cancelled**, because the old `cancel-in-progress: true` also applied to `main`: a newer push cancelled the run of the previous commit, so a red commit could be replaced before anyone saw it. For all 56 cancelled runs among the last 100, a newer run on `main` had started before the cancelled one ended (checked on the same data). Only pull request runs are cancelled now. The failure share rests on 13 and 44 decided runs, a small sample; a few failures move it by several points.
- Of the 30 most recent merged pull requests, 16 still have runs in the history. They cost **16.2 runs each**, and in 10 of them the same workflow built 112 commits twice (`push` + `pull_request`). After the change this number must be 0: `ci-health.mjs --since <merge date of the first pull request>`.

## Why the failure share was about 24% (read with `gh` on 2026-10-20, task bc-14)

The 1,000 most recent runs of `CI` (all events, 2026-10-12 to 2026-10-19) contain **62 failed, 198 successful and 740 cancelled** runs: 62 of the 260 decided runs, **23.8%**. On `main` alone (129 runs in the same window): 55 success, 15 failure, 59 cancelled, so 15 of 70 (**21.4%**); since 2026-10-17 two failures of 17 decided runs. The window is the one in which the audit's phases landed, so most failures are branch work meeting the checks, not a flaky machine.

How it was measured, so that it can be repeated: `gh run list --workflow CI --limit 1000 --json ...` for the runs, then `gh run view <id> --json jobs` and `gh run view <id> --log-failed` for each of the 62 failed ones. The suite names are the `FAIL verify-*.mjs` lines `run-all.mjs` prints; a suite that failed in all four jobs of a run is a change that broke it, one that failed only in the two Windows (or the two Linux) jobs depends on the OS, one that failed in a single job of four depends on timing or load.

| Class | Failed runs (of them on `main`) | Seen as | Examples | At this commit |
|---|---|---|---|---|
| **A. Stale inventory**: a count, version or list in a test or a document no longer matches the code | 17 (3) | all four jobs, every time | `verify-docs` (11 runs: suite counts, versions, tool counts, links, mutation lists), `verify-local-backend`, `verify-local-tools`, `verify-tool-selector`, `verify-parity-runtime`, `verify-launcher` | each fixed by a later commit; nothing fails now. It comes back whenever a change adds a suite or a tool and not the number, which is why `docs/DEVELOPMENT.md` states the count rule and `docs-gates.yml` runs the document suites on documentation-only changes |
| **B. Windows path aliases**: the runner's temp folder is `C:\Users\RUNNER~1\...` (an 8.3 name) while the code compares canonical `runneradmin` paths | 15 (0) | both Windows jobs | `verify-windows-sandbox-config`, `verify-lsp-refactor`, `verify-code-intelligence`, `verify-smart-context-compaction`, `verify-concurrent-chat-workspaces`, `verify-phase2-context`, `verify-phase4-features` | fixed in the code (canonical workspace roots) and in the tests (`fs.realpath`). Reproduced on a Windows 11 machine whose temp folder is itself an 8.3 name (`os.tmpdir()` is `C:\Users\DATPHA~1\AppData\Local\Temp`): the `verify-concurrent-chat-workspaces` of the failing commit `b0ed7f4`, run with that commit's `lib/`, fails with the CI assertion (`C:\Users\DAT PHAN\...` where `C:\Users\DATPHA~1\...` was expected); every suite of the class passes at this commit |
| **C. A Linux job ran a Windows-only expectation** (or the reverse) | 5 (1) | both Linux jobs | `verify-windows-sandbox-config`, `verify-windows-sandbox-smoke`, `verify-phase3-features` ("requires Windows DPAPI") | fixed |
| **D. A real regression on a branch** | 10 (1) | all four jobs | `verify-e2e-recovery` (auto-resume 404), `verify-browser-continuation`, `verify-phase2-recovery`, `verify-e2e-adversarial` (on `main`, 2026-10-17), `verify-local-backend` | fixed by the next commit each time; these are the checks doing their job |
| **E. Timing and races** | 13 (5) | one job of four, or two | `verify-concurrent-chat-workspaces` (`task_not_running`: a follow-up in the moment between "completed" and "workspace lock released"; fixed in `ConcurrentApiAgent.continue`), `verify-outbound-hub` (409 while the Companion task was still closing) and `verify-hub-auth` (ACL of an elevated process), both fixed in `eb1e81c`; `verify-v2-http`, `verify-e2e-isolation`, `verify-phase3-worktrees`, `verify-persistent-sessions`, `verify-browser-web-workspaces` ("heap out of memory", Windows) | the races with a known cause are fixed. The rest could not be made to fail again, on **Windows 11 with Node 24 only** (no Linux or Node 22 run was possible here): 12 rounds of `verify-concurrent-chat-workspaces`, `verify-gateway-autodetect`, `verify-phase3-worktrees`, `verify-v2-http` and `verify-persistent-sessions`, six processes at a time, gave 60 passes and no failure. A cause that is not found is what `--retry-failed-once` is for (below) |
| **F. The runner's Windows DPAPI** | 2 (0) | both Windows jobs | `verify-gateway-autodetect` ("cannot save or read the key under this Windows account"): a provider that saved a key was built without an injected protector and so called the real DPAPI through PowerShell | fixed (the suite injects `protect`/`unprotect`); the rule is "a test that saves a key brings its own protector" |
| **G. Node 22 performance** | 2 (0) | both Node 22 jobs | `verify-outbound-redaction` (1 MiB of base64 took 8-16 s; the slow rule is `discord-bot-token`) | open, owned by the pull request 44 work |
| **H. Outside the Node suites** | React E2E job 14 (5), Windows installer jobs 9 (4) | | the Playwright step "Build current React UI and run required E2E", the WebView2 smoke, the host supervisor fixture | not part of `run-all.mjs`; not analysed here |

A run can contain several classes, so the rows do not add up to 62. In 54 of the 62 failed runs at least one Node suite failed (84 suite failures); the other 8 failed only in the React E2E or installer jobs (class H). 73 of the 84 suite failures were in two or more of the four jobs of the same run: they depend on the commit or on the OS, not on luck. Classes A to D (66 suite failures in 41 runs) are the bulk of the 24%; they are not flakes and a retry would not have helped (the second attempt of the same commit fails the same way). Of the 15 failed runs on `main`, A, D and E explain 9, class C one, and the other 5 failed only in class H.

## A race the study could not see: two `git worktree add` at once (read with `gh` on 2026-10-25)

`verify-subagent-notices` (section D5: a workflow of two review agents and a verifier) failed once on `windows-latest` in a `pwsh` run of the whole regression (run 40163727428). It passed in the four Hub jobs of the pull request, in the first publish run of v3.10.0 and 20 of 20 times on a developer machine, and the publish workflows run without `--retry-failed-once`, so one such failure stops a release. `run-all.mjs` printed the last 25 lines of the failure, which ended inside the "expected" dump, so the rows the test had read were not in the log. It prints the whole tail now (12,000 characters), and the assertions about agents say what the Hub recorded for each.

The cause was shown on the runner by running the suite on its own, as `run-all` starts it, in a loop (a throwaway workflow on a `pddczpl/tmp-*` branch, run 40165632854): 90 runs one at a time without a failure, 120 runs four at a time with one. Its output holds the Hub's own record of the agents:

```
Security: uncertain (Git worktree creation failed: Preparing worktree (new branch 'chatmcp/chat/486ce72d-382')
  fatal: failed to read .git/worktrees/worktree7/commondir: No error) · Correctness: completed · Independent verifier: blocked (A dependency has not completed successfully.)
```

The assertion was right and the Hub had a defect. `ConcurrentApiAgent` starts the agents of a phase together and ran `git worktree add` for all of them on the same repository at the same moment. Git makes the folder under `.git/worktrees` before the files in it, and a second `git worktree add` that looks at the folder in between dies reading a `commondir` that is still empty. The Hub marks that agent `uncertain` (its worktree may be half made) and the agents waiting for it `blocked`, as designed. The notices, the 50 ms polling of the test and the order of the phases had nothing to do with it.

| What was run (`windows-latest`, Node 24, `shell: pwsh`; "Git alone" has no Hub code) | Result |
|---|---|
| Git alone: 4 `git worktree add` started together, 1,015 rounds (ubuntu 400, `windows-latest` 500, a Windows 11 machine 115) | 4 rounds failed, each with the message above ("No error" on Windows, "Success" on Linux); started one at a time: 0 of 1,015 |
| The Hub before the fix (main `a45325b`): 8 agents at once, 24 worktrees already in the repository, 160 rounds | `git worktree add` overlapped in 160 of 160 rounds (up to 8 at once); an agent ended `uncertain` in 3 rounds (4 of 1,280 agents), each time with that message |
| The Hub with the fix, the same 160 rounds | overlapped in 0 rounds (never more than one); 1,280 of 1,280 agents completed |

The failure is rare (3 rounds in 160 above, 1 run in 120 of the suite), so the count of failures alone would not prove the fix. What shows it is the overlap, which is counted in every round and which the fix removes, together with the message. `ConcurrentApiAgent#worktreeTurn` now gives each repository a line of turns: an agent takes its turn after the approval step and keeps it for the crash marker and the `git worktree add`. The price is that the checkouts of agents that start together are made one after the other (8 agents of a tiny repository: about 0.7 s before, 1.5 s after, on a developer machine). `verify-subagent-notices` D8 counts the calls that run at the same moment, D9 covers a stop while an agent waits and a Git call that throws, and D10 that the question to the person (Review mode) comes before the turn. The coding orchestrator already set up its workers one at a time for the same reason. Still unprotected, and left alone: `gitRefs` (`git worktree list`), the studio tool `worktrees_create` and the coding orchestrator's own `git worktree add` calls (one at a time among themselves, but with no turn shared with the pool's), which can meet the same Git failure while the pool makes a worktree.

## A teardown that waited for a response that never came: a reload cut it off (read with `gh` on 2026-10-26)

`React / real Local Hub E2E (windows-latest)` failed twice with the same line, `Tearing down "app" exceeded the test timeout of 90000ms`, in the same test (`studio.spec.mjs`, "the thinking effort: levels from the model catalog or a guess ..."): run 40193744280 (pull request 62, 2026-10-25) and run 40293054802 (pull request 66, 2026-10-26). Each passed when the failed job was run again, `ubuntu-latest` never failed, and on a Windows 11 development machine the test passed 12 of 12 times. Of the 54 finished runs of that job since 2026-10-24 (the day the test reached `main`), 2 failed this way; a third failure in that time was a different test and a different failure (`orchestrator.spec.mjs`, the narrow-window one). The Hub log of both ends with `Đang dừng DatGold local Hub...`, which reads like a Hub that began to stop and never finished, and the first plan (a log line per step of `close()`, bounds on `taskkill` and on the wait for the exit) was made on that reading.

The Hub never hung. That line is the whole log of a normal stop, and the log was attached to the test after the timeout. The traces of the two failed attempts (the `react-e2e-windows-latest` artifacts 12599457099 and 12636927343, got with `gh api repos/.../actions/artifacts/<id>/zip` in a shell that does not re-encode the file) show where the 90 s went:

| | run 40193744280 | run 40293054802 |
|---|---|---|
| `Reload` step starts (seconds into the test) | 3.964 | 3.822 |
| a `Get response body` step starts and never ends | 3.977 (13 ms later) | 3.832 (10 ms later) |
| `Close page` step in the 90 s of the `app` teardown (a passing trace has it 2 ms in) | none | none |
| `GET /api/state` (200, JSON) in the network log | size -1 | size -1 |

The page polls `/api/state`, and `page.reload()` cut one response off between its headers and its body. Chromium then neither delivers the body nor fails the read, and Playwright raises no event for it (no `requestfailed`, no `requestfinished`), so the `response.json()` that the `browserErrors` fixture started stays pending until the browser closes. `closePage()` waits for every such read before it closes the page, and `hub.stop()` comes after that: the Hub was idle and healthy for 90 s, was asked to stop after the timeout, and wrote its log and the `hub.log` attachment after that. A local server that sends the headers and half a body and never ends the response, a reload, then `response.json()`: still pending after 8 s in 8 of 8 reloads on a Windows 11 machine (a server that ends the body 1.5 s after the reload makes no difference).

`ui/e2e/response-body.mjs` is the fix: a response of the document the page has left is let go of one second after the navigation (a body that lands within that second is still checked; the response is listed in `browser-warnings.json`), and a body that does not come in 10 s on a page that stays fails the test by name. `tests/e2e-gate.test.mjs` has both as cases against the real fixtures, so the old behaviour is a red test and not a 90 s teardown.

| What was run (Node 22) | Old fixtures | New fixtures |
|---|---|---|
| `windows-latest`, run 40304960512: the gate case (a response cut off by a reload, then `closePage()`), 3 rounds | `closePage()` returned after 29.6, 29.9 and 29.9 s, each time with `Tearing down "browserErrors" exceeded the test timeout of 15000ms` | 1.13, 1.09 and 1.08 s, no error |
| `ubuntu-latest`, run 40309770905: the same 3 rounds | 30.0, 30.0 and 30.0 s, the same error (Chromium on Linux leaves the read pending too) | 1.06, 1.07 and 1.07 s |
| Both systems: `tests/e2e-gate.test.mjs` and the unit tests of the two helpers (15 tests); on ubuntu also the whole UI unit suite (390 tests) | the gate fails | 15 of 15 on both; 390 of 390 |
| `windows-latest`, runs 40304960512 and 40307102545: the test that failed twice, 4 jobs of 60 repeats | 240 of 240 passed (median 9.65 s) | 240 of 240 passed (median 9.86 s) |
| `windows-latest`, run 40309292686: the same test with 2 busy processes beside it, 40 repeats | 38 of 40. **One repeat failed with `Tearing down "app" exceeded the test timeout of 90000ms`**: its trace has the one `Get response body` step that never ends, 22 ms after `Reload`, and `GET /api/state` at size -1. The other failure was `net::ERR_NO_BUFFER_SPACE` on `/api/studio/plan` | 40 of 40 |
| the same with 4 busy processes, 40 repeats | 39 of 40 (a `403` `csrf` from `/api/workspace/select` in the first-run setup) | 40 of 40 |

The loops alone prove little. Of the 320 repeats of each set of fixtures (240 without load, 80 with busy processes) the old ones met the race once, which is the hang above and has the signature of the two failures in CI, so the cause that was reproduced is the one that happened; the new ones never met it (no `browser-warnings.json` entry in 320 repeats), so the loops do not show them surviving a natural race. What shows the fix is the first two rows: the failure made to happen on demand, counted in every round, on both systems. The two other failures of the old fixtures under load (a socket buffer error of Windows, a refused sign-in) are not this hang and say nothing about the fix.

The Hub did get what the first plan wanted, as hardening and not as the cure: `close()` writes one `Stop: <step> (+N ms)` line per step, `Stop: done` before the exit and `Stop: still in <step> after 12 s, exiting` from its deadline; `tests/e2e/hub-process.mjs` gives `taskkill` 10 s, bounds the wait after the kill (15 s), prints the last 60 lines of the Hub log when the 8 s grace runs out and puts them in the error when a Hub survives the kill. Not covered: a native call that blocks the Hub's event loop would still keep the 12 s timer from firing (the bound in `hub-process.mjs` is what ends such a Hub); `framenavigated` also fires for a navigation inside the page (`history.replaceState`), which cancels nothing, so a body that truly hangs across such an event is let go with a warning instead of failing the test (the rule that decides whether a read error comes from a navigation had the same imprecision); and the fixture that now reports a `stop()` that throws only after the mock, the log and the folder are dealt with is tested through `stop()`, not through a Playwright test with a Hub that cannot be stopped.

## A port the machine would not give: `net::ERR_NO_BUFFER_SPACE` in the React E2E on `windows-latest` (read with `gh` on 2026-11-06)

`React / real Local Hub E2E (windows-latest)` has failed with the same line three times in the 174 attempts that reached its E2E step since 2026-10-24 (196 attempts; 20 were cancelled and 2 never got that far): `net::ERR_NO_BUFFER_SPACE`, Chromium's name for Windows' WSAENOBUFS (10055). Each time exactly one test failed (`1 failed / 67 passed`, `1 failed / 79 passed`) and the Hub's log is a normal stop. Where the job was run again (42173255093: attempts 1 and 3) or the branch went on (42169801756: the next head) it passed; the first failure's pull request has no later run. `ubuntu-latest` never showed it. The failures sit in 3 of 174 attempts, about one in sixty; two of them are from the same day.

| Run (job) | Test (place in the run) | The request the system refused |
|---|---|---|
| 40724235428 (122943038523), 2026-10-28 | `project-instructions.spec.mjs:225` (30 of 68) | a font, `inter-vietnamese-wght-normal-CBcvBZtf.woff2` |
| 42169801756 attempt 1 (127734696746), 2026-11-06 | `project-instructions.spec.mjs:225` (33 of 80) | a font, `jetbrains-mono-latin-400-normal-V6pRDFza.woff2` |
| 42173255093 attempt 2 (127765820759), 2026-11-06 | `updates.spec.mjs:791` (80 of 80) | `page.goto` of the page itself (the `localStorage` error beside it is the error page's) |

In the traces of the first two the shape is the same: the first wave of the page (the document, the stylesheet, three scripts) takes four new connections; some 250 ms later the second wave starts (fonts, `/api/state`, `/api/studio/coding`, the event stream), and **the first request of that wave** fails without a byte sent, while the others of the wave are answered on sockets that are already open. It is a new connection from the browser to a Hub that was started a moment before. In the third, it is the first connection of the context.

### Where the system refused

Run 42198347379 (a throwaway branch, deleted; the run and its artifacts stay while GitHub keeps them) repeated `project-instructions.spec.mjs:225` and, as a control, `session.spec.mjs:8` for 14 minutes in four jobs of 2 to 4 workers, two of them with an ETW trace of `Microsoft-Windows-TCPIP` and `Microsoft-Windows-Winsock-AFD`. The test ran 546 times and the control 548. **One run of the test failed with `net::ERR_NO_BUFFER_SPACE`**, in a job with the trace and 3 workers (CI runs 1), and the request was the font of the first row, `inter-vietnamese-wght-normal-CBcvBZtf.woff2`, 2.6 s into the test. (Four other runs of the test, in the jobs of 3 and 4 workers, failed another way: the check that waits for the workspace path timed out after 15 s with `null`. That is not this error and was not looked into; the 6-worker jobs of the run before showed failures of the first-run setup under load, below. The control never failed.)

The trace of that job has 1.5 million events, none lost. It was taken with `logman start diagsock -ets -pf providers.txt -o sock.etl -f bincirc -max 1500 -nb 16 256 -bs 1024` (`providers.txt`: the two lines `Microsoft-Windows-TCPIP 0xffffffffffffffff 0x4` and `Microsoft-Windows-Winsock-AFD 0xffffffffffffffff 0x4`) and read with `tracerpt sock.etl -of CSV`. It has **one** failed bind, at 10:06:46.466 UTC: a `Microsoft-Windows-TCPIP` event 1006 and the matching Winsock-AFD bind, both with the status text "The transport address could not be opened because all the available addresses are in use", for a browser process (the Hub and the harness get consecutive ports in the trace, 63128-63140; the browser's processes get scattered ones). The bind is to `0.0.0.0` with no port, the bind that precedes every outgoing connection of the browser in the trace (`ConnectEx` needs a bound socket), and no connect for that socket follows. Winsock turns the status into WSAENOBUFS and Chromium into `ERR_NO_BUFFER_SPACE`. No other bind of the trace failed; the sampler, 0.17 s earlier, counted 332 of the 16,384 dynamic ports in use (280 in `TIME_WAIT`, 52 established) and 12.5 GB of memory free; and the same process had connected to the same Hub 0.56 s before, with its port given at once. What the trace does not say is why the system found no port among some 16,000 free ones.

### What it is not

| Suspect | What was measured (eight instrumented runs of the whole suite on `windows-latest`, 87 tests each) | Verdict |
|---|---|---|
| Workers times Hubs | `workers: 1` and `fullyParallel: false`: one browser and one Hub at a time | no, and there are no fewer workers to ask for |
| Connections used up | 1,268-1,346 connections opened per run (15 a test); at most 299 sockets in `TIME_WAIT` and 318 of the 16,384 ports of the dynamic range in use at once | no, a fiftieth of the range |
| Sockets left open | at the end of a run the socket table holds the system's listeners, a dozen established and about 300 `TIME_WAIT`, and no listener of a test | no |
| Memory | non-paged pool 165-247 MB, about 13 GB free | no |
| One image, one region | the failures ran on three images (`20261021.278.1`, `20261030.294.1`, `20261103.298.1`) in three regions; both images of 2026-11-06 are Windows build 26100.33674 | no |
| A slow loopback | every loopback connect in two of the traces took 0.1-0.4 ms (2.3 ms at the most), the browser's included | no, the system does not answer slowly and then give up |
| Another status in the system | the traces of five runs: every socket, bind, connect and accept ended in `STATUS_SUCCESS`, except what is expected (the harness polling a Hub that does not listen yet: refused; an IPv6 probe: unreachable; accepts cancelled at shutdown; reads that would block; a few connections reset or aborted at teardown) | nothing to see in a run that passes |

### What was run to make it happen

All on `windows-latest`. Everything that ran the suite, the tests or the browser was green or failed otherwise than with this error, except the one failure above:

| Run | What | Executions |
|---|---|---|
| 42194064573, 42194780316 | the whole suite with a per-second sampler (TCP counters, socket states, pool, CPU, the busiest processes); three with the ETW trace | 8 runs of 87 tests |
| 42194064573 | a Hub-like server in its own process and a client that opens its connections like a page load, at rest and with three busy processes | 1,815 cycles, 49,000 requests, 11,600 connections |
| 42194064573 | real headless Chromium against a Hub-like server: one context at a time, three at a time, and with three busy processes | 3,117 page loads, 19,200 connections |
| 42197225737 | the real tests that load the page (`session.spec.mjs`, three `studio.spec.mjs`, one `model-picker.spec.mjs`), repeated for 14 minutes: 3 workers, 3 with an ETW trace, 6, 6 with a trace, 3 beside two busy processes | 3,021 test runs, no `ERR_NO_BUFFER_SPACE` |
| 42198347379 | `project-instructions.spec.mjs:225` and, as a control, `session.spec.mjs:8`: 3, 3 with a trace, 4 and 2 with a trace workers | 546 and 548 test runs, **1 `ERR_NO_BUFFER_SPACE`** |

The 6-worker jobs of 42197225737 showed other failures that only a loaded machine makes, and they are not this one: about twenty `403` with code `csrf` from `POST /api/workspace/select` in the first-run setup, three `POST /api/session/redeem` whose body did not arrive in 10 s, two `401` from `/api/state` (none looked into here). At the job's own single worker none of them appeared in eight runs.

### The same error from a loop of `bind(0)`

Runs 42202695362 and 42202977330 asked whether the error can be made without the browser. A Python process called `bind(('0.0.0.0', 0))` and `bind(('127.0.0.1', 0))` in a loop, once with nothing else held and once with K sockets held on random ports of the range (the way the ports of many finished connections are scattered), on the default range (49152-65535) and on a range widened with `netsh int ipv4 set dynamicport tcp start=10000 num=55535` (10000-65534):

| Range | Held | Binds | Errors |
|---|---|---|---|
| default | none | 8,000,000 | 0 |
| widened | none | 8,000,000 | 0 |
| default | 4,000 (24% of it) | 4,000,000 | **329, all 10055** |
| widened | 4,000 (7% of it) | 4,000,000 | 0 |
| real headless Chromium, 3 workers loading pages for 4 minutes beside the held ports (default: 0, 4,000, 8,000; widened: 4,000, 8,000) | | 3,261 page loads | 0 |

The loop wrote down 283 of the 329 errors (it keeps the first 200 of a run: 200 of the 246 on the wildcard address, all 83 on `127.0.0.1`). All 283 came right after the same six binds, which had been handed ports 65526-65532 (65533 on `127.0.0.1`; a held port skipped), and they came every 12,139 to 12,163 binds, once per lap of the range. That reads like the allocator coming to the end of the range with every port up to it taken and not wrapping round in the same call; the probe did not write down which ports were held, so it is a reading and not a measurement. The wide range removed it, which mixes two changes (the density of held ports, and the length of a lap).

It is a different case from the one in CI, and nothing shows that they are the same: the TCP ports handed out in the second before the refusal in CI were 63128-63140 and 64441 (the Hub and the harness) and, for the browser's processes, 54000, 54660, 55400, 55405, 56421, 57775, 58574, 60344 and 64440: the highest is 1,094 below the end of the range; 2% of the range was in use, not 24%; Chromium beside 8,000 held ports (49% of the range) loaded 776 pages without an error. What they share is the status. One more thing is known: the end-of-run socket tables of three of the six runs that were read hold `TIME_WAIT` sockets at the top of the range (ports 65514-65518, 65422 and 65447), so the ports of the suite do reach the end of the range, and the end of it is where the probe failed.

### What is not proven

- That the failure of the loop is what happens in CI, or that Chromium's refusal has the same cause. The cause of the refusal in CI is not known: the trace shows the call and its status, not the reason.
- That the wider range lowers the rate in CI. At one failure in sixty runs it takes far more than a hundred green runs to see a drop, and the three green runs that a pull request needs are the gate, not evidence: three greens come about 95% of the time with no change at all.
- Why `project-instructions.spec.mjs:225` is where three of the four failures that have a place were (the fourth is the last test of a run). It types Vietnamese text, which makes the page ask for the `inter-vietnamese` font after the first wave, and the other font in the table is also a late request; a new connection that late is the guess, and no test of it was made.
- Anything about `ubuntu-latest`.

### What changed, and what to do if it comes back

- On the Windows job of CI the browser writes a Chromium NetLog (`playwright.config.mjs`, `netLogArguments`): `test-results/netlog/chromium-<pid>.json`, one file per worker, in the artifact `react-e2e-windows-latest` (45 MB for the 87 tests of a whole run, as measured in the artifact of the first green run, where the whole artifact is 8.8 MB zipped; 3.1 MB for 9 tests on a developer machine). That green run's file is complete JSON with 302,130 events and 476 `TCP_CONNECT_ATTEMPT`, every one ending `net::OK`: that is what a run without the error looks like. Open a file at `chrome://net-import` and look for the events that carry `net_error` -176: they should say which request was refused and when (expected: the end of a `TCP_CONNECT_ATTEMPT` or `TCP_CONNECT_JOB_CONNECT`, whose begin event holds the address), and the `SOCKET_POOL` and `HTTP_STREAM_JOB_INIT_CONNECTION` events before them say how many sockets the browser held and which requests wanted one. No real failure has been captured with it yet, so what it shows is an expectation. It does not say why the system refused; for that, a trace as above is needed.
- The failure message of the fixture now says what `net::ERR_NO_BUFFER_SPACE` is (the system refusing a port for a new connection, not the page) and points here. It is still a failure (`e2e/refused-socket.mjs`, held by `tests/e2e-gate.test.mjs`).
- The job widens the IPv4 dynamic port range before it installs or runs anything (step `Widen the dynamic TCP port range (Windows)` of `react-e2e`, held by `tests/ci-windows-port-range.test.mjs`). It is a hedge on the evidence of the loop above and nothing more; the job log of the first green run printed `Start Port : 10000` and `Number of Ports : 55535`. The IPv6 range is as it was (the Hub is reached on `127.0.0.1`). The wider range gives the ports 10000-49151 to outgoing connections, and the job listens on no fixed port among them: the Hub, the mock providers and the update feed take port 0 or `freePort()`, and the one fixed port, 3007 in `companion-ipc.spec.mjs`, is below. (Since 2026-11-25 the range starts at 10081: the next section.) If the error comes back with the step in place, the widening was not the answer: say so here and take the step out (it is a commit of its own).

No retry was added: the rules below are for the Node suites of `run-all.mjs` and say nothing of this one. A retry that keeps every assertion would have to be limited to this single signature: `retries: 1` for the Windows job in the Playwright configuration, and a reporter that turns the run red unless every retried test failed first with only `net::ERR_NO_BUFFER_SPACE` (and, for the page that never loaded, the `localStorage` error of the error page), with a `::warning` for each. That is a change of the rules and the owner's to make; it is not made here.

## A port fetch refuses: 10080 in the widened range (read with `gh` on 2026-11-25)

`React / real Local Hub E2E (windows-latest)` failed in run 45396561711 (`main` at 674875e4, 2026-11-24): 1 failed, 102 passed. In `rollback.spec.mjs:124` the connection step of the setup screen, "Lưu & kiểm tra", got `POST /api/ai/test` → 502 `gateway_probe_failed`. The tree is the one of the pull request head fcb919ab, which had passed.

The Hub of that test was on port 10081. The fixture starts the mock provider (`listen(0)`) and then asks for the Hub's port (`freePort()`), and Windows hands such ports out one after the other (eight pairs on a Windows 11 machine: each second port is the first plus one), so the mock provider was most likely on **10080**. That port is on the block list of the Fetch standard: Node's `fetch` refuses it ("bad port") before it sends anything, and the Hub reports an endpoint that cannot be reached. The step above had made it possible: the default Windows range starts at 49152 and holds no blocked port, the widened one started at 10000.

Reproduced on a Windows 11 machine with a real Hub and the mock provider on a fixed port: 10079 and 10081 pass the check; 10080 gives the same 502 with the same (masked) message, and the mock sees no request. **Not shown:** the port of the mock in the failed job itself (the trace in its artifact was not opened).

The range now starts at 10081 (10081-65534, 55,454 ports instead of 55,535). `tests/ci-windows-port-range.test.mjs` reads the range from `ci.yml` and asks Node's `fetch` about every port of it, with a dispatcher that sends nothing; it named 10080, and only 10080, in the old range. The 164 runs of `ci.yml` since 2026-11-20 hold 171 attempts of this job; 163 reached the E2E step: 149 passed, 11 were cancelled in it and 3 failed, one of them with this error (the other two, both of 2026-11-20: an `EPERM` of a rename in `rollback.spec.mjs:179`, and a focus check in `rollback.spec.mjs:65`). None failed with `net::ERR_NO_BUFFER_SPACE`; at one in sixty that happens by chance about once in thirteen, so it says little about the widening.

## A task that started in the old folder: the screen recorded the choice after the Hub's answer (read with `gh` on 2026-11-21)

`React / real Local Hub E2E (ubuntu-latest)` failed once in run 44813034061 (pull request 133, head 3137202a) at `e2e/agents.spec.mjs:80`: the task sent right after a click on the sidebar row `second-workspace` started in the primary folder. The trace in the `react-e2e-ubuntu-latest` artifact has the page send `POST /api/workspaces/activate` 14 ms after the click and `POST /api/tasks/start` 104 ms after it, with `"workspacePath"` naming the primary folder; the Hub answered the activation 13 ms later (117 ms in all). The sidebar waited for that answer before it recorded the choice, and the conversation screen starts a task in the folder the store holds. On Windows the Hub answered before Playwright's next three steps, so the test passed there 4 of 4 times. A second path to the same result was found while reading this one: a folder added with the sidebar's `+` (or typed, or from the header, Settings or the Git worktree picker) was recorded while the cached Hub state did not have it yet, and the sidebar puts a choice that is not in its cached list back to the cached active folder, so the new folder stayed unchosen while the Hub had it active.

The fix is in `ui/src/lib/workspace-choice.ts`: a folder already in the list is recorded at the click and the Hub is told afterwards (a refusal puts the screen back unless the owner has moved on), and a folder just added goes into the cached list, with the Hub's own answer, before it is recorded. `e2e/agents.spec.mjs` now holds the activation back 1.5 s, so the click, "Hội thoại mới" and the message always come before the answer, and a second test adds a folder with `+`; both failed every time on the old screen on a Windows 11 machine and pass on the new one. `ui/tests/workspace-choice.test.mjs` holds the same orders without a browser.

## Retry, `FLAKY`, and the streak gate

`node tests/run-all.mjs --retry-failed-once` (used by `ci.yml`) runs a suite that **failed or timed out** a second time, once.

| First attempt | Second attempt | Result | Counts as |
|---|---|---|---|
| passes | not run | `PASS` | pass |
| fails or times out | passes | **`FLAKY`** | `summary.flaky`, never `summary.pass` |
| fails or times out | fails or times out | `FAIL` / `TIMEOUT` ("failed twice") | fail / timeout |
| fails or times out | skips | `FAIL` ("a skip never rescues a failure") | fail |

A `FLAKY` entry in `summary.json` carries both attempts with their exit codes, notes and **the output of the attempt that failed**; the console prints that output under the table line, and GitHub Actions gets a `::warning title=FLAKY suite` annotation and a line in the step summary. One `FLAKY` suite does not make the run red (a retry exists for the rare accident); `--fail-on-flaky` makes it red where nothing should need a retry.

The same suite passing only on retry in run after run is a defect, not an accident. `scripts/ci-flaky-gate.mjs` (job `flaky-gate` of `ci.yml`, on pushes to `main` only, after `hub-tests` succeeded) adds up the `FLAKY` counts of the `hub-test-summary-*` artifacts of this run and of the previous ones and **fails when this run and the two runs of `main` before it each had one**. Since the split into shards (below) a run has one such artifact per job, twelve today; the gate gets `--expect-summaries 12` and stops with an error (exit 2) when this run has another number, so a missing or misnamed shard cannot leave it judging part of the suites. Definitions: a *flaky run* has more than 0 `FLAKY` suites in its summaries (a summary from before the retry existed counts 0); a run with no readable summary is *unknown* and ends a streak, because the gate never fails on something it did not see; the history is the previous completed `push` runs of `CI` on `main` that ended in success or failure, newest first. The script only reads GitHub (`gh run list`, `gh run download`; the artifacts go to a temporary folder). `tests/verify-test-runner.mjs` tests the retry rules, the decision function and the command line against fixture folders; mutating any of them (FLAKY reported as PASS, a skip rescuing a failure, an off-by-one streak, unknown counted as flaky) fails it.

## G1-8, and what it cannot be

Gate G1-8 asks for a failure share of the completed runs on `main` of at most 10% **and** four consecutive weekly releases. The owner has decided there is no release until the whole roadmap is done, so the second half cannot be met as written. The evidence that stands in for it, once the first half holds: four consecutive weeks in which the completed `CI` runs on `main` have a failure share of at most 10% (`node scripts/ci-health.mjs --since <date>` reports it), with no streak of `FLAKY` runs (`flaky-gate` green on every push), plus a dry run of the release pipeline once one exists. The two must be read together: a retry turns a flaky suite into a pass as far as the failure share goes, so a share of at most 10% only means something next to the number of `FLAKY` suites per run (every summary has it), and a month of green runs with a FLAKY suite in each of them is not the evidence. The share on `main` since 2026-10-17 is 2 of 17 (11.8%), too few runs to claim anything. One exception to "no release": on 2026-10-25 the owner asked for a single test build, 3.10.0, published as a pre-release. If its publication succeeds it is the dry run of the release pipeline that this paragraph asks for; it is not one of the four weekly releases and the rule for the roadmap's own releases stands. A second test build, 3.10.1, with the fixes and notices made after 3.10.0, was prepared on the same day on the same terms (a pre-release, never the latest release). Later the same day the owner asked for a normal release of the same line, 3.10.2, published as the latest release; it is not one of the four weekly releases either, and the rule for the roadmap's own releases stands. On 2026-10-27 the owner asked for another normal release, 3.11.0, the first with the Update button, published as the latest release; it is not one of the four weekly releases either, and the rule for the roadmap's own releases stands. On 2026-10-28 the owner asked for another normal release, 3.11.1, signed with the same key and published as the latest release; it is not one of the four weekly releases either, and the rule for the roadmap's own releases stands. On 2026-10-29 the owner asked for another normal release, 3.11.2, signed with the same key and published as the latest release, with the fixes that were merged after 3.11.1; it is not one of the four weekly releases either, and the rule for the roadmap's own releases stands.

## The Hub tests job and its time limit (read with `gh` on 2026-11-04)

`hub-tests` in `ci.yml` had `timeout-minutes: 20` (1200 s). The Windows jobs grew until they touched it: over the 14 most recent runs (7c22b338 back to 197041b2) they took **886-1214 s** (Node 22: 1005-1189 s; Node 24: 886-1214 s, median about 1100 s), Ubuntu **598-704 s**. On the push of `7c22b338` (run 41666680118) `Hub tests (windows-latest, Node 24)` was **cancelled at 1214 s** although every step had passed (its summary showed 176/176 PASS). That is a timeout, not a test failure.

Why it grew: `tests/run-all.mjs` runs the suites one after another, and the sum of their times is the job. Summaries of runs 41666496424, 41666680118 and 41683447858: 172 suites took 892-1092 s on Windows, 176 suites 1077-1090 s. No suite dominates: the slowest on Windows are `verify-git-push` (51-75 s), `verify-local-backend` (50-60 s), `verify-e2e-recovery` (54-56 s), `verify-hub-auth` (35 s), `verify-hub-listener` (32-34 s) and `verify-shell-runner` (30-31 s). Each recent addition costs 5-10 s, so no one suite is the cause, and the machine speed of the hosted runner moves a run by 100-300 s (886 s and 1214 s for the same code). The suites share ports, temp directories and one Git identity, so running them in parallel is not a cheap, safe change; no test is skipped or removed.

Change: `timeout-minutes: 30` (1800 s), 48% above the slowest run seen (1214 s). Only `hub-tests` changed; the other jobs' limits, the matrix, `concurrency` and the triggers are as before. If the Windows jobs approach 25 minutes, split the suites across two jobs rather than raising the limit again.

**2026-11-21: 45 minutes, as a stopgap.** With 213-217 suites the Windows jobs reached the limit: on the stacked heads of the merge of seven approved PRs, `Hub tests (windows-latest, Node 22)` of PR #131 (run 44803028865) and `Hub tests (windows-latest, Node 24)` of PR #126 were cancelled at 30m13s and 30m15s with no failed suite (the last suites logged were `verify-update-apply` and its neighbours), and both Windows jobs of PR #134 (run of 82a122c3) at 30m13s; the jobs that finished took 24m22s-25m30s on Windows and 16-18 min on Ubuntu. A re-run passed once and failed the next time, so the limit, not a test, decided. `timeout-minutes: 45` unblocks the queue of merges; it does not answer the rule above. The fix is still the split into two jobs (a `--shard <i>/<n>` option of `tests/run-all.mjs` and a shard axis in the matrix, every suite still on every OS and Node version), after which the limit goes back to 30.

### Two shards (2026-11-21)

Since 2026-11-24 there are three: the next section has the current numbers, the rule of the split and how to refresh the weights.

Measured before the change, on the last push to `main` (run 44837366424, commit `2dfcd9c1`, 218 suites, all PASS): `Hub tests (windows-latest, Node 22)` took **31.8 min** (30.1 of them in the suites), Node 24 28.8 min, Ubuntu 17.0 and 17.4 min. The suite times in the four Windows summaries of that run and of run 44832551238 (`00e945b2`) add up to 1631-1889 s. The 45-minute stopgap was holding a job that was already past 30.

What changed:

| | Before | After |
|---|---|---|
| Matrix of `hub-tests` | `os` x `node` = 4 jobs | `os` x `node` x `shard: [1, 2]` = **8 jobs**; every OS and Node version still runs every suite, in two halves |
| Job names | `Hub tests (windows-latest, Node 22)` | `Hub tests (windows-latest, Node 22, 1/2)` and `Hub tests (windows-latest, Node 22, 2/2)`, the same for the other three |
| Command | `run-all.mjs --no-skip all --retry-failed-once --json ...` | the same with `--shard ${{ matrix.shard }}/2` |
| Artifacts | `hub-test-summary-<os>-node<n>`, `proof-tree-budget-<os>-node<n>` | the same names ending `-shard<i>` (two jobs of a run cannot upload one name); only the shard that holds `verify-proof-tree` uploads the budget |
| `timeout-minutes` | 45 (stopgap) | **30** |
| `flaky-gate` | reads `hub-test-summary-*` | the same pattern, which matches the eight artifacts, and `--expect-summaries 8` |

Branch protection: `main` has none and no ruleset (read with `gh api` on 2026-11-21), so no required check waits for the old names. If required checks are added later, they need the eight new names.

Why weights and not a hash of the name: the same 218 suites and the same eight summaries, split two ways (share of the suite time in the heavier shard):

| Split | Windows (4 jobs) | Ubuntu (4 jobs) |
|---|---|---|
| greedy by the mean Windows seconds (chosen) | 50.1-50.4% | 53.2-54.4% |
| SHA-256 of the name, modulo 2 | 56.9-57.5% | 60.7-61.1% |

The weights are the Windows times because Windows is the job that nears the limit; Ubuntu is less even with them and far from it.

### Three shards (2026-11-24)

Measured with `gh` before the change: minutes of each Windows job and of the slowest Ubuntu job, on four pushes to `main` and the head of PR 161 (every suite PASS in all of them).

| Run | Commit | Suites | Node 22, 1/2 | Node 22, 2/2 | Node 24, 1/2 | Node 24, 2/2 | Slowest Ubuntu |
|---|---|---|---|---|---|---|---|
| 45205933832 | `8a0a985b` (`main`) | 235 | 23.2 | 22.2 | 23.7 | 18.8 | 12.9 |
| 45237446406 | `95f3cebd` (`main`) | 235 | 19.3 | 19.6 | 23.5 | 19.0 | 11.8 |
| 45242085977 | `fcdcffbf` (`main`) | 236 | 22.7 | 23.2 | 16.9 | 23.7 | 11.4 |
| 45243351005 | `b6634da4` (PR 161) | 240 | 21.6 | **27.4** | 22.5 | 24.4 | 12.5 |
| 45248300952 | `28383523` (`main`, the same tree) | 240 | 25.0 | **26.6** | 17.9 | 25.7 | 11.6 |

The 240 suites take 2418-2816 s of suite time in one Windows cell (both shards added up, the four cells of the last two runs), so two perfectly even shards are 20-23.5 minutes of suites and 2-2.5 more of setup: whatever the weights, the slowest job is at about 26. The shards were not even either: in the last two runs the heavier one had 51-59% of the suite time. The weights were of 2026-11-21 and listed 218 suites; the 22 added since weighed the mean of those, 8.1 s each, and take 29 s each on average (647 s in all; `verify-proof-reproduce` 98 s, `verify-proof-gate-agent` 59 s, `verify-proof-checks` 58 s), and the 218 had grown from 1770 to 1985 s (`verify-local-backend` 57 to 97 s, `verify-task-review` 8 to 30 s). The heaviest shard of three is 33.5-34.5% of the suite time in each of the same four Windows cells with the new weights (766-951 s), and would have been 35.8-37.3% with the old ones.

What changed:

| | Before | After |
|---|---|---|
| Matrix of `hub-tests` | `shard: [1, 2]` = 8 jobs | `shard: [1, 2, 3]` = **12 jobs**; every OS and Node version still runs every suite, in three parts |
| Job names | `Hub tests (<os>, Node <n>, 1/2)`, `..., 2/2)` | `Hub tests (<os>, Node <n>, 1/3)`, `..., 2/3)`, `..., 3/3)` |
| Command | `--shard ${{ matrix.shard }}/2` | `--shard ${{ matrix.shard }}/3` |
| Artifacts | `...-shard1`, `...-shard2` | `...-shard1`, `...-shard2`, `...-shard3` |
| `flaky-gate` | `--expect-summaries 8` | `--expect-summaries 12` |
| `shard-weights.json` | 218 suites, measured 2026-11-21 | 240 suites, the eight Windows summaries of runs 45248300952 and 45243351005 |
| `timeout-minutes` | 30 | 30 |

Measured after the change, on the first run of the pull request (run 45333197196, commit `fa06f8bc`, 240 suites): minutes of each job, and in brackets the seconds of its suites.

| | 1/3 | 2/3 | 3/3 |
|---|---|---|---|
| windows-latest, Node 22 | **17.8** (957) | 15.0 (795) | 14.6 (785) |
| windows-latest, Node 24 | 17.5 (932) | 14.8 (793) | 17.0 (910) |
| ubuntu-latest, Node 22 | 9.5 (536) | 6.6 (374) | 6.6 (354) |
| ubuntu-latest, Node 24 | 8.1 (447) | 7.2 (399) | 7.3 (405) |

The twelve summaries hold 80 + 80 + 80 suites in each of the four cells, each of the 240 suites exactly once and all PASS, and each job ran the list that `--list --shard <i>/3` prints for it. The slowest job took 17.8 minutes (27.4 and 26.6 before), no job waited more than 2 seconds for a machine, and the run took 17.9 minutes. The heaviest Windows shard was 37.7% (Node 22) and 35.4% (Node 24) of the suite time, not the predicted 33.3%, mostly because the machines differ: the median suite took 0.89 to 1.05 of its weight depending on the job. This is one run.

The limit, the rule of the split and the list of suites are as before. Branch protection: `main` has none and no ruleset (read with `gh api` on 2026-11-24), so no required check waits for the old names. If required checks are added later, they need the twelve new names.

**The split.** `tests/run-all.mjs --shard i/n` takes the i-th of n parts of the suite list. The suites listed in `DATGOLD-HUB/tests/shard-weights.json` (seconds per suite) are placed heaviest first, by name among equals, each on the shard with the least weight so far (the lower number among equals); then the suites the file does not list, by name, each weighing the mean of the listed suites that exist. Every job computes the same parts from the same list and file (whole milliseconds, code-unit name order: nothing depends on the machine), the parts together are the whole list with each suite once, a new suite never moves a listed one, and `--filter` picks from a shard after the split. Without the file every suite weighs the same. With the committed file the shards are 80 + 80 + 80 suites (877 s each by the weights). `tests/verify-test-runner.mjs` holds the rule with worked examples (2 and 3 shards, an unlisted suite, a stale entry), the coverage for 1 to 13 shards, `--filter`, `--retry-failed-once` and `--no-skip` inside a shard, `summary.shard` in the JSON, and the real list, in as many shards as the axis of `ci.yml` has: each suite in exactly one of them, and the heaviest shard within the bound that this greedy split always meets (at most total / n + (1 - 1/n) x the heaviest suite: 35.8% for three shards today); `tests/mutation/test-runner-shards.json` breaks the rule 13 ways and each is caught. `tests/verify-ci-triggers.mjs` holds the workflow to it: at least three shards, the shard axis on every cell, the same n in the command, the job and artifact names, 30 minutes, the expected count of the gate, and the header of the job and the step that runs the suites word for word (the number of shards and the OS and Node axes are read from the file), so that no condition, `continue-on-error`, variable, shell or extra command beside them makes a red suite green.

**Refreshing the weights.** When the Windows shards drift apart by more than a couple of minutes (many suites added since the measurement, or a suite that became much slower), rebuild the file from runs of `main`:

```bash
gh run download <run id> --repo pddczpl/DatGold-CodingAgent --pattern 'hub-test-summary-windows-*' --dir weights-in   # one or more runs
node scripts/ci-shard-weights.mjs --from weights-in --out DATGOLD-HUB/tests/shard-weights.json --note "runs <ids> on main"
```

It takes the mean of each suite's time over the Windows summaries in which it passed (a `FLAKY` time includes the failed attempt), and names the summaries it read in the file. A refresh moves suites between shards; that is expected. When a shard itself nears 25 minutes with fresh weights, add a fourth (the axis, the `/3` of the command and of the job name, and `--expect-summaries`, which `verify-ci-triggers` checks agree) rather than raise the limit.

## Not verified here, and open

- The flaky gate with twelve summaries: it runs on pushes to `main` only, so the first push after the split is its first run. The shard durations above are of one run; the weights are refreshed when later runs drift apart.
- The first real run of `docs-gates.yml`, of the changed concurrency expressions, and of the claims job: nothing here can start a GitHub run. They are checked by the trigger model and by running the same commands locally (`verify-docs`, `verify-trust-labels`, `verify-notices`, `verify-threat-model`).
- `publish-v*.yml`: these 24 release workflows (one per release up to v3.11.2) started on **every** push to `main` (18 files) or every completion of CI on `main` (6 files) and ended "skipped" unless the commit message named their release, so each merge to `main` cost 24 extra runs. They were replaced by the one hand-started `release.yml` ([RELEASING.md](RELEASING.md)); `tests/verify-ci-triggers.mjs` fails when a `publish-v*.yml` comes back or `release.yml` gets a `push` trigger. The run count per merge on `main` after the change is measured by `scripts/ci-health.mjs` on GitHub, not here.
