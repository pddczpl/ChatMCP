import type { ReviewFile, ReviewLimitation } from '../lib/review-source';

/** A tool result held on this computer until the owner decides (ChatGPT Web "review before send"). */
export interface OutboundReview {
  id: string;
  taskId: string;
  turn: number;
  tool: string;
  kind: string;
  at: string;
  expiresAt: string;
  bytes: number;
  /** exactly the text that would be typed into the ChatGPT tab */
  preview: string;
  /** labels and counts of what was masked automatically; never the matches */
  redactions: Record<string, number>;
  withheld: string[];
  manualCount: number;
}
export type PermissionMode = 'readonly' | 'review' | 'autonomous';
export type ExecutionPolicy = 'host-review' | 'sandbox-only' | 'full-access';
export type TaskStatus = 'blocked' | 'created' | 'queued' | 'planning' | 'running' | 'waiting_approval' | 'verifying' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'uncertain' | 'unknown';

export interface TaskSummary {
  id: string;
  effectiveProfile?: {id:string;name:string;revision?:string|null;provider:string;protocol:string;model:string;endpointOrigin:string;credentialSource:string}|null;
  roleProfiles?: Record<string,string>;
  branch?: string | null;
  worktree?: string | null;
  dependsOn?: string[];
  parentTaskId?: string | null;
  parentRunId?: string | null;
  linkedFromTaskId?: string | null;
  conversationId?: string;
  workspacePath?: string;
  queuedMessagesCount?: number;
  prompt?: string;
  status?: string;
  state?: string;
  steps?: number;
  toolCalls?: number;
  usage?: { inputTokens?: number; outputTokens?: number; httpRequests?: number; cachedInputTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number; telemetrySchema?:number; inputUsageReported?:number; inputUsageMissing?:number; outputUsageReported?:number; outputUsageMissing?:number };
  verificationOutcome?: { ready: boolean; missing: string[]; reason?: string; freshness?: ReceiptsFreshness };
  completionOutcome?: {execution:string;requirements:string;verification:string;unresolvedObjectiveIds:string[];missingChecks:string[];note?:string;freshness?:ReceiptsFreshness};
  contextPolicy?: { source:string;capacityTokens:number;maxHistoryTokens:number;compactAtTokens:number;reservedOutputTokens:number;plannedOutputTokens?:number;approximate:boolean };
  modelCost?: {schema:number;knownSubtotalUsd:number;pricedResponses:number;unpricedResponses:number;unknownResponses:number;totalUsd:number|null;complete:boolean;lastPriceStatus?:string;estimatedResponses?:number;estimateSource?:string|null;approximate?:boolean};
  promptCount?: number;
  updatedAt?: string;
  startedAt?: string;
  createdAt?: string;
  finishedAt?: string;
  workspace?: { path: string };
  transport?: string;
  autoResume?: boolean;
  /** How the latest run started when it continued an earlier one (lib/agent.mjs, P9 ac-18); null for a run that did not. */
  resumeMode?: ResumeMode | null;
  resume?: TaskResume | null;
  /** Plan mode (P9 ac-9, docs/PLAN-MODE.md): whether the task is in it, the last answer to its plan, and whether it is held read-only until a plan is approved. */
  planMode?: boolean;
  planApproval?: PlanApproval | null;
  planOnly?: boolean;
}

/** The last answer to a task's plan. `execution`: the mode the owner chose for carrying it out, for that task only. */
export interface PlanApproval { status: string; at?: string; revision?: number; editedByUser?: boolean; execution?: string | null }

/** 'transcript': the run replayed the conversation's history from the Hub's journal; 'checkpoint': the journal could not be used, the run got the checkpoint text. */
export type ResumeMode = 'transcript' | 'checkpoint';

/**
 * `task.resume` (lib/agent.mjs, docs/SESSION-RESUME.md): the numbers of how the latest run resumed, as the loader counted them. The transcript fields are set
 * for mode 'transcript'; `reason` (why the journal could not be used) for 'checkpoint', whose `bytes` is the size of the checkpoint text.
 */
