// End-to-end (P9 ac-19): a conversation resumed after the REAL Hub process was killed and started again on the same state folder.
//
// tests/verify-session-resume.mjs copies the files of a running task and resumes from the copy in a new runner, in one process. This suite kills a
// real Hub (hub.mjs as a child process, tests/e2e/hub-process.mjs): SIGKILL elsewhere, on Windows a forced kill of the Hub's own process tree
// (taskkill /T /F on the pid of the Hub this test started, never by name). No handler runs and no file is flushed. A second Hub then starts on the
// same state folder and the person continues. The model is the strict scripted server (tests/e2e/mock-model-server.mjs, Chat Completions), and
// what the Hub sent it is checked request by request:
//
//   A. Conversation [A] makes three calls that complete (spawn_agent, a 5 MiB answer of an external MCP server, read_file) and answers; the
//      owner's Stop hook sends the answer back once ("run slow.js"), and the model calls run_command, which writes runs.txt and is still running
//      when the Hub dies: an ambiguous mutation, dispatched and never recorded.
//      After the restart: the task is paused and uncertain; what the dead Hub left (its instance lock, the run marker of the task) is taken over and
//      cleaned up; the first request of the resumed run carries the three outputs under the call ids the model gave them, byte for byte as before
//      (the 5 MiB one included), and the hook's objection; the command is not in the history, it is listed as unverified with its arguments and as
//      a call with no recorded result; nothing ran again (the replayed calls are counted and printed: 0); the run completes.
//      The counters: the block the hook used in run 1 is journaled with its feedback; the resumed run has a hook budget of its own (docs/HOOKS.md,
//      "The next run of the conversation has a budget of its own"), so the hook sees its first answer as a first answer and nothing is used.
//   C. The agent that [A] started with spawn_agent ([C], its own worktree and runner) had read b.txt and was waiting for the model when the Hub
//      died. After the restart it is paused; continued, its first request carries its read under its call id, and it completes.
//
// Killing a process is noisy on a loaded Windows runner: the kill has a bounded budget of attempts, each waiting for the exit of the Hub, and every
// wait in this suite waits for a condition (a file on disk, a request at the mock, a state), never for a fixed time. The runner's own bounded retry
// (tests/run-all.mjs --retry-failed-once, as CI runs it) reports a suite that fails once and then passes as FLAKY, never as PASS.
import fs from 'node:fs';
import path from 'node:path';
import { eventually, runScenario } from './e2e/harness.mjs';
import { HUB_ROOT, connectModel, continueTask, setMode, startTask, taskkillTree, waitForState, within } from './e2e/hub-process.mjs';
import { gitInit, makeCalcProject, writeFiles } from './e2e/fixtures.mjs';
import { describeConversation } from './e2e/mock-model-server.mjs';
import { call, say, toolText } from './e2e/scenarios.mjs';
import { runtimeRoot } from './support/mcp-tools.mjs';
import { NO_RESULT_HEADER, RESUME_NOTE_HEADER } from '../lib/history-journal.mjs';

const WIN = process.platform === 'win32';
const BIG_BYTES = 5 * 1024 * 1024;
const BIG_LINES = BIG_BYTES / 64;
// An external tool is <server>.<tool> (lib/manager.mjs internalCatalog); the model reaches it through mcp_call.
const BIG_TOOL = 'big.big_report';
const BIG_SERVER = path.join(HUB_ROOT, 'tests', 'fixtures', 'mcp-big-output-server.mjs');
const KILL_ATTEMPTS = 3;
const KILL_WAIT_MS = 10_000;
const RESUME_WORDS = 'Continue after the restart.';
const CHILD_GOAL = '[C] Read b.txt and report its first line.';
// The host message a Stop hook's objection becomes (lib/lifecycle-hooks.mjs feedbackText), and the hook program the owner configures.
const HOOK_FEEDBACK = '[Hook feedback · Stop';
const HOOK_PROGRAM = path.join(HUB_ROOT, 'tests', 'fixtures', 'hook-program.mjs');
const HOOK_LIMIT = 8;
// slow.js: one line in runs.txt each time it starts, then it lingers until the test writes stop-slow (or 300 s pass), so the number of lines says
// how many times anything started it, and nothing it leaves outlives the test for long.
const SLOW_SCRIPT = [
  "const fs = require('node:fs');",
  "fs.appendFileSync('runs.txt', 'start\\n');",
  "const started = Date.now();",
  "setInterval(() => { if (fs.existsSync('stop-slow') || Date.now() - started > 300000) process.exit(0); }, 200);",
  '',
].join('\n');

