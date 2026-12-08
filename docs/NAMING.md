# Naming: DatGold, formerly ChatMCP

The product is called **DatGold**. It was called ChatMCP until 2026-10-24. Releases up to 3.9.0 were published under the old name and stay available under it.

The change was made in two steps so that nothing a person already has stops working:

1. **The name people read** (done). Every screen, message, window title, document and the Browser Companion say DatGold, and so do the setup and uninstall wizard and the shortcuts and the Apps & features entry they make (2026-10-25).
2. **The identifiers** (not done). Names that other programs, scripts, stored data or an upgrade depend on keep the old spelling until each can change with an alias or a migration. The table below lists them; nothing in it is an oversight.

The legal name of the copyright holder did not change: **Phan Danh Dat** (see [NOTICE](../NOTICE)).

## What says DatGold

- The React UI, in Vietnamese and in English (screens, dialogs, toasts, confirmations), and the title of the page.
- The title and status texts of the desktop window, and the product, company and description fields of the application file.
- The setup wizard and the uninstaller (title, header, every text, the file properties of the setup file), the shortcuts they make (Desktop `DatGold Studio`, Start menu folder `DatGold`) and the entry in Apps & features (`DatGold Studio`). Setup also removes the shortcuts that versions up to 3.10.1 made under the old name, and the uninstaller removes both sets (see below).
- The files you download from a release: `DatGoldSetup.exe` with its `.sha256`, and `DatGold-Browser-Companion.zip` (from the first release after 3.10.2). Releases up to 3.10.2 published `ChatMCPSetup.exe` and `ChatMCP-Browser-Companion.zip` and keep those file names; 3.11.0 published the Companion under both names, and from 3.11.1 a release carries `DatGold-Browser-Companion.zip` alone (see the table). The setup file inside is built as `DatGoldSetup.exe`, so its properties, and those of the `Uninstall.exe` that it copies, name DatGold; setup still recognises an `Uninstall.exe` of an earlier version by its old names (`IsOwnVersionInfo` in `installer/InstallerEngine.cs`).
- The icon: a gold D on a dark rounded square, drawn by `scripts/generate-brand-icon.py` without a font. It is the icon of the application, the setup file, the shortcuts, the Apps & features entry and the browser tab (the files keep their old names: `assets/icons/chatmcp.ico`, `DATGOLD-HUB/web/favicon.ico`).
- The Browser Companion: the name Chrome and Edge show (`DatGold Hub Companion`), its button, popup and instructions.
- The messages and sentences the Hub writes for a person: the sign-in and pairing errors, the Windows Sandbox probe, the verification and hook notes at the end of an answer, the "withheld" notice for a protected file, the header of the exported ChatGPT-web transcript, the names of the files it offers to save, the authors of the built-in skills, the hooks schema.
- The README, NOTICE, SECURITY, CONTRIBUTING, the third-party notices and the living documents in `docs/` and `design/`.

`DATGOLD-HUB/tests/verify-display-name.mjs` reads those places and fails for any ChatMCP that is not one of the exceptions below, so the old name cannot come back unnoticed.

## The repository: pddczpl/DatGold-CodingAgent

On 2026-12-09 the repository on GitHub was renamed from `pddczpl/ChatMCP` to **`pddczpl/DatGold-CodingAgent`**: https://github.com/pddczpl/DatGold-CodingAgent. Everything the project makes from the next version on names the new address: the update feed and the release-notes link of the Hub (`DATGOLD-HUB/lib/update-check.mjs`, `DATGOLD-HUB/ui/src/lib/updates.ts`), the Browser Companion links of the UI, the entry of the installer in Apps & features, the scripts, the tests and the documents. A clone of it makes the folder `DatGold-CodingAgent`.

- **GitHub redirects the former address**, for the pages, `git clone`/`fetch`/`push` and the release downloads. The installed copies of 3.11.0 to 3.12.0 have the former feed address built in and follow that redirect to find their updates; this was measured with their own code on 2026-12-09 (three redirects, exactly their limit of three, and a valid signature). With the new address the feed is back to two redirects.
- **The name `pddczpl/ChatMCP` must never be given to another repository** (a new one, a fork, or this one renamed back). GitHub drops the redirect the moment a repository of that name exists again, and every installed copy up to 3.12.0 would then ask that repository for its updates. The signature on the manifest still has to verify, but the copies would stop finding the real releases.
- **The desktop shell still opens release pages under the former address** for a while (`FormerPathPrefix` in `native-shared/OpenLink.cs`, by the same rules as the new folder: https, exactly github.com, no port, no login, the owner and the name in their exact letter case, no download), because a page or a saved notice of an earlier version may still carry such a link.
- **Identifiers keep the old spelling.** The rename of the repository changes no identifier: the command line `chatmcp`, the project folder `.chatmcp/`, the environment variables `CHATMCP_*`, the package names (`chatmcp-studio-local`, `chatmcp-studio-frontend`, `chatmcp-bundled-intelligence`) and the rest of the table below stay as they are.
- **The identifiers of agent-change v0.1 keep the address they were published with**: the `predicateType` `https://github.com/pddczpl/ChatMCP/blob/main/docs/spec/agent-change-v0.1.md` and the schema `$id` `https://github.com/pddczpl/ChatMCP/blob/main/docs/spec/agent-change-v0.1.schema.json` (built in `DATGOLD-HUB/lib/proof/pack.mjs`). A version of a predicate is named by its identifier, and packs already made carry it; the address redirects to the same files. A next version of the predicate takes an identifier under the new address.
- **History is not rewritten**: the notes of published releases (`docs/releases/`), the dated reports and hand-offs (`docs/PHASE*`, `docs/agent-handoffs/`) and the real patches in `DATGOLD-HUB/tests/fixtures/patches/git-corpus.json` keep the address they were written with.