export interface TaskResume {
  mode: ResumeMode;
  /** The run (1-based) that resumed, and when. */
  run?: number;
  at?: string;
  items?: number;
  bytes?: number;
  droppedTailItems?: number;
  droppedOldItems?: number;
  summaryUsed?: boolean;
  interruptedCalls?: number;
  noResultCalls?: number;
  unverified?: number;
  reason?: string;
}

/**
 * The owner's switch for AGENTS.md / CLAUDE.md, as /api/state serves it (lib/project-instructions.mjs). `source` is who decided:
 * the environment variable of the Hub (then a click cannot change it), the choice saved in Settings, or the default (on).
 */
export interface ProjectInstructionsSetting {
  enabled: boolean;
  source: 'env' | 'config' | 'default' | 'option';
  /** The choice saved in Settings, whatever decided; null when there is none. */
  saved?: boolean | null;
  variable: string;
  maxBytes: number;
  files: string[];
}

/**
 * The owner's two agent options, as /api/state serves them under `agentOptions` (lib/agent-options.mjs): from which percent of its budget the history is compacted
 * (`autoCompactPercent` is the one in use, `autoCompactSaved` the one the owner chose, null when none), and whether the Hub itself matches the checks it ran
 * (`autoAcceptChecks`, off unless the owner turns it on).
 */
export interface AgentOptions {
  autoCompactPercent: number;
  autoCompactSaved: number | null;
  autoAcceptChecks: boolean;
  defaultCompactPercent: number;
  minCompactPercent: number;
  maxCompactPercent: number;
}

/** Why the last check for a newer release did not work (lib/update-check.mjs). `code` is what the page translates; `message` is the Hub's diagnostic and is not shown as it is. */
export interface UpdateFailure {
  code: string;
  message: string;
  /** The HTTP status GitHub answered with, for update_http. */
  status: number | null;
  at: string;
}

/** The download of the installer (lib/update-download.mjs), as the Hub keeps it in memory: which state, and what belongs to it. */
export interface UpdateDownload {
  state: 'idle' | 'downloading' | 'verifying' | 'ready' | 'failed';
  /** The release the download is about. */
  version?: string;
  /** Bytes that have arrived, and the size the manifest gives (null while the Hub looks at the release again). */
  received?: number;
  total?: number | null;
  /** The size of a download that is ready. */
  bytes?: number;
  /** What went wrong, for a failed download. */
  code?: string;
}

/**
 * The update notice as /api/state, GET /api/update/status and the update routes serve it (lib/update-check.mjs), always UNDER the key `update`: a top-level `error` would read as a failed request.
 * It says that a newer release exists, where its notes are, whether its owner signed it, and (under `download`) how far the download of its installer has got. Nothing here installs or runs anything.
 */
/** What the last update left, from the result file of the installer (lib/update-applied.mjs): memory on the Hub until it is dismissed. Null when there is nothing to say. */
export interface AppliedUpdate {
  /** True only for the state installed. */
  ok: boolean;
  /** The version that was installed, or that the update tried to install. */
  version: string;
  /** The version that was installed before, or null when the installer could not tell. */
  previous: string | null;
  state: 'installed' | 'unchanged' | 'rolled_back' | 'needs_recovery';
  /** A code of the closed list the installer writes (never text); null for a success. */
  reason: string | null;
  rolledBack: boolean;
}

export interface UpdateInfo {
  /** The version that runs. */
  current: string;
  /** The newest release the Hub knows of (a release version x.y.z), from the last good check; null before the first. */
  latest: string | null;
  /** latest is higher than current. */
  available: boolean;
  checkedAt: string | null;
  lastAttemptAt: string | null;
  /** The page of the notes of `latest`, made by the Hub from the version. The page checks it again. */
  notesUrl: string | null;
  installerName: string | null;
  /** The size of the installer, from the manifest. */
  installerBytes: number | null;
  /** The signature on the manifest: valid (one of the keys this version ships with made it), missing (a 404), invalid, or null (not looked at in this run, or it could not be read). */
  signature: 'valid' | 'missing' | 'invalid' | null;
  /** The id of the key that made a valid signature. */
  kid: string | null;
  skippedVersion: string | null;
  error: UpdateFailure | null;
  checking: boolean;
  /** The earliest time the next manual check is answered with a request (a minute after the last attempt). */
  manualCheckAfter: string | null;
  nextAutomaticCheckAt: string | null;
  autoCheck: {
    /** The Hub looks by itself. */
    enabled: boolean;
    /** The owner's answer: true, false, or null while the question has not been answered. */
    saved: boolean | null;
    /** The page should ask the owner once. */
    needsChoice: boolean;
  };
  download: UpdateDownload;
  /** What the last update left (`Updated to x.y.z`, or why it did not go through), until the owner dismisses it. */
  applied?: AppliedUpdate | null;
}