/** The conversation a request belongs to: the marker of the first user message that has one ([A] or [C]). */
const ownerOf = (users) => { for (const text of users) { const found = /\[(A|C)\] /.exec(text); if (found) return found[1]; } return '?'; };
const textOf = (message) => (typeof message?.content === 'string' ? message.content : Array.isArray(message?.content) ? message.content.map((part) => part?.text ?? '').join('\n') : '');
/** The calls (id, name, arguments) and the tool outputs (id, text) of a Chat Completions request, in order. */
function wire(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  return {
    calls: messages.filter((message) => message.role === 'assistant').flatMap((message) => (message.tool_calls ?? []).map((entry) => ({ id: entry.id, name: entry.function?.name, arguments: entry.function?.arguments }))),
    outputs: messages.filter((message) => message.role === 'tool').map((message) => ({ id: message.tool_call_id, text: textOf(message) })),
    users: messages.filter((message) => message.role === 'user').map(textOf),
  };
}
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
/** The records of a transcript.jsonl (a last line a dying process left unfinished is skipped, as the loader skips it). */
const records = (file) => {
  const all = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  const out = [];
  for (const [index, line] of all.entries()) { try { out.push(JSON.parse(line)); } catch (error) { if (index !== all.length - 1) throw error; } }
  return out;
};
/** The folder of a task (by id) under the Hub's state folder: api-tasks/<id> for a conversation, api-conversations/.../tasks/<id> for an agent. */
function taskFolder(stateDir, id) {
  const walk = (folder, depth) => {
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return null; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(folder, entry.name);
      if (entry.name === id && fs.existsSync(path.join(full, 'task.json'))) return full;
    }
    if (depth === 0) return null;
    for (const entry of entries) if (entry.isDirectory()) { const found = walk(path.join(folder, entry.name), depth - 1); if (found) return found; }
    return null;
  };
  return walk(stateDir, 6);
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/**
 * Kills the Hub this test started, by its own process handle, as a crash does: on Windows a forced kill of its process tree (taskkill /T /F on its pid:
 * the command and the MCP server it started go with it), elsewhere SIGKILL of the Hub, then of its process group (it was started detached, as the leader
 * of its own group) so that nothing it started outlives it. A bounded number of attempts, each waiting for the exit of the Hub. Returns the attempts used.
 */
async function killHard(hub, t) {
  let attempts = 0;
  while (hub.running && attempts < KILL_ATTEMPTS) {
    attempts += 1;
    if (WIN) { if (!taskkillTree(hub.pid)) { try { process.kill(hub.pid, 'SIGKILL'); } catch { /* already gone */ } } }
    else { try { process.kill(hub.pid, 'SIGKILL'); } catch { /* already gone */ } }
    if (await within(hub.exited, KILL_WAIT_MS)) break;
    t.note(`kill attempt ${attempts} of ${KILL_ATTEMPTS}: the Hub (pid ${hub.pid}) still runs ${KILL_WAIT_MS} ms later`);
  }
  if (!WIN) { try { process.kill(-hub.pid, 'SIGKILL'); } catch { /* the group is gone */ } }
  return attempts;
}

