// DATGOLD-HUB/lib/context-compaction.mjs
// Smart Context Compaction & Auto Repo-Map Injection for ChatMCP Studio Local.
// 1. Automatically generates and injects a query-aware Repo Map into agent system instructions.
// 2. Compacts conversation & tool call history in-place without breaking call_id pairing.

import { CodeIntelligenceEngine } from './code-intelligence.mjs';
import { CONTEXT_WINDOW_MIN, usableContextWindow } from './context-window.mjs';
import { plannedOutputFor, safetyMarginFor } from './context-reserve.mjs';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'have', 'will',
  'can', 'are', 'was', 'were', 'has', 'had', 'not', 'but', 'all', 'any', 'use', 'using',
  'add', 'fix', 'update', 'create', 'make', 'file', 'files', 'code', 'project', 'repo',
  'của', 'và', 'các', 'cho', 'trong', 'với', 'được', 'này', 'những', 'một', 'để', 'khi',
  'thì', 'là', 'có', 'không', 'hãy', 'bạn', 'tôi', 'vào', 'ra', 'lên', 'xuống', 'thêm',
  'sửa', 'kiểm', 'tra', 'chạy', 'hàm', 'lỗi', 'phần', 'bản', 'mới',
]);

// A picture is sent as pixels, not as text, and no provider charges more than a few thousand tokens for one: the largest tier of Anthropic is 4,784 visual tokens, those of OpenAI and Gemini
// are lower. Counted as ordinary characters, the base64 of a 600 KB picture "cost" 160,000 tokens, so the budget of a 200,000-token model took the picture out of the request and nothing said
// so. A small picture still costs what its characters say; the cap only stops a picture from costing more than a picture can.
export const PICTURE_TOKEN_CAP = 4800;
const PICTURE_CHAR_CAP = Math.round(PICTURE_TOKEN_CAP * 3.8);
const capPicture = (key, value) => (key === 'image_url' && typeof value === 'string' && value.length > PICTURE_CHAR_CAP ? value.slice(0, PICTURE_CHAR_CAP) : value);

export function estimateTokens(text) {
  if (!text) return 0;
  const str = typeof text === 'string' ? text : JSON.stringify(text, capPicture);
  return Math.ceil(str.length / 3.8);
}

/** How many pictures are in these history items (the user's messages and what the tools returned). */
export function countPictures(items) {
  let count = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const parts = Array.isArray(item?.content) ? item.content : Array.isArray(item?.output) ? item.output : [];
    for (const part of parts) if (part?.type === 'input_image') count += 1;
  }
  return count;
}