/** The answers of POST /api/update/download and /api/update/download-cancel. */
export interface UpdateDownloadAnswer { update: UpdateInfo; started: boolean }
export interface UpdateCancelAnswer { update: UpdateInfo; cancelled: boolean }

/** The answer of POST /api/update/check: `checked` is false and `throttled` true when it was too soon after the last attempt and nothing was asked. */
export interface UpdateCheckAnswer {
  update: UpdateInfo;
  checked: boolean;
  throttled: boolean;
}

/** What the Hub recorded about one project file in one run: names, sizes and hashes, never a text. */
export interface ProjectInstructionFile {
  path: string;
  status: 'loaded' | 'truncated' | 'alias' | 'skipped';
  reason: string | null;
  sizeBytes: number | null;
  textBytes: number;
  loadedBytes: number;
  cutBytes: number;
  aliasOf: string | null;
}

/** `task.projectInstructions`: what the latest run was given of the project's AGENTS.md / CLAUDE.md. */
export interface ProjectInstructionsRecord {
  enabled: boolean;
  maxBytes: number;
  blockBytes: number;
  truncated: boolean;
  error: string | null;
  files: ProjectInstructionFile[];
}

/** One ground on which the Hub took a skill (lib/plugins.mjs: selectSkillsForTask): a word of the request that is the skill's id, name or an explicit trigger, a word of its description, or the kind of project. `via` is the Vietnamese phrase a word was read from. */
export interface SkillSelectionWhy {
  kind: 'id' | 'name' | 'description' | 'trigger' | 'project';
  word?: string;
  via?: string;
  label?: string;
}

/** `task.skillSelection` (lib/skill-selection-record.mjs): which skills the latest run was given and why, or why none. Holds names and words of skills, never the prompt. */
export interface SkillSelectionRecord {
  reason: 'selected' | 'no_match' | 'no_skills' | 'no_prompt';
  /** How many skills were turned on. */
  considered: number;
  /** The points a skill needs to be taken. */
  threshold: number;
  selected: { id: string; name: string; score: number; source: 'run' | 'earlier'; why: SkillSelectionWhy[] }[];
  /** When nothing was taken: the skill that came closest. */
  nearest: { id: string; name: string; score: number } | null;
  /** The kinds of project the workspace was found to be. */
  project: { id: string; label: string }[];
  /** The other skills that are turned on, as the skill index told the model about them (it reads one with skill_load): the ids it named and the ids that did not fit. Absent from records made before the catalog. */
  catalog?: { listed: string[]; omitted: string[]; form?: 'lines' | 'names' | null };
  /** The Vietnamese phrases of this run's own request that were read, and the words they counted as. */
  concepts: { phrase: string; words: string[] }[];
}

/** The receipt of one skill_load call (lib/skill-index.mjs): hashes and sizes, never the text. */
export interface SkillLoadReceipt {
  id: string;
  loadedBytes?: number;
  textBytes?: number;
  cutBytes?: number;
  truncated?: boolean;
  forced?: boolean;
}

/** What the Hub says a tool call is about (`lib/tool-event-input.mjs`): strings taken from an allow-list of its arguments, never the text of a file, an edit or a patch. */
export interface ToolEventInput {
  path?: string;
  paths?: string[];
  source?: string;
  destination?: string;
  command?: string;
  /** Something was cut: a path or a command over its limit, or more paths than the list holds. */
  truncated?: boolean;
}

export interface TaskEvent {
  type: string;
  toolName?: string;
  message?: string;
  at: string;
  durationMs?: number;
  /** tool_start, tool_result, tool_error: the id the model gave the call. Absent in a task saved before the Hub sent it, and in the events of the browser transport. */
  callId?: string;
  /** tool_result, tool_error: the checkpoint the Hub made for this very call before it ran (a read has none). */
  checkpointId?: string;
  input?: ToolEventInput;
  output?: any;
  status?: string;
  state?: string;
  skillLoad?: SkillLoadReceipt;
}

