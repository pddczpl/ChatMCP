// The address of the repository. On 2026-12-09 the repository was renamed to pddczpl/DatGold-CodingAgent (docs/NAMING.md). GitHub redirects its former address, and the installed copies
// of 3.11.0 to 3.12.0 follow that redirect to find their updates (their feed is built into them), so the former name must never be given to another repository, and everything the project
// makes from now on names the new address: the update feed and the release links of the Hub, the release pages the desktop shell opens, the entry of the installer in Apps & features,
// the links of the UI, the scripts, the tests and the documents a person reads now.
//
// This suite reads EVERY file of the repository (the files Git tracks; in a copy without Git, the files of the folders that were copied) and fails for the former address anywhere but in
// the places listed below, each with the reason it may stay there:
//   * history: the notes of published releases, dated reports and hand-offs, and real patches recorded as they were. Each is named; a new release note or hand-off is not on the list;
//   * the places that keep it on purpose: docs/NAMING.md, which says what the repository was called; the tests and mutations of the desktop shell, which still opens the release pages
//     under the former address for a while; this suite's own mutation list, which puts the address back to be reported;
//   * identifiers of a published version, wherever they stand: the predicate type of agent-change v0.1 and the $id of its schema (a version keeps the identifier it was published with,
//     and the address redirects to the same file), and two exact lines of code that make or name them.
// An entry of these lists that names nothing any more is stale and fails too, so the lists say what is true.
//
// Negative controls: the scan runs on made-up files with the former address in the spellings a source can hold (plain, in capitals, escaped for a regular expression or for JSON, encoded
// for a URL, with .git), and each must be reported; each kind of exception must pass, and only where it is allowed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(HUB, '..');
const HUB_NAME = path.basename(HUB);

if (!existsSync(path.join(REPO, 'native-shared', 'OpenLink.cs'))) {
  console.log('CHATMCP_TEST_SKIP: native-shared/ was not found next to the Hub folder (the address of the repository is checked in a checkout of the whole repository)');
  process.exit(0);
}

let checks = 0;
const ok = (label) => { checks += 1; console.log(`  ok - ${label}`); };

// Written in two parts, so that this file does not hold the address it looks for.
const FORMER = ['pddczpl', 'ChatMCP'].join('/');
const CURRENT = 'pddczpl/DatGold-CodingAgent';
// The former address in every spelling a file can hold: any letter case, the slash escaped for a regular expression or for JSON (one or more backslashes), or encoded for a URL.
const FORMER_ADDRESS = /pddczpl(?:\\*\/|%2f)chatmcp/i;

// ------------------------------------------------------------------------------------------------------------------------------- the lists
/** Files that may name the former address anywhere, with the reason. History first: each file is named, so a new one is not covered. */
const WHOLE_FILES = new Map([
  ...['v2.6.0', 'v3.0.0', 'v3.5.0', 'v3.6.0', 'v3.7.0', 'v3.8.0', 'v3.8.1', 'v3.12.0'].map((version) => [`docs/releases/RELEASE-NOTES-${version}.md`, 'the notes of a published release, as they were published']),
  ...['PHASE0-EXECUTION-REPORT', 'PHASE1-G4-PUBLISHER-TRANSPORT-ADR', 'PHASE1-IMPLEMENTATION-PLAN', 'PHASE1-REPORT', 'PHASE1-STAGED-STATUS'].map((name) => [`docs/${name}.md`, 'a dated report of a phase']),
  ...['ANTIGRAVITY_NEXT_TASK.md', 'G4-G6-EXECUTION-2026-10-13.md', 'PHASE2_PHASE3_ACCEPTANCE_REVIEW_2026-10-14.md', 'evidence/g4-g6-ci-2026-10-13/pr-ci.json',
    'evidence/g4-g6-ci-2026-10-13/push-ci-first-attempt.json', 'evidence/g4-g6-ci-2026-10-13/push-ci-rerun.json'].map((name) => [`docs/agent-handoffs/${name}`, 'a dated hand-off, or the evidence it carries']),
  [`${HUB_NAME}/tests/fixtures/patches/git-corpus.json`, 'real patches of this repository, recorded as they were'],
  ['docs/NAMING.md', 'says what the repository was called, that GitHub redirects that address, and that the name is never to be given to another repository'],
  ['scripts/tests/native-lifecycle/LinkTests.cs', 'proves that the release pages under the former address still open, by the same rules as the new ones, and that its look-alikes do not'],
  ['scripts/tests/native-lifecycle/mutations.json', 'breaks the former prefix of native-shared/OpenLink.cs on purpose'],
  [`${HUB_NAME}/tests/verify-native-hardening.mjs`, 'pins the former prefix of native-shared/OpenLink.cs'],
  [`${HUB_NAME}/tests/mutation/repository-address.json`, 'puts the former address back on purpose, for this suite to report'],
]);
/**
 * Text that may stand in a line of any other file, removed from the line before it is looked at: identifiers of a published version, two exact lines of code and one string of a test.
 * `file` limits it to one file, `folder` to the files of one folder.
 */