`DATGOLD-HUB/tests/verify-repository-address.mjs` reads every file of the repository and fails for the former address anywhere but in the files and identifiers it lists, each with its reason.

## What still says ChatMCP, and why

| Where | What | Why it stays | Changes with |
| --- | --- | --- | --- |
| Releases | the release workflows, the file names of releases up to 3.10.2 (`ChatMCPSetup.exe`, `ChatMCP-Browser-Companion.zip`), and the copy of the Companion that 3.11.0 published as `ChatMCP-Browser-Companion.zip` | A published file cannot be renamed; the upgrade test downloads the published 3.9.0 as `ChatMCPSetup.exe`. From 3.11.1 no release publishes the Companion under the old name (decided on 2026-10-28) and `scripts/Build-BrowserCompanion.ps1` no longer makes that copy: an app of 3.10.x or older links to `releases/latest/download/ChatMCP-Browser-Companion.zip`, which answers 404 until that app is updated (CHANGELOG, 3.11.1) | The release pipeline step (P5) |
| Installer and installed program | `ChatMCP.exe`, `%LOCALAPPDATA%\Programs\ChatMCP`, the registry key `...\Uninstall\ChatMCP`, and the update folder `.ChatMCP-update-*`. (The Hub folder inside the installation is `DATGOLD-HUB\`, as in the repository. Installations made up to 3.11.0 called it `CHATMCP-HUB\`: the setup of a newer version still recognises the Hub that such an installation started, and renames the folder in one step after it stopped the Hub (`InstallerEngine.RenameLegacyHubFolder`; the update then replaces in it what changed, as in any other update). When Windows refuses the rename it goes file by file: it removes the files that the old setup put there and the folders that are left empty, and keeps any file that somebody changed.) | The installer finds, replaces and removes what an earlier version made by these names, and CI installs the published 3.9.0 first and upgrades it | The identifier step, with the same upgrade test |
| User data | `%LOCALAPPDATA%\ChatMCP` (Hub state, logs, WebView2 data) | The history, key store and settings of every existing install are there | The identifier step, with a migration |
| Source tree | file names `chatmcp-*`, namespaces `ChatMCP.*`, environment variables `CHATMCP_*`, request headers `X-ChatMCP-*`, browser storage keys `chatmcp:*`, project files `.chatmcp/`, the health id `chatmcp-local-hub` | They are interfaces: scripts, stored data, the extension and other programs use them | The identifier step, one family at a time, each with an alias for the old name |
| What models are told | The system prompts and the text of the gateway and Gemini contracts ("You are the task agent in ChatMCP Hub") | They are instructions, not a display name; changing a word changes what a model is told and needs its own test | The next revision of the prompts |
| Tasks saved by an older Hub | A final text that ends `[Verification notice] ChatMCP has NOT independently verified ...` | It is stored data. The Hub reads both wordings and writes the new one | Stays |
| Developer tools | Git identities used by the coding agent (`ChatMCP Coding Agent`), the console banners of the test and smoke scripts, comments in the code | Not shown to a person using the product | With the identifier step |
| Older things | The helper extension `ChatMCP Button Fix` (a different, older helper; its files left the repository root in November 2026, the name stays where the Companion's install notes tell a user to turn the old helper off), the removed legacy pages `/classic` and `/legacy`, and the historical documents (`docs/releases/`, `CHANGELOG.md`, `docs/PHASE*`, `docs/agent-handoffs/`, `docs/archive/`) | They describe or belong to the past; history is not rewritten | The legacy pages were deleted in P8 (M1); the rest stays |

**Shortcuts of versions up to 3.10.1.** Those versions made the Desktop shortcut `ChatMCP Studio` and the Start menu folder `ChatMCP` with `ChatMCP Studio` and `Uninstall ChatMCP Studio`. Setup now makes `DatGold Studio` and the folder `DatGold`. When it installs over an earlier version it removes the old shortcuts that point into that installation, whichever shortcut choices the wizard shows (the machine then shows one name), and removes the folder `ChatMCP` only if nothing else is in it. The uninstaller removes both sets. A tile that a person pinned to the taskbar or to Start from an old shortcut keeps its old name until it is pinned again. The names setup looks for are `LegacyAppName` and `LegacyStartMenuFolder` in `installer/InstallerEngine.cs`; `scripts/tests/Test-NativeLifecycle.ps1` installs the published 3.9.0 and upgrades it to check the whole sequence.

One phrase keeps the old name on purpose because it describes a real folder: "the folder where ChatMCP is installed" (the Browser Companion instructions). It changes with the folders. (`cd ChatMCP`, the folder a clone made, went with the rename of the repository: a clone now makes `DatGold-CodingAgent`.)

## Checking

```
node DATGOLD-HUB/tests/verify-display-name.mjs
node DATGOLD-HUB/tests/verify-repository-address.mjs
```

A new string, screen or document must say DatGold. If something truly has to keep the old spelling, add it to this table and to the `TECHNICAL` list in that test, with the reason. A new link to the repository names `pddczpl/DatGold-CodingAgent`; a file that must keep the former address goes on the lists of `verify-repository-address.mjs`, with the reason.