export interface TaskRun {
  status?: string;
  finalText?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface TaskPrompt {
  text: string;
  at: string;
}

export interface TaskDetail extends TaskSummary {
  dialogue?: { role: 'user' | 'assistant' | 'system'; at?: string; text: string; run?: number }[];
  prompts?: TaskPrompt[];
  runs?: TaskRun[];
  finalText?: string;
  events?: TaskEvent[];
  /** What the latest run was given of AGENTS.md / CLAUDE.md; absent for a ChatGPT Web task and for one from before the record existed. */
  projectInstructions?: ProjectInstructionsRecord | null;
  /** Which skills the latest run was given and why, or why none; absent for a ChatGPT Web task and for one from before the record existed. */
  skillSelection?: SkillSelectionRecord | null;
  stateReason?: string;
  errorCode?: string;
  error?: string;
  chatUrl?: string;
  handoff?: {fromTaskId:string;toTransport:string;note:string};
}

export interface ApprovalRequest {
  id: string;
  category: string;
  risk?: string;
  taskId?: string;
  toolName?: string;
  reason?: string;
  preview?: string;
  at?: string;
  decision?: string;
  decidedAt?: string;
  title?: string;
  file?: string;
  command?: string;
  detail?: Record<string, unknown> | string;
  summary?: string;
  requestedAt?: string;
  expiresAt?: string;
  diff?: string;
  currentSha?: string;
  /** What the owner wrote with the answer to a plan request (bounded and masked by the Hub); only on an answered one. */
  feedback?: string;
  /** 'mcp' for a request of a local MCP client through the Hub's MCP server host (lib/mcp/host.mjs), with its client id and its tag mcp:<client>. */
  source?: string;
  client?: string;
  tag?: string;
}

export interface AiProfile {
  id: string;
  name: string;
  provider: string;
  model: string;
  apiBaseUrl?: string;
  apiKey?: string;
  hasKey?: boolean;
  envKeyName?: string | null;
  revision?: string | null;
  contextWindow?: number | null;
  authMode?: string;
  protocol?: string;
  /** Route template of the endpoint, e.g. /proxy/{model}/messages. Not a secret. */
  customPath?: string;
  /** Names and sources of the custom headers. The values are sealed on the Hub and never returned. */
  customHeaders?: {name:string;source:'protected'|'environment';envKeyName?:string}[];
  isDefault?: boolean;
  ratesUsdPerMillion?: {input:number;output:number;cacheRead?:number;cacheWrite?:number}|null;
  /** How much the model is asked to think: 'auto' (send nothing) or a level. See ModelInfo.reasoning.levels for the levels this model takes. */
  reasoningEffort?: string;
}

/** The prices of a model, USD per million tokens; a cache rate the catalog does not list is null. */
export interface ModelRates { input: number; output: number; cacheRead: number | null; cacheWrite: number | null }

/** What the Hub knows about a model before anything is sent to it (GET /api/ai/model-info): its limits and prices, what it would plan on, and the levels of thinking effort that can be offered. */
export interface ModelInfo {
  model: string;
  protocol: string;
  preset: string | null;
  found: boolean;
  confidence: 'exact' | 'normalized' | 'alias' | 'none';
  /** Where the answer comes from, e.g. catalog@2026-10-19; null when the catalog does not know the model. */
  source: string | null;
  provider: string | null;
  /** The model of the catalog this answer is about (for an alias: the one it looks like); null when there is none. */
  catalogModel?: string | null;
  local: boolean;
  contextWindow: number | null;
  maxInput?: number | null;
  maxOutput: number | null;
  rates?: ModelRates | null;
  /** A prompt of more than aboveTokens tokens is priced at these rates for the whole request. */
  tiers?: { aboveTokens: number; rates: ModelRates }[];
  /** null for a stable model; alpha, beta, deprecated, or not_stable. */
  status?: string | null;
  openWeights?: boolean | null;
  /** The Hub plans and prices from this answer (the catalog is sure of the model); false for an alias, a miss and a local runtime. */
  trusted?: boolean;
  /** The window a conversation is planned on when none is typed: what the model allows (`modelCapacity`), but not beyond the first rise of its price with the length of the prompt (`priceCap`), when trusted. */
  capacity?: number | null;
  /** What the model itself allows: the context window, or, for a model that takes in less, the largest one whose planned prompt fits its input limit. */
  modelCapacity?: number | null;
  /** The first rise of the price with the length of the prompt, when it is what stopped `capacity` short of `modelCapacity`; `floored`: the Hub does not plan on less than `tokens`, though the price rises sooner. */
  priceCap?: { aboveTokens: number; tokens: number; floored: boolean; from: { input: number; output: number }; to: { input: number; output: number } } | null;
  outputCap?: number | null;
  toolCall: boolean | null;
  vision: boolean | null;
  reasoning: {
    supported: boolean | null;
    toggle: boolean;
    budget: { min: number | null; max: number | null } | null;
    efforts: string[];
    /** The levels a settings page offers: the ones that would really be sent. */
    levels: string[];
    /** false: the catalog does not know the model, so `levels` are the common ones and a guess. */
    known: boolean;
    /** Why there is nothing to offer: model_does_not_reason | no_effort_control | protocol_not_supported. */
    why: string | null;
  };
  catalog: { generatedAt: string; ageDays: number };
}

/** One model of a provider in the Hub's list of models (GET /api/ai/catalog/models), for the model picker. */
export interface CatalogModel {
  id: string;
  contextWindow: number | null;
  maxInput: number | null;
  maxOutput: number | null;
  rates: { input: number; output: number } | null;
  tiered: boolean;
  reasoning: boolean;
  toolCall: boolean | null;
  vision: boolean | null;
  status: string | null;
}

export interface CatalogModels {
  provider: string | null;
  /** e.g. catalog@2026-10-19 */
  source: string;
  local: boolean;
  total: number;
  truncated: boolean;
  models: CatalogModel[];
}

/** A model the provider says the account can use (GET /api/ai/models). */
export interface AccountModel {
  id: string;
  name: string;
  configured?: boolean;
  listed?: boolean;
}

/** Which list of models the Hub knows, how old it is, and whether the owner updated it (GET /api/ai/catalog; POST /api/ai/catalog/refresh answers with the same). */
export interface CatalogStatus {
  source: 'bundled' | 'refreshed';
  label: string;
  generatedAt: string;
  ageDays: number;
  providers: number;
  models: number;
  /** The one address an update reads. */
  url: string;
  refreshing: boolean;
  /** A list found in the Hub's folder that was not used, and why: damaged, older, future. */
  ignored: { reason: string; detail: string } | null;
  lastRefresh: { at: string; ok: boolean; code?: string; error?: string } | null;
  bundled: { generatedAt: string; models: number };
}

export interface ProviderPreset {
  id: string;
  label: string;
  local?: boolean;
  notes?: string;
  keyUrl?: string;
  envKey?: string;
  model?: string;
  defaultModel?: string;
  protocol?: string;
  apiBaseUrl?: string;
  authMode?: string;
}

export interface WorkspaceEntry {
  path: string;
  name: string;
  addedAt?: string;
  lastUsedAt?: string;
}
export interface WorkspaceCollection {
  activePath: string | null;
  items: WorkspaceEntry[];
}
export interface WorkflowAgent {
  id:string;
  taskId:string;
  role:string;
  goal:string;
  status:string;
  branch?:string|null;
  worktree?:string|null;
  startedAt?:string|null;
  finishedAt?:string|null;
  model?:string|null;
  resultPreview?:string|null;
  /** The sentences of the Hub's own that the runner put after the agent's words (lib/final-text.mjs), apart from `resultPreview`, which is the agent's words alone. */
  resultNotice?:string|null;
  usage?: {inputTokens:number;outputTokens:number;httpRequests:number}|null;
}
export interface WorkflowPhase {
  id:string;
  name:string;
  dependsOn:string[];
  status:string;
  completed:number;
  total:number;
  agents:WorkflowAgent[];
}
export interface BackgroundWorkflow {
  id:string;
  name:string;
  conversationId:string;
  parentRunId:string|null;
  workspacePath:string;
  createdAt:string;
  updatedAt:string;
  finishedAt?:string|null;
  status:string;
  error?:string|null;
  completed:number;
  total:number;
  activeAgents:number;
  failedAgents:number;
  usage?:{inputTokens:number;outputTokens:number;httpRequests:number};
  phases:WorkflowPhase[];
}

export interface BackgroundRun {
  id: string; taskId: string; conversationId: string; workspacePath: string;
  title: string; status: string; startedAt?: string; finishedAt?: string;
  stepCount?: number | null;
  conversationUsage?: { inputTokens?:number; outputTokens?:number; httpRequests?:number } | null;
  subagents: {
    id:string;taskId:string;parentTaskId:string;parentRunId?:string|null;title:string;status:string;
    startedAt?:string;finishedAt?:string;branch?:string|null;workspacePath?:string;
  }[];
}
export interface ChatAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
  size: number;
}