const IDENTIFIERS = [
  { text: `https://github.com/${FORMER}/blob/main/docs/spec/agent-change-v0.1.md`, why: 'the predicate type of agent-change v0.1, an identifier of a published version (docs/NAMING.md)' },
  { text: `https://github.com/${FORMER}/blob/main/docs/spec/agent-change-v0.1.schema.json`, why: 'the $id of the schema of agent-change v0.1' },
  { file: `${HUB_NAME}/lib/proof/pack.mjs`, text: `const SPEC_BASE = 'https://github.com/${FORMER}/blob/main/docs/spec/';`, why: 'the folder lib/proof/pack.mjs makes those two identifiers from' },
  { file: 'native-shared/OpenLink.cs', text: `internal const string FormerPathPrefix = "/${FORMER}/releases/";`, why: 'the release folder under the former address, which the desktop shell still opens for a while' },
  { folder: `${HUB_NAME}/tests/fixtures/proof-render/`, text: `@octocat @org/team #1 GH-1 ${FORMER}#1`,
    why: 'a hostile string of the report tests: mentions and an issue reference in the form owner/name#1 that the report must print as plain text; it is no link, and the golden reports hold it byte for byte' },
];
const appliesTo = (entry, file) => (entry.file === undefined || entry.file === file) && (entry.folder === undefined || file.startsWith(entry.folder));

// ------------------------------------------------------------------------------------------------------------------------------- the scan
/** `files` is {path: text}. Returns "path:line: text" for every line that names the former address outside the lists above, and the entries of the lists that were used. */
function scan(files) {
  const found = [];
  const used = new Set();
  for (const [file, text] of Object.entries(files)) {
    if (WHOLE_FILES.has(file)) { if (FORMER_ADDRESS.test(text)) used.add(file); continue; }
    if (!FORMER_ADDRESS.test(text)) continue;
    text.split(/\r?\n/).forEach((line, index) => {
      if (!FORMER_ADDRESS.test(line)) return;
      let rest = line;
      for (const entry of IDENTIFIERS) {
        if (appliesTo(entry, file) && rest.includes(entry.text)) { rest = rest.split(entry.text).join(''); used.add(entry.text); }
      }
      if (FORMER_ADDRESS.test(rest)) found.push(`${file}:${index + 1}: ${line.trim().slice(0, 160)}`);
    });
  }
  return { found, used };
}