await runScenario({
  name: 'session-resume-hub',
  summary: 'a real Hub killed during a run that had 3 completed calls (one of 5 MiB) and a running command, started again on the same state folder: the resumed requests carry the outputs under their call ids, nothing is replayed, the command is unverified, the agent it started resumes',
  budgetMs: 170_000,
}, async (t) => {
  const runtime = runtimeRoot();
  if (!runtime) t.skip('the MCP client SDK is not installed (npm ci --ignore-scripts --no-audit --no-fund --prefix scripts/mcp-runtime)');
  const project = path.join(t.scratch, 'proj');
  makeCalcProject(project);
  writeFiles(project, { 'a.txt': 'alpha file\n', 'b.txt': 'bravo first line\nbravo second line\n', 'slow.js': SLOW_SCRIPT, '.gitignore': 'runs.txt\nstop-slow\n' });
  gitInit(project, t.scratch);
  const stateDir = path.join(t.scratch, 'state');
  const runsFile = path.join(project, 'runs.txt');
  const serverCalls = path.join(t.scratch, 'big-calls.txt');
  t.own(() => fs.writeFileSync(path.join(project, 'stop-slow'), ''));
  const env = { CHATMCP_MCP_RUNTIME_DIR: runtime };
  const live = { hub: null };
  const probe = { a: null };

  const mock = await t.mock({
    scenario: 'resume',
    keepBodies: true,
    scenarios: {
      resume: async (ctx) => {
        const who = ownerOf(ctx.users);
        const resumed = ctx.prompt.includes(RESUME_WORDS);
        if (who === 'A' && !resumed) {
          // After the owner's Stop hook sent the answer back, the model runs the command the hook asked for (and the Hub dies while it runs).
          if (ctx.prompt.startsWith(HOOK_FEEDBACK)) return ctx.turn === 0 ? call('run_command', { command: 'node slow.js', timeout_seconds: 600, description: 'Run slow.js (it appends to runs.txt)' }) : say('[A] unexpected: run 1 went on past the command.');
          if (ctx.turn === 0) return call('spawn_agent', { goal: CHILD_GOAL });
          if (ctx.turn === 1) return call('mcp_call', { name: BIG_TOOL, arguments_json: '{}' });
          if (ctx.turn === 2) return call('read_file', { path: 'a.txt' });
          return say('[A] Done: the helper is started and both files are read.');
        }
        if (who === 'A') {
          if (ctx.turn === 0) {
            // What had run in the new process when the model was first asked: the tool events of this run, the server's calls and slow.js's starts.
            // And where the killed command is now, before any tool of this run can overwrite the task's pending call: moved to the unverified
            // operations, once, and no longer the task's pending call.
            const task = (await live.hub.get(`/api/tasks/${probe.aId}`)).json;
            const since = task.events.findLastIndex((event) => event.type === 'continuation');
            probe.a = {
              toolEvents: task.events.slice(since + 1).filter((event) => /^tool_/.test(event.type)).length, server: lines(serverCalls).length, runs: lines(runsFile).length,
              pendingCall: task.pendingCall ?? null, unverified: task.unverifiedOperations?.length ?? null, unverifiedTool: task.unverifiedOperations?.[0]?.toolName ?? null,
            };
            return call('read_file', { path: 'runs.txt' });
          }
          const starts = (toolText(ctx.last).match(/start/g) ?? []).length;
          return say(`[A] runs.txt has ${starts} start line(s). The command was not run again.`);
        }
        if (who === 'C' && !resumed) {
          if (ctx.turn === 0) return call('read_file', { path: 'b.txt' });
          // The agent waits for the model when the Hub dies: the answer stops after its first event and never ends.
          return { text: '[C] never sent', fault: { kind: 'stall', afterEvents: 1 } };
        }
        if (who === 'C') return say(`[C] b.txt starts with: ${/bravo first line/.test(ctx.allResults.join('\n')) ? 'bravo first line' : 'unknown'}`);
        return say('unexpected conversation');
      },
    },
  });
  const requestsOf = (who) => mock.state.requests.filter((entry) => entry.body && ownerOf(describeConversation(entry.body).users) === who);

  // ---- the first Hub
  const hub1 = await t.hub({ project, stateDir, env });
  live.hub = hub1;
  t.must(hub1.port !== 3007, 'the test Hub never takes the owner\'s port');
  await connectModel(hub1, mock, { contextWindowTokens: 2_000_000 });
  await setMode(hub1, 'autonomous');
  const post = (hub, route, body) => hub.request('POST', route, body);
  const server = { transport: 'stdio', command: process.execPath, args: [BIG_SERVER, '--bytes', String(BIG_BYTES), '--count-file', serverCalls], trust: { annotations: true }, timeouts: { connectMs: 25_000, callMs: 60_000 } };
  t.must((await post(hub1, '/api/mcp/server/upsert', { id: 'big', server })).status === 200, 'the owner adds an MCP server whose tool answers 5 MiB');
  t.must((await post(hub1, '/api/mcp/server/approve-launch', { id: 'big', expectedFingerprint: (await post(hub1, '/api/mcp/server/launch-record', { id: 'big' })).json.fingerprint })).status === 200, 'approves its launch');
  t.must((await post(hub1, '/api/mcp/server/test', { id: 'big' })).json?.ok === true, 'it connects');
  t.must((await post(hub1, '/api/mcp/server/approve-tools', { id: 'big', expectedFingerprint: (await post(hub1, '/api/mcp/server/tool-review', { id: 'big' })).json.fingerprint })).status === 200, 'approves its tool');
  t.must((await post(hub1, '/api/mcp/server/tool-policy', { id: 'big', default: 'allow' })).status === 200, 'and allows it without a question');
  // The owner's Stop hook (tests/fixtures/hook-program.mjs): it objects once ("run slow.js"), then lets every answer through, and logs what it was given.
  const hookLog = path.join(t.scratch, 'stop-hook.jsonl');
  const hookPlan = path.join(t.scratch, 'stop-hook-plan.txt');
  const hookSpec = { logPayload: hookLog, plan: { file: hookPlan, steps: [{ exit: 2, stderr: 'Run slow.js before you finish.' }, { exit: 0 }] } };
  fs.writeFileSync(path.join(stateDir, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: process.execPath, args: [HOOK_PROGRAM, JSON.stringify(hookSpec)] }] }] } }));
  const hookCalls = () => lines(hookLog).map((line) => JSON.parse(line));

  // ---- [A] runs: three calls complete, an answer the Stop hook sends back, then run_command, which is running when the Hub dies
  const a = await startTask(hub1, '[A] Start a helper, read the big report and a.txt, then finish.');
  probe.aId = a.id;
  const aFolder = await eventually(() => taskFolder(stateDir, a.id), { label: 'the folder of [A]' });
  await eventually(() => {
    const saved = readJson(path.join(aFolder, 'task.json'));
    return lines(runsFile).length === 1 && saved?.pendingCall?.phase === 'executing' && saved.pendingCall.toolName === 'local.run_command';
  }, { timeoutMs: 90_000, intervalMs: 100, label: '[A]: slow.js to start and its call to be saved as executing' });
  const childId = await eventually(async () => (await hub1.state()).agent.tasks.find((task) => task.parentTaskId === a.id)?.id, { timeoutMs: 30_000, label: 'the agent [A] started' });
  await eventually(() => requestsOf('C').length >= 2, { timeoutMs: 90_000, intervalMs: 100, label: '[C]: its second model request (it waits for the model)' });
  const cFolder = await eventually(() => taskFolder(stateDir, childId), { label: 'the folder of [C]' });
  await eventually(() => records(path.join(cFolder, 'transcript.jsonl')).some((record) => record.type === 'history' && record.item?.type === 'function_call_output'), { timeoutMs: 20_000, label: '[C]: the output of its read in its journal on disk' });

  const before = await hub1.task(a.id);
  // A command counts as a check, so the task is "verifying" while it runs.
  t.check(['running', 'verifying'].includes(before.state) && before.pendingCall?.phase === 'executing' && before.pendingCall?.toolName === 'local.run_command', 'before the kill: [A] is running and its command is executing', JSON.stringify({ s: before.state, p: before.pendingCall }));
  const runOne = requestsOf('A').map((entry) => wire(entry.body));
  t.equal(runOne.length, 5, '[A] made five requests before the kill (one per call, one for the answer the hook sent back)');
  const issued = runOne.at(-1).calls;
  t.equal(issued.map((entry) => entry.name), ['spawn_agent', 'mcp_call', 'read_file'], 'its last request holds the three calls that completed');
  t.check(runOne.every((request, index) => JSON.stringify(request.outputs.map((entry) => entry.id)) === JSON.stringify(issued.slice(0, Math.min(index, issued.length)).map((entry) => entry.id))), 'request N of run 1 carries the outputs of the calls before it, under the ids the model gave them', JSON.stringify(runOne.map((request) => request.outputs.map((entry) => entry.id))));
  const feedbackOne = runOne.at(-1).users.at(-1) ?? '';
  t.check(feedbackOne.startsWith(`${HOOK_FEEDBACK} · block 1 of ${HOOK_LIMIT}]`) && feedbackOne.includes('Run slow.js before you finish.'), 'the last request of run 1 ends with the Stop hook\'s objection, block 1 of the run\'s budget', feedbackOne.slice(0, 300));
  const hookOne = hookCalls();
  t.equal(hookOne.map((payload) => [payload.hook_event_name, payload.stop_hook_active, payload.chatmcp_run]), [['Stop', false, 1]], 'the Stop hook ran once in run 1, on the first answer');
  // The count the objection raised is journaled on the same line as its feedback (docs/SESSION-RESUME.md, "counters").
  const stopRecord = records(path.join(aFolder, 'transcript.jsonl')).find((record) => record.type === 'history' && record.run === 1 && record.kind === 'stop_hook');
  t.equal(stopRecord?.counters?.hookBlocks, { limit: HOOK_LIMIT, used: 1, byEvent: { Stop: 1, SubagentStop: 0, TaskCompleted: 0 } }, 'the journal holds the hook budget of run 1 on the line of the feedback', JSON.stringify(stopRecord?.counters));
  const bigBefore = runOne.at(-1).outputs[1];
  t.check(bigBefore.text.length >= BIG_BYTES && bigBefore.text.includes('big report line 000001') && bigBefore.text.includes(`big report line ${String(BIG_LINES).padStart(6, '0')}`), `the model got the whole 5 MiB answer of the server (${bigBefore.text.length} characters)`);
  const childOne = requestsOf('C').map((entry) => wire(entry.body));
  const childCall = childOne[1].calls[0];
  t.check(childCall?.name === 'read_file' && childOne[1].outputs[0]?.id === childCall.id && /bravo first line/.test(childOne[1].outputs[0].text), '[C] read b.txt and its second request carries the output under the call id', JSON.stringify(childOne[1].outputs.map((entry) => entry.id)));

  // ---- the kill
  const deadPid = hub1.pid;
  const attempts = await killHard(hub1, t);
  t.must(!hub1.running, `the Hub is gone (${attempts} kill attempt(s) of ${KILL_ATTEMPTS})`, JSON.stringify(hub1.exitInfo));
  t.check(WIN ? hub1.exitInfo?.code !== 0 : hub1.exitInfo?.signal === 'SIGKILL', 'it was killed, not stopped', JSON.stringify(hub1.exitInfo));
  const left = { instance: readJson(path.join(stateDir, 'hub-instance.lock')), runMarker: fs.existsSync(path.join(aFolder, 'running.json')) };
  t.check(left.instance?.pid === deadPid && left.runMarker, 'no cleanup ran: the dead Hub\'s instance lock (its pid) and the run marker of [A] are still on disk', JSON.stringify(left));
  t.equal(lines(runsFile).length, 1, 'slow.js was started once');
  const requestsAtKill = mock.state.requests.length;

  // ---- the second Hub, same state folder
  const hub2 = await t.hub({ project, stateDir, env });
  live.hub = hub2;
  t.equal(readJson(path.join(stateDir, 'hub-instance.lock'))?.pid, hub2.pid, 'the new Hub took over the instance lock of the dead one');
  t.check(!fs.existsSync(path.join(aFolder, 'running.json')), 'and cleaned up the run marker of [A]');
  t.equal((await hub2.get('/api/workspace/lock')).json?.locked, false, 'the workspace is not locked');
  const paused = await hub2.task(a.id);
  t.equal([paused.status, paused.errorCode, paused.state], ['paused', 'process_interrupted', 'uncertain'], '[A] after the restart: paused, interrupted, uncertain (a command was running)');
  t.check(paused.pendingCall?.toolName === 'local.run_command' && paused.pendingCall?.phase === 'executing', 'and the command that was running is recorded', JSON.stringify(paused.pendingCall));
  const pausedChild = await hub2.task(childId);
  t.equal([pausedChild.status, pausedChild.errorCode, pausedChild.state], ['paused', 'process_interrupted', 'paused'], '[C] after the restart: paused, interrupted (it was waiting for the model, nothing is uncertain)');
  t.equal(mock.state.requests.length, requestsAtKill, 'loading the tasks made no model request');

  // ---- [A] continues
  await setMode(hub2, 'autonomous');
  const continued = await continueTask(hub2, a.id, `[A] ${RESUME_WORDS}`);
  t.equal(continued.id, a.id, 'the conversation continues under the same id after the clean-up');
  const doneA = await waitForState(hub2, a.id, ['completed', 'failed', 'paused', 'uncertain'], { timeoutMs: 90_000 });
  t.equal(doneA.state, 'completed', '[A] completes');
  const runTwo = requestsOf('A').slice(runOne.length).map((entry) => wire(entry.body));
  t.equal(runTwo.length, 2, '[A] resumed with two requests (a read, then the answer)');
  const first = runTwo[0];
  t.equal(first.outputs.map((entry) => entry.id), issued.map((entry) => entry.id), 'the first resumed request carries the three earlier outputs under the call ids the model gave them');
  t.equal(first.calls.map((entry) => entry.id), issued.map((entry) => entry.id), 'and their calls; the command that was running is not in the history');
  t.check(first.outputs.every((entry, index) => entry.text === runOne.at(-1).outputs[index].text), 'each output is byte for byte what the model got before the kill');
  t.check(first.outputs[1].text === bigBefore.text && first.outputs[1].text.length >= BIG_BYTES, `the 5 MiB output survived the kill whole (${first.outputs[1].text.length} characters)`);
  // Seen when the model was first asked in run 2, before any tool of run 2 ran (a call of run 2 would replace the pending call and hide this).
  t.check(probe.a?.pendingCall === null && probe.a?.unverified === 1 && probe.a?.unverifiedTool === 'local.run_command', 'when run 2 starts, the killed command is no longer the task\'s pending call: it is the one unverified operation', JSON.stringify({ pendingCall: probe.a?.pendingCall, unverified: probe.a?.unverified, tool: probe.a?.unverifiedTool }));
  const commandId = (await hub2.task(a.id)).unverifiedOperations?.[0]?.callId ?? null;
  t.check(typeof commandId === 'string' && !issued.some((entry) => entry.id === commandId) && !JSON.stringify(first.calls).includes(commandId), 'the command\'s call id is none of the replayed calls', commandId);
  const note = first.users.findLast((text) => text.startsWith(RESUME_NOTE_HEADER)) ?? '';
  t.check(new RegExp(`UNVERIFIED OPERATIONS[^\\n]*\\n- local\\.run_command \\(call ${commandId}, started [^,]+, executing\\): \\{"command":"node slow\\.js"`).test(note), 'the note lists the command as an unverified operation, with its arguments', note.slice(0, 600));
  t.check(new RegExp(`${NO_RESULT_HEADER}[^\\n]*\\n- (?:local\\.)?run_command \\(call ${commandId}, run 1\\)`).test(note), 'and as a prior call with no recorded result', note.slice(0, 900));
  // The person's message is the last user message (the bounded repository map rides in it as a second part).
  t.check(/Do NOT replay/.test(note) && first.users.indexOf(note) === first.users.length - 2 && first.users.at(-1).startsWith(`[A] ${RESUME_WORDS}`), 'it tells the model not to replay it, right before the person\'s words', JSON.stringify(first.users.map((text) => text.slice(0, 40))));
  // The replayed history, then the run's own skill index, then the note, then the person (docs/SESSION-RESUME.md, "What the resumed run sends").
  const feedbackAt = first.users.indexOf(feedbackOne);
  t.check(feedbackAt > 0 && feedbackAt < first.users.indexOf(note) - 1, 'the Stop hook\'s objection of run 1 is replayed as it was sent, in the history before the note', JSON.stringify({ feedbackAt, users: first.users.map((text) => text.slice(0, 40)) }));
  const resumedA = await hub2.task(a.id);
  t.equal([resumedA.resumeMode, resumedA.resume?.interruptedCalls, resumedA.resume?.noResultCalls, resumedA.resume?.unverified], ['transcript', 1, 1, 1], 'the run says it resumed from the transcript: one cut call, one call with no result, one unverified operation');
  const runOneIds = new Set([...issued.map((entry) => entry.id), commandId]);
  const since = resumedA.events.findLastIndex((event) => event.type === 'continuation');
  const replayedEvents = resumedA.events.slice(since + 1).filter((event) => /^tool_/.test(event.type) && runOneIds.has(event.callId));
  const replayed = replayedEvents.length + (lines(runsFile).length - 1) + (lines(serverCalls).length - 1) + (probe.a?.toolEvents ?? 1);
  t.note(`replayed tool calls after the restart: ${replayed} (tool events of run 2 under run-1 ids ${replayedEvents.length}, extra starts of slow.js ${lines(runsFile).length - 1}, extra calls of the MCP server ${lines(serverCalls).length - 1}, tools run before the first resumed request ${probe.a?.toolEvents ?? 'unknown'})`);
  t.equal(replayed, 0, 'no tool call was replayed');
  t.check(/runs\.txt has 1 start line/.test(resumedA.finalText ?? ''), 'the model read runs.txt and found the one start', resumedA.finalText);
  // The hook budget after the kill. A continued run has a budget of its own (docs/HOOKS.md), so the block that run 1 used is not carried over: the Stop
  // hook sees the first answer of run 2 as a first answer, and the run that ends records a budget with nothing used.
  const hookTwo = hookCalls().slice(hookOne.length);
  t.equal(hookTwo.map((payload) => [payload.hook_event_name, payload.stop_hook_active, payload.chatmcp_run, payload.chatmcp_blocks?.used]), [['Stop', false, 2, 0]], 'run 2: the Stop hook ran once, on a budget of its own (nothing used, not "already active")');
  t.check(!resumedA.events.slice(since + 1).some((event) => /^hook_(blocked|limit)$/.test(event.type)), 'and nothing in run 2 was blocked or hit the limit');
  const journalA = records(path.join(aFolder, 'transcript.jsonl'));
  const runTwoStart = journalA.find((record) => record.type === 'history_run' && record.run === 2);
  const runTwoEnd = journalA.find((record) => record.type === 'history_end' && record.run === 2);
  t.check(runTwoStart?.seed?.source === 'journal' && runTwoStart?.counters?.hookBlocks === null && runTwoEnd?.counters?.hookBlocks?.used === 0 && runTwoEnd?.counters?.hookBlocks?.limit === HOOK_LIMIT, 'the journal of run 2: it starts from the journal with no hook budget yet, and ends with its own budget, nothing used', JSON.stringify({ start: runTwoStart?.counters, end: runTwoEnd?.counters, seed: runTwoStart?.seed?.source }));
  t.check(!journalA.some((record) => record.type === 'history_end' && record.run === 1), 'run 1 has no end record: it was killed');

  // ---- [C] continues
  const doneBefore = requestsOf('C').length;
  await continueTask(hub2, childId, `[C] ${RESUME_WORDS}`);
  const doneC = await waitForState(hub2, childId, ['completed', 'failed', 'paused', 'uncertain'], { timeoutMs: 90_000 });
  t.equal(doneC.state, 'completed', '[C] the agent completes after the restart');
  const childTwo = requestsOf('C').slice(doneBefore).map((entry) => wire(entry.body));
  t.equal(childTwo.length, 1, '[C] resumed with one request');
  t.equal(childTwo[0]?.outputs.map((entry) => entry.id), [childCall.id], '[C] its first resumed request carries its read under the call id the model gave it');
  t.equal(childTwo[0]?.outputs[0]?.text, childOne[1].outputs[0].text, 'with the same output');
  const resumedC = await hub2.task(childId);
  t.equal([resumedC.resumeMode, resumedC.resume?.interruptedCalls, resumedC.resume?.noResultCalls], ['transcript', 0, 0], '[C] resumed from its own transcript: nothing cut, nothing without a result');
  t.check(/bravo first line/.test(resumedC.finalText ?? ''), '[C] answered from the replayed output', resumedC.finalText);

  t.equal(lines(runsFile).length, 1, 'slow.js ran exactly once in the whole test');
  t.equal(mock.state.rejections.length, 0, 'the strict mock refused no request', JSON.stringify(mock.state.rejections).slice(0, 300));
});