export interface Message {
  id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp?: string | number;
}

export interface ToolCall {
  id?: string;
  /** The id the model gave the call: what ties a result to its start. Absent for a call from a task saved before the Hub sent ids, and for the browser transport. */
  callId?: string;
  /** The checkpoint the Hub made for this very call before it ran: what "undo this step" restores. Absent for a call that changes no file. */
  checkpointId?: string;
  name: string;
  /** What the call is about, as the start event announced it (`ToolEventInput`); the legacy keys `cmd`, `query`, `TargetFile` and `pattern` are still read by `toolTarget`. */
  args?: any;
  result?: any;
  status?: 'running' | 'success' | 'error' | 'unknown';
  timestamp?: string;
  durationMs?: number;
  summary?: string;
}

/** Whether the receipts a plan asks for are fresh on the final tree (pod-18, docs/PROOF-RECEIPTS.md); unknown is never fresh. */
export type ReceiptsFreshness = 'fresh' | 'unknown' | 'stale' | 'missing' | 'not_applicable';

/**
 * What a task says of the proof pack of its last run (P5 pod-33, docs/PROOF-HUB-API.md "What a task says"). The list of tasks has status, reason, run and verdict
 * only; null for a task of an older Hub, one that has not run and one of the Companion.
 */
export interface TaskProof {
  status: 'ready' | 'building' | 'none';
  reason: string | null;
  run: number;
  at?: string | null;
  digest?: string | null;
  verdict?: string | null;
  counts?: Record<string, number> | null;
  checksModified?: boolean | null;
  coverage?: 'task' | 'baseline' | null;
  earlier?: { run: number; at: string; digest: string; verdict: string } | null;
}