/** The files of the repository: those Git tracks, or, where there is no Git (a copy made by the mutation runner), every file of the folders that were copied. */
function repositoryFiles() {
  if (existsSync(path.join(REPO, '.git'))) {
    const listed = spawnSync('git', ['-C', REPO, '-c', 'core.quotepath=off', 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    assert.equal(listed.status, 0, `git ls-files failed: ${listed.stderr}`);
    return { how: 'git ls-files', files: listed.stdout.split('\0').filter(Boolean) };
  }
  const skipped = /^(?:node_modules|test-results|\.git|\.claude|__pycache__|\.generated)$/;
  const files = [];
  const walk = (relative) => {
    for (const entry of readdirSync(path.join(REPO, relative), { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!skipped.test(entry.name)) walk(name); } else if (entry.isFile()) files.push(name);
    }
  };
  walk('');
  return { how: 'a walk of the copy', files };
}

/** The text of a file, or null for a file that is not text (a NUL byte in its first 8 KiB) or not a file (a submodule, a link that leads nowhere). */
function textOf(file) {
  const full = path.join(REPO, file);
  try { if (!statSync(full).isFile()) return null; } catch { return null; }
  const bytes = readFileSync(full);
  if (bytes.subarray(0, 8192).includes(0)) return null;
  return bytes.toString('utf8');
}

// ------------------------------------------------------------------------------------------------------------------------------- 1. the repository
{
  const { how, files } = repositoryFiles();
  const texts = {};
  let binary = 0;
  for (const file of files) {
    const text = textOf(file);
    if (text === null) binary += 1; else texts[file] = text;
  }
  // (premise) the scan reads the places the product names the address in, and each of them names the new one.
  const mustName = [`${HUB_NAME}/lib/update-check.mjs`, `${HUB_NAME}/ui/src/lib/updates.ts`, `${HUB_NAME}/ui/src/components/settings/AgentChannelSection.tsx`, 'native-shared/OpenLink.cs'];
  if (existsSync(path.join(REPO, 'installer'))) mustName.push('installer/InstallerEngine.cs');
  if (how === 'git ls-files') mustName.push('README.md', 'NOTICE', 'SECURITY.md', `${HUB_NAME}/web/dist/index.html`);
  for (const file of mustName) assert.ok(file in texts, `(premise) ${file} is one of the files read (${how})`);
  for (const file of mustName.filter((name) => !name.endsWith('index.html'))) assert.ok(texts[file].includes(CURRENT), `${file} names the repository at its address, ${CURRENT}`);
  // The committed build of the UI is the one the Hub serves: its bundle names the new address too (the release notes link of the update notice).
  const bundles = Object.keys(texts).filter((file) => file.startsWith(`${HUB_NAME}/web/dist/assets/`) && file.endsWith('.js'));
  if (how === 'git ls-files' || bundles.length > 0) assert.ok(bundles.some((file) => texts[file].includes(`https://github.com/${CURRENT}/releases/tag/v`)), 'the committed build of the UI (web/dist) links the release notes at the new address: it was built from the sources');

  const { found, used } = scan(texts);
  assert.deepEqual(found, [], `the former address of the repository (${FORMER}) is named again; name ${CURRENT}, or, if the file is history or must keep it, add it to the lists of this suite with the reason (docs/NAMING.md):\n${found.join('\n')}`);
  ok(`${Object.keys(texts).length} text files (${binary} other files skipped, found by ${how}) name the repository at ${CURRENT}; the former address stands only in the ${WHOLE_FILES.size} files and ${IDENTIFIERS.length} identifiers listed`);

  const stale = staleEntries(texts, used, { complete: how === 'git ls-files' });
  assert.deepEqual(stale, [], `these entries of the lists are stale (the file no longer names the former address, is not in the repository, or the text stands nowhere); take them off:\n${stale.join('\n')}`);
  ok('every entry of the lists is still needed (no stale entry)');
}

/**
 * Every entry of the lists is still needed: a file on the list that is in the repository names the address, every file on it is in the repository (`complete`: the files are all of the
 * repository, not a copy of some folders), and every text stands somewhere it may. Returns the stale entries, one line each.
 */
function staleEntries(texts, used, { complete }) {
  const stale = [];
  for (const file of WHOLE_FILES.keys()) {
    if (file in texts) { if (!used.has(file)) stale.push(`${file}: no longer names the former address`); } else if (complete) stale.push(`${file}: is not in the repository`);
  }
  for (const entry of IDENTIFIERS) {
    if (Object.keys(texts).some((file) => appliesTo(entry, file)) && !used.has(entry.text)) stale.push(`${entry.text}: stands nowhere it may`);
  }
  return stale;
}

// ------------------------------------------------------------------------------------------------------------------------------- 2. the check can fail, and the exceptions pass only where they may
{
  const lib = `${HUB_NAME}/lib/update-check.mjs`;
  const defects = [
    ['the former address in a constant of the Hub', { [lib]: `export const FEED_URL = 'https://github.com/${FORMER}/releases/latest/download/RELEASE-MANIFEST.json';` }],
    ['in capitals', { [lib]: `const x = 'https://github.com/${FORMER.toUpperCase()}/releases';` }],
    ['in small letters', { [`${HUB_NAME}/ui/src/x.tsx`]: `<a href="https://github.com/${FORMER.toLowerCase()}/issues">` }],
    // (each spelling in two parts too, so that this file does not hold it)
    ['escaped for a regular expression', { [`${HUB_NAME}/tests/verify-x.mjs`]: String.raw`assert.match(link, /github\.com\/pddczpl\/` + String.raw`ChatMCP\/releases/);` }],
    ['escaped twice', { 'scripts/x.json': String.raw`"old": "pddczpl\\/` + 'ChatMCP"' }],
    ['encoded for a URL', { 'docs/x.md': 'https://example.test/?repo=pddczpl%2F' + 'ChatMCP' }],
    ['as the address of a clone', { 'docs/WINDOWS-SETUP.md': `git clone https://github.com/${FORMER}.git` }],
    ['in the entry of the installer', { 'installer/InstallerEngine.cs': `key.SetValue("URLInfoAbout", "https://github.com/${FORMER}");` }],
    ['in a release note written after the rename', { 'docs/releases/RELEASE-NOTES-v3.12.1.md': `[Download](https://github.com/${FORMER}/releases/tag/v3.12.1)` }],
    ['in a new hand-off', { 'docs/agent-handoffs/NEXT.md': `see https://github.com/${FORMER}/pull/1` }],
    ['an identifier with the address again beside it', { 'docs/x.md': `https://github.com/${FORMER}/blob/main/docs/spec/agent-change-v0.1.md and https://github.com/${FORMER}/issues` }],
    ['the line of the former prefix in another file', { [`${HUB_NAME}/lib/x.mjs`]: `internal const string FormerPathPrefix = "/${FORMER}/releases/";` }],
    ['the line of the spec folder in another file', { [`${HUB_NAME}/lib/proof/other.mjs`]: `const SPEC_BASE = 'https://github.com/${FORMER}/blob/main/docs/spec/';` }],
    ['the start of an identifier that is not one', { [lib]: `const u = 'https://github.com/${FORMER}/blob/main/docs/spec/agent-change-v0.2.md';` }],
    ['the line of the former prefix with another prefix in its place', { 'native-shared/OpenLink.cs': `internal const string FormerPathPrefix = "/${FORMER}/";` }],
    ['the hostile string of the report tests in another folder', { [`${HUB_NAME}/tests/fixtures/other/x.mjs`]: `mention: '@octocat @org/team #1 GH-1 ${FORMER}#1',` }],
    ['the issue reference alone in the folder of the report tests', { [`${HUB_NAME}/tests/fixtures/proof-render/x.md`]: `see ${FORMER}#1` }],
  ];
  for (const [label, files] of defects) assert.equal(scan(files).found.length, 1, `reported: ${label}`);
  const allowed = [
    ['the predicate type of agent-change v0.1', { [`${HUB_NAME}/tests/fixtures/x.json`]: `{"predicateType":"https://github.com/${FORMER}/blob/main/docs/spec/agent-change-v0.1.md"}` }],
    ['the $id of its schema', { 'docs/spec/agent-change-v0.1.schema.json': `  "$id": "https://github.com/${FORMER}/blob/main/docs/spec/agent-change-v0.1.schema.json",` }],
    ['the spec folder in lib/proof/pack.mjs', { [`${HUB_NAME}/lib/proof/pack.mjs`]: `const SPEC_BASE = 'https://github.com/${FORMER}/blob/main/docs/spec/';` }],
    ['the former prefix in native-shared/OpenLink.cs', { 'native-shared/OpenLink.cs': `    internal const string FormerPathPrefix = "/${FORMER}/releases/";` }],
    ['a published release note', { 'docs/releases/RELEASE-NOTES-v3.12.0.md': `https://github.com/${FORMER}/releases/tag/v3.12.0` }],
    ['the naming note', { 'docs/NAMING.md': `The repository was ${FORMER} until 2026-12-09.` }],
    ['the hostile string of the report tests, in a golden report', { [`${HUB_NAME}/tests/fixtures/proof-render/golden/hostile.en.md`]: `| \`short\` | x | \`@octocat @org/team #1 GH-1 ${FORMER}#1\` | 0/1 |` }],
    ['the new address', { [lib]: `export const FEED_URL = 'https://github.com/${CURRENT}/releases/latest/download/RELEASE-MANIFEST.json';` }],
    ['another repository of another owner that is called ChatMCP', { 'docs/x.md': 'https://github.com/someone/ChatMCP' }],
  ];
  for (const [label, files] of allowed) assert.deepEqual(scan(files).found, [], `allowed: ${label}`);
  ok(`${defects.length} defects are reported and ${allowed.length} exceptions pass, each only where it is allowed`);

  // and a stale entry of the lists is reported
  const staleOf = (files, complete = false) => staleEntries(files, scan(files).used, { complete });
  assert.ok(staleOf({ 'docs/NAMING.md': `The repository is ${CURRENT}.` }).includes('docs/NAMING.md: no longer names the former address'), 'a file on the list that no longer names the address');
  assert.deepEqual(staleOf({ 'docs/NAMING.md': `It was ${FORMER}.` }).filter((line) => line.startsWith('docs/')), [], '(the same file while it names it is not stale)');
  assert.ok(staleOf({}, true).includes('docs/NAMING.md: is not in the repository'), 'a file on the list that is not in the repository, when the files are all of it');
  assert.deepEqual(staleOf({}, false), [], '(but not in a copy of some folders, where it may not have been copied)');
  const prefixLine = `internal const string FormerPathPrefix = "/${FORMER}/releases/";`;
  assert.ok(staleOf({ 'native-shared/OpenLink.cs': `internal const string ExternalPathPrefix = "/${CURRENT}/releases/";` }).includes(`${prefixLine}: stands nowhere it may`), 'a text of the list that stands nowhere it may');
  assert.ok(!staleOf({ 'native-shared/OpenLink.cs': prefixLine }).includes(`${prefixLine}: stands nowhere it may`), '(the same text where it stands is not stale)');
  ok('a stale entry of the lists is reported: a file that no longer names the address, a file that is not in the repository, a text that stands nowhere');
}

console.log(`\nPASS: ${checks} repository-address checks`);