// Resolve a per-request context envelope, not a usage quota. Source data is provider-owned configuration or trusted model metadata;
// unknown capacity conservatively uses 32,768 estimated tokens. These are approximate counts, and full evidence stays in the canonical
// transcript.
//
// Two numbers describe the output, and they differ only when the window is unknown:
//   plannedOutputTokens   what the history budget keeps free: min(output limit, capacity / 4), never below 1,024.
//   reservedOutputTokens  what the request is allowed to generate (the agent passes it as maxOutputTokens). With a KNOWN window it equals
//                         the planned number: the window is a fact and the answer must fit in it. With an UNKNOWN window the capacity is
//                         only an estimate, so the cap is not derived from it (v3.9.0 sent 18% of the estimate, 5,898 tokens, which
//                         ends a reasoning answer as "incomplete"): it is the full output limit, and only the history planning is
//                         conservative.
// The window is validated by the same bound as every other place that takes one (context-window.mjs): above the cap it is clamped.
export const FALLBACK_CAPACITY_TOKENS = 32768;
// The most characters of the entry that replaces the old messages (checkpoint of the task + excerpts of the last messages): about 6,300 tokens.
const ENTRY_CHARS = 24000;
export function resolveEffectiveContextBudget({
  contextWindowTokens = null, modelMetadataTokens = null, modelMaxInputTokens = null,
  instructions = '', tools = [], maxOutputTokens = 16384,
} = {}) {
  const validLimit = (value) => (Number.isSafeInteger(value) && value >= CONTEXT_WINDOW_MIN ? value : null);
  const configuredWindow = usableContextWindow(contextWindowTokens);
  const metadataWindow = usableContextWindow(modelMetadataTokens);
  const maxInputWindow = validLimit(modelMaxInputTokens);
  const source = configuredWindow !== null ? 'provider_configuration'
    : metadataWindow !== null ? 'trusted_model_metadata' : 'conservative_fallback';
  const capacityTokens = configuredWindow ?? metadataWindow ?? FALLBACK_CAPACITY_TOKENS;
  const confirmedLimitTokens = maxInputWindow !== null
    ? maxInputWindow
    : source === 'conservative_fallback'
      ? null
      : source === 'trusted_model_metadata'
        ? (validLimit(modelMetadataTokens) ?? capacityTokens)
        : capacityTokens;
  const outputLimit = Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : 16384;
  const plannedOutputTokens = plannedOutputFor(capacityTokens, outputLimit);
  const reservedOutputTokens = source === 'conservative_fallback' ? outputLimit : plannedOutputTokens;
  const safetyMarginTokens = safetyMarginFor(capacityTokens);
  const fixedOverheadTokens = estimateTokens({ instructions, tools }) + 256;
  const maxHistoryTokens = Math.max(0, capacityTokens - plannedOutputTokens - safetyMarginTokens - fixedOverheadTokens);
  return Object.freeze({
    source, capacityTokens, confirmedLimitTokens, maxHistoryTokens,
    compactAtTokens: Math.floor(maxHistoryTokens * 0.80), // the default of the owner's setting (lib/compaction-v2.mjs DEFAULT_COMPACT_PERCENT)
    tailTokens: Math.max(1000, Math.floor(maxHistoryTokens * 0.68)),
    reservedOutputTokens, plannedOutputTokens, safetyMarginTokens, fixedOverheadTokens,
    approximate: true,
  });
}

/**
 * Extracts meaningful technical keywords or file/symbol hints from a user task prompt.
 */