export interface Task {
  id: string;
  effectiveProfile?: {id:string;name:string;revision?:string|null;provider:string;protocol:string;model:string;endpointOrigin:string;credentialSource:string}|null;
  roleProfiles?: Record<string,string>;
  /** The thinking effort chosen for this conversation ('auto' or a level); null when it follows its connection. */
  reasoningEffort?: string | null;
  goalPlan?: {objectives:Array<{
    id:string;text:string;status:string;dependsOn?:string[];acceptanceCriteria:string[];
    /** `acceptedBy`: "local_owner" for the owner's click, "auto_hub_check" when the Hub matched a check it ran because the owner turned that option on. */
    evidence?:Array<{criterionIndex:number;receiptId:string;acceptedAt:string;acceptedBy?:string}>;
  }>};
  /** The receipts that can be accepted: only those fresh on the latest tree the Hub knows (pod-18); `receiptId` ends with a prefix of that tree. */
  objectiveReceipts?: Array<{receiptId:string;kind:'inspect'|'edit'|'verify'|'review';step:number;path?:string;freshness?:'fresh'}>;
  /** All receipts by the tree they were made on: fresh, stale (the files changed after them), unknown (no tree to compare with, e.g. a task from an older version); `tree` says whether the Hub knows the current tree. */
  receiptFreshness?: {tree:boolean;fresh:number;stale:number;unknown:number};
  /** The proof pack of the last run (the Proof tab). */
  proof?: TaskProof | null;
  prompt?: string;
  branch?: string | null;
  worktree?: string | null;
  dependsOn?: string[];
  parentTaskId?: string | null;
  parentRunId?: string | null;
  linkedFromTaskId?: string | null;
  conversationId?: string;
  workspacePath?: string;
  queuedMessagesCount?: number;
  task?: string;
  workspace?: {path:string};
  status: TaskStatus;
  state?: string;
  runnerStatus?: string;
  stateReason?: string;
  updatedAt?: string;
  events?: TaskEvent[];
  projectInstructions?: ProjectInstructionsRecord | null;
  skillSelection?: SkillSelectionRecord | null;
  phase?: string;
  stage?: string;
  startedAt?: string;
  finishedAt?: string;
  createdAt?: string;
  messages: Message[];
  toolCalls?: ToolCall[];
  plan?: { title: string; status: string; details?: string }[];
  pendingApprovals?: any[];
  usage?: { inputTokens?: number; outputTokens?: number; httpRequests?: number; cachedInputTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number; telemetrySchema?:number; inputUsageReported?:number; inputUsageMissing?:number; outputUsageReported?:number; outputUsageMissing?:number };
  verificationOutcome?: { ready: boolean; missing: string[]; reason?: string; freshness?: ReceiptsFreshness };
  completionOutcome?: {execution:string;requirements:string;verification:string;unresolvedObjectiveIds:string[];missingChecks:string[];note?:string;freshness?:ReceiptsFreshness};
  contextPolicy?: { source:string;capacityTokens:number;maxHistoryTokens:number;compactAtTokens:number;reservedOutputTokens:number;plannedOutputTokens?:number;approximate:boolean };
  modelCost?: {schema:number;knownSubtotalUsd:number;pricedResponses:number;unpricedResponses:number;unknownResponses:number;totalUsd:number|null;complete:boolean;lastPriceStatus?:string;estimatedResponses?:number;estimateSource?:string|null;approximate?:boolean};
  lastMessage?: string;
  error?: string;
  transport?: string;
  chatUrl?: string | null;
  handoff?: {fromTaskId:string;toTransport:string;note:string};
  resumeMode?: ResumeMode | null;
  resume?: TaskResume | null;
  planMode?: boolean;
  planApproval?: PlanApproval | null;
  planOnly?: boolean;
}

export interface HubHealth {
  app: string;
  version: string;
  uiBuild: string;
  initialized: boolean;
  backend: string;
}

export interface HubState {
  version: string;
  csrfToken: string;
  backend?: string;
  workspaces?: WorkspaceCollection;
  workspace?: { 
    path: string;
    git?: {
      branch?: string;
      dirty?: boolean;
      checkpoints?: any[];
    };
    modifiedFiles?: any[];
  };
  services?: Record<string, { state: string; detail?: string }>;
  ai?: {
    configured?: boolean;
    provider?: string;
    preset?: string;
    keySource?: 'saved' | 'environment' | 'session' | 'none';
    model?: string;
    apiBaseUrl?: string;
    protocol?: string;
    authMode?: string;
    agentRequestMode?: string;
    profiles?: AiProfile[];
    defaultProfileId?: string;
    secretStorage?: { protection?: string };
    toolCalling?: boolean;
    toolCallingNote?: string;
    /** 'auto' (send nothing) or a level. */
    reasoningEffort?: string;
    /** Whether the level is sent, why not (see ModelInfo.reasoning.why, or value_not_offered / value_not_valid_here), and whether the provider refused it. */
    reasoning?: { effort: string; sent: boolean; why: string | null; refused: boolean };
    /** The AI connection (provider, model, key) is being changed; the Hub refuses to start model work meanwhile. */
    busy?: boolean;
  };
  /** The id of the task the Hub is running for the main agent (null when none). */
  taskId?: string | null;
  agent?: {
    mode: 'api'|'chatgpt-web';
    activeTaskId: string | null;
    active: TaskSummary | null;
    tasks: TaskSummary[];
  };
  tasks?: Task[];
  recentFiles?: any[];
  activity?: any[];
  auditLogs?: any[];
  terminalLogs?: any[];
  user?: {
    role?: string;
    name?: string;
  };
  browser?: {
    paired: boolean;
    connected: boolean;
    lastSeenAt?: string|null;
    extensionId?: string|null;
    pairedAt?: string|null;
    pairingAvailable?: boolean;
    companionPhase?: string;
    companionNote?: string;
    /** "Review before send": the global switch and the per-workspace overrides. */
    privacy?: { reviewBeforeSend: boolean; workspaces: { path: string; review: boolean }[] };
    /** The tool result held for the owner right now (null when nothing is held). */
    outboundReview?: OutboundReview | null;
  };
  studio?: {
    workspace: string;
    permissions?: {
      mode: PermissionMode;
      executionPolicy?: ExecutionPolicy;
      pending?: ApprovalRequest[];
      recent?: ApprovalRequest[];
      approvalTimeoutMs?: number;
      fullAccess?: boolean;
    };
    terminals?: TerminalState[];
    features?: string[];
    /** The group of read-only helpers: `running` while it works. */
    delegates?: { running?: boolean } | null;
  };
  plugins?: {
    count: number;
    active: number;
  };
  /** The owner's switch for AGENTS.md / CLAUDE.md (Settings → Dự án). */
  projectInstructions?: ProjectInstructionsSetting;
  /** The owner's agent options: the percent from which the history is compacted, and whether the Hub accepts the checks it ran (Settings → Dự án). */
  agentOptions?: AgentOptions;
  /** The update notice (Settings → Cập nhật and the strip under the header); null when the Hub has none. */
  update?: UpdateInfo | null;
  publicMode?: {
    enabled: boolean;
    execMode: string;
    ephemeralStorage?: boolean;
    storageNote?: string;
    workspaces?: { count: number; max?: number; items?: any[] };
    disabled?: string[];
  } | null;
  logs?: string[];
  [key: string]: any;
}