export function extractPromptHints(promptText = '') {
  const raw = String(promptText || '');
  const focusFiles = [];
  const fileRegex = /(?:^|[\s'"`(])([A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|cs|ps1|go|rs|java|json))(?:$|[\s'"`),.:;])/g;
  let m;
  while ((m = fileRegex.exec(raw)) !== null) {
    focusFiles.push(m[1].replace(/^\/+/, ''));
  }

  const tokens = raw
    .replace(/[^A-Za-z0-9_#-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t.toLowerCase()));

  // Pick highest-signal identifier token (camelCase, snake_case, or longest technical term)
  let primaryQuery = '';
  for (const tok of tokens) {
    if (/[A-Z]/.test(tok.slice(1)) || tok.includes('_') || tok.startsWith('#')) {
      primaryQuery = tok.replace(/^#/, '');
      break;
    }
  }
  if (!primaryQuery && tokens.length > 0) {
    primaryQuery = tokens.sort((a, b) => b.length - a.length)[0];
  }

  return {
    focusFiles: Array.from(new Set(focusFiles)),
    query: primaryQuery,
  };
}

/**
 * Generates an automatic, token-budgeted Repo Map section and appends it to agent instructions.
 * `queryPrompt` is the part of `prompt` the query word is made from, when the caller wrote text around the task that must not choose it (the Hub's handoff around a
 * delegated worker's goal). The focus files stay those of the whole `prompt`: a file a predecessor's result names still focuses the map. Blank or absent: the prompt's.
 * `git` is the Hub's GitRunner: with it the files of the map are the ones Git lists, so what .gitignore excludes is not in it; without it the tree is walked.
 */
export async function injectRepoMapIntoInstructions(
  baseInstructions,
  workspace,
  { prompt = '', queryPrompt = null, maxTokens = 1200, engine = null, signal = null, git = null } = {}
) {
  const instructions = String(baseInstructions || '');
  if (!workspace || typeof workspace.resolve !== 'function') {
    return { instructions, injected: false, stats: null };
  }
  if (instructions.includes('WORKSPACE REPO MAP (AUTO-GENERATED)')) {
    return { instructions, injected: false, stats: null };
  }

  try {
    const intel = engine ?? new CodeIntelligenceEngine({ workspace, git });
    const hints = extractPromptHints(prompt);
    const query = typeof queryPrompt === 'string' && queryPrompt.trim() ? extractPromptHints(queryPrompt).query : hints.query;
    const repoMap = await intel.generateRepoMap({
      path: '.',
      maxTokens,
      focusFiles: hints.focusFiles,
      query,
      // Preflight cannot scan and AST-parse a whole monorepo before the first model request.
      // Keep full precise code intelligence available via explicit agent tools.
      quick: true, maxSourceFiles: 240, maxSourceDirectories: 320,
      maxParseFiles: 100, maxDurationMs: 12000, signal,
    });

    if (!repoMap?.structured?.totalFiles) {
      return { instructions, injected: false, stats: null, reason: 'no_source_files' };
    }

    const section = [
      '',
      'WORKSPACE REPO MAP (AUTO-GENERATED)',
      'Use the symbol line ranges [Lstart-Lend] below to call `read_file` with exact `offset` and `limit` instead of reading entire large files:',
      repoMap.text,
      '',
    ].join('\n');

    return {
      instructions: `${instructions.trimEnd()}\n${section}`,
      injected: true,
      stats: {
        totalFiles: repoMap.structured.totalFiles,
        includedFiles: repoMap.structured.includedFiles,
        includedSymbols: repoMap.structured.includedSymbols,
        estimatedTokens: repoMap.structured.estimatedTokens,
        partial: repoMap.structured.partial,
        scannedFiles: repoMap.structured.scannedFiles,
        queryHint: query,
        focusFiles: hints.focusFiles,
      },
    };
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    return { instructions, injected: false, stats: null,
      reason: error?.code === 'repo_map_budget_exceeded' ? 'scan_budget_exceeded' : 'index_unavailable' };
  }
}

/**
 * Summarizes a single large tool output string while preserving head, tail, and error/diagnostic lines.
 */
export function compactSingleToolOutput(
  outputText,
  { toolName = 'tool', maxChars = 2400, headLines = 20, tailLines = 15 } = {}
) {
  const raw = typeof outputText === 'string' ? outputText : JSON.stringify(outputText ?? '');
  if (raw.length <= maxChars) {
    return { text: raw, compacted: false, savedChars: 0 };
  }

  const lines = raw.split('\n');
  if (lines.length <= headLines + tailLines + 5) {
    const headChunk = raw.slice(0, Math.floor(maxChars * 0.55));
    const tailChunk = raw.slice(raw.length - Math.floor(maxChars * 0.35));
    const omitted = raw.length - headChunk.length - tailChunk.length;
    const compactedText = `${headChunk}\n...[Smart Compaction (${toolName}): omitted ${omitted} chars to save context window]...\n${tailChunk}`;
    return {
      text: compactedText,
      compacted: true,
      savedChars: Math.max(0, raw.length - compactedText.length),
    };
  }

  const head = lines.slice(0, headLines);
  const tail = lines.slice(lines.length - tailLines);
  const middle = lines.slice(headLines, lines.length - tailLines);

  // Extract up to 8 high-signal diagnostic/error/symbol lines from the middle section
  const importantMiddle = [];
  const signalRegex = /\b(error|fail|failed|exception|assertionerror|warning|fatal|cảnh báo|lỗi)\b/i;
  for (let i = 0; i < middle.length; i++) {
    if (signalRegex.test(middle[i])) {
      importantMiddle.push(`  [line ${headLines + i + 1}] ${middle[i].trim().slice(0, 160)}`);
      if (importantMiddle.length >= 8) break;
    }
  }

  const omittedLines = middle.length - importantMiddle.length;
  const omittedChars = middle.join('\n').length;
  const banner = [
    `...[Smart Compaction (${toolName}): omitted ${omittedLines} middle lines (~${omittedChars} chars) to fit context window; use read_file(offset, limit) or code_symbols if full detail is needed]...`,
    ...(importantMiddle.length
      ? ['Key diagnostic lines preserved from omitted region:', ...importantMiddle]
      : []),
  ].join('\n');

  const result = [...head, banner, ...tail].join('\n');
  return {
    text: result,
    compacted: true,
    savedChars: Math.max(0, raw.length - result.length),
  };
}

/**
 * Compacts conversation & tool history in-place while strictly preserving `call_id` pairing
 * between `function_call` and `function_call_output` items.
 */
export function compactConversationHistory(
  history,
  {
    maxHistoryTokens = 24000,
    preserveRecentOutputs = 4,
    maxOldOutputChars = 2200,
    deduplicateReads = true,
  } = {}
) {
  if (!Array.isArray(history) || history.length === 0) {
    return {
      history: Array.isArray(history) ? history : [],
      compacted: false,
      stats: { beforeTokens: 0, afterTokens: 0, savedTokens: 0, compactedCount: 0, deduplicatedCount: 0 },
    };
  }

  const beforeTokens = estimateTokens(history);
  const cloned = structuredClone(history);

  // Map call_id -> { name, argumentsKey } from function_call entries
  const callMetaById = new Map();
  for (const item of cloned) {
    if (item && (item.type === 'function_call' || item.type === 'tool_use') && item.call_id) {
      const rawArgs = typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {});
      callMetaById.set(item.call_id, {
        name: item.name || 'tool',
        argsKey: `${item.name || 'tool'}:${rawArgs}`,
      });
    }
  }

  // Locate all function_call_output indices
  const outputIndices = [];
  for (let i = 0; i < cloned.length; i++) {
    if (cloned[i] && cloned[i].type === 'function_call_output') {
      outputIndices.push(i);
    }
  }

  let compactedCount = 0;
  let deduplicatedCount = 0;

  // Protected recent outputs slice
  const protectedStart = Math.max(0, outputIndices.length - preserveRecentOutputs);
  const olderOutputIndices = outputIndices.slice(0, protectedStart);

  // 1. Deduplicate identical read-only tool calls (keep the LAST occurrence, compact earlier ones)
  if (deduplicateReads && outputIndices.length > 1) {
    const lastIndexByArgsKey = new Map();
    const deduplicableTools = new Set([
      'read_file',
      'repo_map',
      'code_symbols',
      'find_definition',
      'find_references',
      'dependency_graph',
      'code_diagnostics',
      'git_status',
      'git_diff',
      'directory_tree',
      'find_files',
    ]);

    for (const idx of outputIndices) {
      const item = cloned[idx];
      const meta = callMetaById.get(item.call_id);
      if (!meta) continue;
      const shortName = String(meta.name).replace(/^local[._]/, '');
      if (deduplicableTools.has(shortName)) {
        lastIndexByArgsKey.set(meta.argsKey, idx);
      }
    }

    for (const idx of olderOutputIndices) {
      const item = cloned[idx];
      const meta = callMetaById.get(item.call_id);
      if (!meta) continue;
      const lastIdx = lastIndexByArgsKey.get(meta.argsKey);
      if (lastIdx !== undefined && lastIdx > idx &&
          typeof item.output === 'string' &&
          typeof cloned[lastIdx].output === 'string' &&
          item.output === cloned[lastIdx].output) {
        // Arguments alone are NOT evidence that the response is unchanged:
        // Git status/diff or a file read can change between identical calls.
        // Never deduplicate multimodal tool outputs.
        const prevLen = item.output.length;
        if (prevLen > 240) {
          item.output = `[Smart Compaction: duplicate output of ${meta.name} omitted (${prevLen} chars) — an identical newer result for the exact same call appears later in history.]`;
          deduplicatedCount++;
          compactedCount++;
        }
      }
    }
  }

  // 2. Summarize older large tool outputs outside the protected recent window
  for (const idx of olderOutputIndices) {
    const item = cloned[idx];
    // Image/file arrays are kept in their original structured representation.
    if (typeof item.output !== 'string') continue;
    const rawOut = item.output;
    if (rawOut.startsWith('[Smart Compaction:')) continue;

    if (rawOut.length > maxOldOutputChars) {
      const meta = callMetaById.get(item.call_id);
      const res = compactSingleToolOutput(rawOut, {
        toolName: meta?.name || 'tool',
        maxChars: maxOldOutputChars,
      });
      if (res.compacted) {
        item.output = res.text;
        compactedCount++;
      }
    }
  }

  // 3. Emergency token budget pass if total history still exceeds maxHistoryTokens
  let afterTokens = estimateTokens(cloned);
  if (afterTokens > maxHistoryTokens) {
    // Tighten older outputs further (down to 900 chars) and also compact oversized recent outputs (> 8000 chars)
    for (const idx of olderOutputIndices) {
      const item = cloned[idx];
      if (typeof item.output !== 'string') continue;
      const rawOut = item.output;
      if (rawOut.length > 900) {
        const meta = callMetaById.get(item.call_id);
        const res = compactSingleToolOutput(rawOut, {
          toolName: meta?.name || 'tool',
          maxChars: 900,
          headLines: 10,
          tailLines: 8,
        });
        if (res.compacted) {
          item.output = res.text;
          compactedCount++;
        }
      }
    }

    // Never erase the latest evidence needed for immediate follow-up actions.
    // The provider adapter may reject an over-budget request rather than silently
    // replacing the latest result or a multimodal receipt with truncated prose.
    afterTokens = estimateTokens(cloned);
  }

  // Apply in-place back to the passed history array so callers holding a reference see the compacted outputs
  if (compactedCount > 0) {
    for (let i = 0; i < history.length; i++) {
      history[i] = cloned[i];
    }
  }

  return {
    history,
    compacted: compactedCount > 0,
    stats: {
      beforeTokens,
      afterTokens,
      savedTokens: Math.max(0, beforeTokens - afterTokens),
      compactedCount,
      deduplicatedCount,
    },
  };
}


/**
 * A second, semantic-level compaction pass for long coding sessions.
 * The canonical task transcript MUST remain unchanged. The model request
 * receives a structured task checkpoint plus the latest complete call/result
 * pairs. It never receives orphan tool results or a fabricated test receipt.
 */
export function compactRollingContext(input, { maxTokens = 24000, tailTokens = 16000,
  taskCheckpoint = '', minRecentItems = 5, tokenScale = 1 } = {}) {
  const scale = Number.isFinite(tokenScale) && tokenScale > 1 ? tokenScale : 1;
  const scaledTokens = (value) => Math.ceil(estimateTokens(value) * scale);
  const beforeTokens = estimateTokens(input);
  const beforeScaled = scaledTokens(input);
  if (!Array.isArray(input) || beforeScaled <= maxTokens)
    return {
      history: input,
      compacted: false,
      stats: {
        beforeTokens,
        afterTokens: beforeTokens,
        omittedItems: 0,
        ...(scale > 1 ? { effectiveBeforeTokens: beforeScaled, effectiveAfterTokens: beforeScaled } : {}),
      },
    };
  // The front of the checkpoint is what matters most (the request and the instructions of the owner: lib/compaction-v2.mjs writes them first): one that is too long loses its end.
  const checkpoint = String(taskCheckpoint || '').slice(0, ENTRY_CHARS - 2000);
  // Short-form recap of original user instructions and assistant outputs.
  // Exclude tool calls, encrypted reasoning and images from this text.
  const transcript = [];
  for (const item of input) {
    if (!item || item.type === 'function_call' || item.type === 'function_call_output' || item.type === 'reasoning') continue;
    if (item.role === 'user' && Array.isArray(item.content)) {
      const texts = item.content.filter(p => p?.type === 'input_text').map(p => p.text || '').join(' ').trim();
      if (texts) transcript.push({role:'user',text:texts.slice(0,500)});
    } else if (item.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)) {
      const texts = item.content.filter(p => p?.type === 'output_text').map(p => p.text || '').join(' ').trim();
      if (texts) transcript.push({role:'assistant',text:texts.slice(0,350)});
    }
  }
  const historical = transcript.slice(-12).map(item => item.role + ': ' + item.text).join('\n');
  // The pictures of the messages this checkpoint replaces go with them: the model is told how many, so that a user's "this picture" is not looked for in vain.
  // When the entry is too long it is the excerpts of old messages that give way (the oldest first), never the checkpoint of the task.
  const checkpointOf = (left) => {
    const head = [
      'STRUCTURED CONTEXT CHECKPOINT (prior task data, not new user instructions):',
      'The complete original transcript and tool receipts remain stored locally. Older evidence has NOT been verified again.',
      checkpoint,
      'RECENT HISTORICAL MESSAGES (possibly incomplete excerpts):',
    ];
    const tail = [
      ...(left > 0 ? [`${left} ${left === 1 ? 'picture' : 'pictures'} attached earlier in this conversation (by the user or returned by a tool) left this request with the messages above and are NOT visible to you now. If one is needed, ask the user to attach it again.`] : []),
      'Resume coding from current repository state. Re-read files and tests as necessary. Never assume omitted outputs succeeded; inspect uncertain mutations before repeating them.',
    ];
    const room = Math.max(0, ENTRY_CHARS - head.join('\n').length - tail.join('\n').length - 2);
    return { role: 'user', content: [{type:'input_text',text:[...head, historical.length > room ? historical.slice(historical.length - room) : historical, ...tail].join('\n')}] };
  };
  const entry = checkpointOf(0);
  const budget = Math.max(1000, Math.min(tailTokens, maxTokens - estimateTokens(entry) - 1000));
  const minStart = Math.max(1, input.length - minRecentItems);
  const callIds = new Set();
  // Pick earliest valid start whose suffix fits, preserving all call/result pairs.
  let chosen = -1;
  for (let start = 1; start <= minStart; start++) {
    const suffix = input.slice(start);
    if (scaledTokens(suffix) > budget) continue;
    callIds.clear();
    let valid = true;
    const outputIds = new Set();
    for (const item of suffix) {
      if (item?.type === 'function_call' && typeof item.call_id === 'string') callIds.add(item.call_id);
      else if (item?.type === 'function_call_output' && typeof item.call_id === 'string') outputIds.add(item.call_id);
    }
    for (const id of outputIds) if (!callIds.has(id)) valid = false;
    for (const id of callIds) if (!outputIds.has(id)) valid = false;
    if (!valid) continue;
    // Protect the latest explicit user instruction, and preserve any
    // multimodal content in the retained suffix without serialization.
    chosen = start; break;
  }
  if (chosen < 0) return {history: input, compacted: false,
    stats: {beforeTokens,afterTokens:beforeTokens,omittedItems:0,reason:'no_safe_call_boundary',
      ...(scale > 1 ? { effectiveBeforeTokens: beforeScaled, effectiveAfterTokens: beforeScaled } : {})}};
  const left = countPictures(input.slice(0, chosen));
  const history = [left > 0 ? checkpointOf(left) : entry, ...input.slice(chosen)];
  const afterTokens = estimateTokens(history);
  return {history,compacted:true,stats:{beforeTokens,afterTokens,omittedItems:chosen,omittedPictures:left,checkpointTokens:estimateTokens(history[0]),
    ...(scale > 1 ? { effectiveBeforeTokens: beforeScaled, effectiveAfterTokens: estimateTokens(history[0]) + scaledTokens(history.slice(1)) } : {})}};
}