export interface TerminalState {
  id: string;
  command: string;
  status: 'running' | 'stopping' | 'stopped' | 'completed' | 'failed';
  exitCode: number | null;
  mode?: string;
  interactive?: boolean;
  logs?: { message: string; type?: string; seq?: number; at?: string }[];
}

export interface PlanItem {
  text: string;
  status: 'todo' | 'doing' | 'done' | 'blocked';
  evidence?: string;
}

export interface Plan {
  title: string;
  items: PlanItem[];
  // The plan model v2 of the Hub (P9 ac-10, docs/PLAN-MODE.md): the text exit_plan_mode proposed (or the owner's edit), one revision for the
  // checklist and the text, who wrote last, and which revision was approved when. An old plan file is revision 0, written by nobody.
  text: string;
  revision: number;
  updatedBy: 'agent' | 'user' | null;
  updatedAt: string | null;
  approvedAt: string | null;
  approvedRevision: number | null;
}

export interface TreeEntry {
  name: string;
  kind: 'file' | 'directory';
  path: string;
  size?: number;
}

export interface FileData {
  path: string;
  size: number;
  sha256: string;
  content: string;
}

export interface GitStatus {
  branch?: string;
  head?: string;
  dirty?: boolean;
  entries?: string[];
  partial?: boolean;
}

export interface Checkpoint {
  id: string;
  at: string;
  label: string;
  fileCount?: number;
  /** Files the checkpoint records as absent: the ones the call that made it was about to create. */
  absentCount?: number;
  partial?: boolean;
  /** True for a checkpoint of exactly the files a call named; false for a snapshot of the source files taken before a command. */
  targeted?: boolean;
  /** `undo` for the backup a restore makes before it changes files. */
  kind?: 'undo' | null;
  taskId?: string | null;
  limitations?: string[];
}

export interface GitReview {
  checkpointId: string;
  changes: {
    path: string;
    diff: string;
    currentSha: string;
  }[];
}

/** What `GET /api/studio/task-review` answers for a conversation (docs/REVIEW-API.md): every file it changed, as full texts, and what the answer cannot see. */
export interface TaskReviewAnswer {
  taskId: string;
  checkpoints: { total: number; targeted: number; broad: number };
  files: ReviewFile[];
  truncated: boolean;
  omitted: { protected: number };
  limitations: ReviewLimitation[];
}

export interface MarketplacePlugin {
  id: string;
  name: string;
  description: string;
  version: string;
  category: string;
  author: string;
  installed?: boolean;
  enabled?: boolean;
  skills?: string[];
}
