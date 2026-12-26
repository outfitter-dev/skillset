import {
  getProviderSchemaSnapshot,
  type ProviderSchemaSetEntry,
  type ProviderSchemaSetSummary,
  type ProviderSchemaTarget,
} from "./schema-snapshots";

export type ProviderHookEvidenceTarget = ProviderSchemaTarget;

/** Verified 2026-10-29: .json paths, inline event maps and mixed arrays merge with default hooks/hooks.json. */
export const CLAUDE_PLUGIN_HOOK_CONFIG_REFERENCE = "https://code.claude.com/docs/en/plugins-reference#hooks";

/** Verified 2026-10-29: an explicit hooks field replaces default hooks/hooks.json discovery. */
export const CURSOR_PLUGIN_HOOK_DISCOVERY_REFERENCE = "https://cursor.com/docs/reference/plugins#cursor-plugin-component-discovery";

export type ProviderHookEvidenceKind =
  | "docs-backed-overlay"
  | "schema-backed"
  | "deferred-explicit"
  | "unsupported";

export type ProviderHookMatcherKind =
  | "agent-type"
  | "compact-trigger"
  | "config-source"
  | "directory-add-source"
  | "file-name"
  | "ignored"
  | "instructions-load-reason"
  | "interrupt-source"
  | "mcp-server"
  | "model-name"
  | "none"
  | "notification-type"
  | "prompt-command"
  | "session-source"
  | "session-end-reason"
  | "setup-trigger"
  | "stop-failure-error"
  | "tool";

export type ProviderHookMatcherEvaluation =
  | "exact-list-or-regex"
  | "exact-values"
  | "file-watch-list"
  | "ignored"
  | "provider-native";

export interface ProviderHookFieldEvidence {
  readonly name: string;
  /** `null` when the provider documents the field without saying whether it is always present. */
  readonly required: boolean | null;
}

export interface ProviderHookHandlerEvidence {
  readonly fields: readonly string[];
  readonly skippedFields?: readonly string[];
  readonly type: string;
}

export interface ProviderHookEventEvidence {
  readonly canBlock: boolean;
  readonly evidenceKind: ProviderHookEvidenceKind;
  readonly handlerTypes: readonly string[];
  readonly inputFields: readonly ProviderHookFieldEvidence[];
  readonly matcherEvaluation: ProviderHookMatcherEvaluation;
  readonly matcherKind: ProviderHookMatcherKind;
  readonly matcherValues: readonly string[];
  readonly name: string;
  readonly outputFields: readonly string[];
  readonly providerRef: string;
  readonly rawOutputFields: readonly string[];
  readonly runtimeNotes: readonly string[];
  readonly unsupportedOutputFields: readonly string[];
}

export interface ProviderHookOutputLimitEvidence {
  readonly approximate: boolean;
  readonly field: "additionalContext" | "hook-output-string";
  readonly kind: "configured-example" | "default-spill-threshold" | "hard-cap";
  readonly source: string;
  readonly unit: "characters" | "tokens";
  readonly value: number;
  readonly verifiedAt: string;
}

export interface ProviderHookConfigEvidence {
  readonly handlerEnvelope: "flat" | "grouped";
  readonly groupFields: readonly string[];
  readonly handlerCommonFields: readonly string[];
  readonly rootFields: readonly string[];
}

export interface ProviderHookPluginRuntimeEvidence {
  /** Documented environment names for the installed plugin root, including aliases. */
  readonly rootEnvironment: readonly [string, ...string[]];
  readonly source: string;
  readonly verifiedAt: string;
}

export interface ProviderHookEvidence {
  readonly config: ProviderHookConfigEvidence;
  readonly events: readonly ProviderHookEventEvidence[];
  readonly evidenceKind: ProviderHookEvidenceKind;
  readonly handlerTypes: readonly ProviderHookHandlerEvidence[];
  readonly outputLimits: readonly ProviderHookOutputLimitEvidence[];
  readonly pluginRuntime: ProviderHookPluginRuntimeEvidence;
  readonly providerRef: string;
  readonly sources: readonly string[];
  readonly target: ProviderHookEvidenceTarget;
}

const CLAUDE_COMMON_INPUT_FIELDS = ["session_id", "transcript_path", "cwd", "hook_event_name"] as const;
const CLAUDE_STANDARD_OUTPUT_FIELDS = [
  "continue",
  "hookSpecificOutput",
  "stopReason",
  "suppressOutput",
  "systemMessage",
] as const;

const CLAUDE_TOOL_INPUT_FIELDS = ["tool_name", "tool_input"] as const;
const CLAUDE_TOOL_OUTPUT_FIELDS = ["decision", "permissionDecision", "permissionDecisionReason", "reason"] as const;
const CLAUDE_AGENT_INPUT_FIELDS = ["agent_id", "agent_type"] as const;

// CLI matchers, handler sets and decision control checked against
// https://code.claude.com/docs/en/hooks on 2026-12-12. The Agent SDK
// 0.3.337 input types confirm which event fields may be absent.
const CLAUDE_MODEL_SWITCH_FIELDS = [
  "from_model", "to_model", "requested_model", "source", "context_tokens",
  "prompt_cache_warm", "cache_ttl", "estimated_cache_write_usd", "pricing",
] as const;

const CLAUDE_ALL_HANDLER_EVENTS: ReadonlySet<string> = new Set([
  "PermissionDenied",
  "PermissionRequest",
  "PostToolBatch",
  "PostToolUse",
  "PostToolUseFailure",
  "PreToolUse",
  "Stop",
  "SubagentStop",
  "TaskCompleted",
  "TaskCreated",
  "TeammateIdle",
  "UserPromptExpansion",
  "UserPromptSubmit",
]);

const claudeHookEvidence = defineProviderHookEvidence({
  pluginRuntime: {
    rootEnvironment: ["CLAUDE_PLUGIN_ROOT"],
    source: "https://code.claude.com/docs/en/plugins-reference#where-each-variable-resolves",
    verifiedAt: "2026-10-29",
  },
  config: {
    handlerEnvelope: "grouped",
    groupFields: ["matcher", "hooks"],
    handlerCommonFields: ["type", "timeout", "statusMessage", "if"],
    rootFields: ["description", "hooks"],
  },
  events: [
    claudeEvent("ConfigChange", "config-source", ["user_settings", "project_settings", "local_settings", "policy_settings", "skills"], ["config"], true),
    claudeEvent("CwdChanged", "ignored", [], ["cwd"], false),
    claudeEvent("DirectoryAdded", "directory-add-source", ["slash_command", "register_repo_root"], [], false, {
      outputFields: ["systemMessage"],
      rawOutputFields: ["continue", "systemMessage"],
      requiredInputFields: ["directory", "source"],
      runtimeNotes: ["runs-in-background-after-add", "register-repo-root-output-is-debug-only"],
      unsupportedOutputFields: ["continue"],
    }),
    claudeEvent("Elicitation", "mcp-server", [], ["server_name", "request"], true),
    claudeEvent("ElicitationResult", "mcp-server", [], ["server_name", "response"], true),
    claudeEvent("FileChanged", "file-name", [], ["file_path"], false, { matcherEvaluation: "file-watch-list" }),
    claudeEvent("InstructionsLoaded", "instructions-load-reason", ["session_start", "nested_traversal", "path_glob_match", "include", "compact"], ["reason", "path"], false),
    claudeEvent("Interrupt", "interrupt-source", ["user", "session", "system"], ["via"], false, {
      outputFields: ["terminalSequence"],
      rawOutputFields: [...CLAUDE_STANDARD_OUTPUT_FIELDS, "terminalSequence"],
      requiredInputFields: ["source", "reason"],
      runtimeNotes: ["requires-claude-code-2.1.335", "exit-code-and-output-except-terminal-sequence-ignored"],
      unsupportedOutputFields: CLAUDE_STANDARD_OUTPUT_FIELDS,
    }),
    claudeEvent("MessageDisplay", "ignored", [], ["message"], false),
    claudeEvent("Notification", "notification-type", [
      "permission_prompt", "idle_prompt", "auth_success", "auth_storage_failure",
      "elicitation_dialog", "elicitation_url_dialog", "elicitation_complete", "elicitation_response",
      "agent_needs_input", "agent_completed", "quota_auto_resume_fired", "quota_auto_resume_stale",
      "quota_auto_resume_disabled", "plugin_notification",
    ], ["notification_type", "message"], false),
    claudeEvent("PermissionDenied", "tool", [], [...CLAUDE_TOOL_INPUT_FIELDS, "reason"], false, { outputFields: ["hookSpecificOutput", "retry"] }),
    claudeEvent("PermissionRequest", "tool", [], [...CLAUDE_TOOL_INPUT_FIELDS, "permission"], true, { outputFields: [...CLAUDE_STANDARD_OUTPUT_FIELDS, ...CLAUDE_TOOL_OUTPUT_FIELDS] }),
    claudeEvent("PostCompact", "compact-trigger", ["manual", "auto"], ["trigger"], false),
    claudeEvent("PostModelSwitch", "model-name", [], [], false, {
      outputFields: [...CLAUDE_STANDARD_OUTPUT_FIELDS, "additionalContext"],
      requiredInputFields: CLAUDE_MODEL_SWITCH_FIELDS,
      runtimeNotes: ["requires-claude-code-2.1.251", "matches-canonical-target-model", "includes-automatic-switches-and-resume", "plain-text-stdout-adds-context"],
    }),
    claudeEvent("PostToolBatch", "ignored", [], ["tool_results"], true),
    claudeEvent("PostToolUseFailure", "tool", [], [...CLAUDE_TOOL_INPUT_FIELDS, "error"], false, { outputFields: [...CLAUDE_STANDARD_OUTPUT_FIELDS, ...CLAUDE_TOOL_OUTPUT_FIELDS] }),
    claudeEvent("PreToolUse", "tool", [], CLAUDE_TOOL_INPUT_FIELDS, true, { outputFields: [...CLAUDE_STANDARD_OUTPUT_FIELDS, ...CLAUDE_TOOL_OUTPUT_FIELDS] }),
    claudeEvent("PostToolUse", "tool", [], [...CLAUDE_TOOL_INPUT_FIELDS, "tool_response"], false, { outputFields: [...CLAUDE_STANDARD_OUTPUT_FIELDS, ...CLAUDE_TOOL_OUTPUT_FIELDS] }),
    claudeEvent("PreCompact", "compact-trigger", ["manual", "auto"], ["trigger"], true),
    claudeEvent("PreModelSwitch", "model-name", [], [], true, {
      outputFields: [...CLAUDE_STANDARD_OUTPUT_FIELDS, ...CLAUDE_TOOL_OUTPUT_FIELDS],
      requiredInputFields: CLAUDE_MODEL_SWITCH_FIELDS,
      runtimeNotes: ["requires-claude-code-2.1.251", "matches-canonical-target-model", "requested-switches-only", "timeout-blocks-switch"],
    }),
    claudeEvent("PreSkillShellCommand", "tool", ["Bash", "PowerShell"], ["command_source"], true, {
      outputFields: [...CLAUDE_STANDARD_OUTPUT_FIELDS, ...CLAUDE_TOOL_OUTPUT_FIELDS, "updatedInput"],
      requiredInputFields: ["tool_name", "tool_input", "tool_use_id", "command_name", "invoked_by"],
      runtimeNotes: ["requires-claude-code-2.1.332", "can-block-but-cannot-approve-or-rewrite", "updated-input-treated-as-deny", "skill-local-hooks-may-miss-injected-commands"],
    }),
    claudeEvent("SessionEnd", "session-end-reason", ["clear", "resume", "logout", "prompt_input_exit", "other"], ["reason"], false),
    claudeEvent("SessionStart", "session-source", ["startup", "resume", "clear", "compact", "fork"], ["source"], false),
    claudeEvent("Setup", "setup-trigger", ["init", "maintenance"], ["trigger"], false),
    claudeEvent("Stop", "ignored", [], ["last_assistant_message", "stop_hook_active"], true),
    // CLI StopFailure docs are narrower than SDKAssistantMessageError: 529 maps to server_error, while overloaded and verification_required are not emitted matcher values.
    claudeEvent("StopFailure", "stop-failure-error", ["authentication_failed", "oauth_org_not_allowed", "account_on_hold", "billing_error", "rate_limit", "invalid_request", "model_not_found", "server_error", "unknown", "max_output_tokens", "cloud_credential_error"], ["error"], false, { outputFields: [], rawOutputFields: CLAUDE_STANDARD_OUTPUT_FIELDS, runtimeNotes: ["output-and-exit-code-ignored"], unsupportedOutputFields: CLAUDE_STANDARD_OUTPUT_FIELDS }),
    claudeEvent("SubagentStart", "agent-type", [], CLAUDE_AGENT_INPUT_FIELDS, false),
    claudeEvent("SubagentStop", "agent-type", [], [...CLAUDE_AGENT_INPUT_FIELDS, "last_assistant_message", "stop_hook_active"], true),
    claudeEvent("TaskCompleted", "ignored", [], ["task_id"], true),
    claudeEvent("TaskCreated", "ignored", [], ["task_id"], true),
    claudeEvent("TeammateIdle", "ignored", [], ["teammate_id"], true),
    claudeEvent("UserPromptExpansion", "prompt-command", [], ["command", "prompt"], true),
    claudeEvent("UserPromptSubmit", "ignored", [], ["prompt"], true),
    claudeEvent("WorktreeCreate", "ignored", [], ["path"], true, { runtimeNotes: ["any-nonzero-exit-blocks"] }),
    claudeEvent("WorktreeRemove", "ignored", [], ["path"], false),
  ],
  evidenceKind: "docs-backed-overlay",
  handlerTypes: [
    { type: "agent", fields: ["type", "agent", "prompt", "timeout", "statusMessage", "if"] },
    { type: "command", fields: ["type", "command", "args", "timeout", "statusMessage", "async", "if"] },
    { type: "http", fields: ["type", "url", "headers", "timeout", "statusMessage", "async", "if"] },
    { type: "mcp_tool", fields: ["type", "server", "tool", "input", "timeout", "statusMessage", "if"] },
    { type: "prompt", fields: ["type", "prompt", "timeout", "statusMessage", "if"] },
  ],
  outputLimits: [
    {
      approximate: false,
      field: "hook-output-string",
      kind: "hard-cap",
      source: "https://code.claude.com/docs/en/hooks",
      unit: "characters",
      value: 10_000,
      verifiedAt: "2026-09-16",
    },
  ],
  providerRef: "claude-hooks-overlay",
  sources: ["https://code.claude.com/docs/en/hooks"],
  target: "claude",
});

const CODEX_EVENT_FACTS = [
  codexFact("PreToolUse", "pre-tool-use", "tool", true),
  codexFact("PermissionRequest", "permission-request", "tool", true),
  codexFact("PostToolUse", "post-tool-use", "tool", false),
  codexFact("PreCompact", "pre-compact", "compact-trigger", true, { matcherValues: ["manual", "auto"] }),
  codexFact("PostCompact", "post-compact", "compact-trigger", false, { matcherValues: ["manual", "auto"] }),
  codexFact("SessionStart", "session-start", "session-source", false, { matcherValues: ["startup", "resume", "clear", "compact", "fork"] }),
  codexFact("SessionEnd", "session-end", "session-end-reason", false, { matcherValues: ["other"] }),
  codexFact("SubagentStart", "subagent-start", "agent-type", false),
  codexFact("SubagentStop", "subagent-stop", "agent-type", true),
  codexFact("UserPromptSubmit", "user-prompt-submit", "ignored", true),
  codexFact("Stop", "stop", "ignored", true),
  codexFact("Interrupt", "interrupt", "ignored", false),
  codexFact("PreModelRequest", "model-request", "ignored", false, {
    runtimeNotes: ["output-and-exit-code-ignored"],
    variantInputFields: ["hook_event_name"],
  }),
  codexFact("PostModelRequest", "model-request", "ignored", false, {
    runtimeNotes: ["output-and-exit-code-ignored"],
    variantInputFields: ["error", "hook_event_name", "response_id", "status", "token_usage"],
  }),
] as const;

const CODEX_SUPPORTED_OUTPUT_FIELDS_BY_EVENT: Readonly<Record<string, readonly string[]>> = {
  Interrupt: ["systemMessage"],
  PermissionRequest: ["hookSpecificOutput", "systemMessage"],
  PostCompact: ["continue", "stopReason", "systemMessage"],
  PostToolUse: ["continue", "decision", "hookSpecificOutput", "reason", "stopReason", "systemMessage"],
  PreCompact: ["continue", "stopReason", "systemMessage"],
  PreToolUse: ["decision", "hookSpecificOutput", "reason", "systemMessage"],
  SessionStart: ["continue", "hookSpecificOutput", "stopReason", "systemMessage"],
  Stop: ["continue", "decision", "reason", "stopReason", "systemMessage"],
  SubagentStart: ["hookSpecificOutput", "systemMessage"],
  SubagentStop: ["continue", "decision", "reason", "stopReason", "systemMessage"],
  UserPromptSubmit: ["continue", "decision", "hookSpecificOutput", "reason", "stopReason", "systemMessage"],
} as const;

const CODEX_HOOK_EVENT_SNAPSHOT = getProviderSchemaSnapshot("codex-hook-event-schemas");
const CODEX_HOOK_EVENT_ENTRIES = readProviderSchemaSetEntries(CODEX_HOOK_EVENT_SNAPSHOT?.summary);

// Every agent hook carries these; app lifecycle hooks (workspaceOpen) omit several.
const CURSOR_COMMON_INPUT_FIELDS = [
  "conversation_id",
  "cursor_version",
  "generation_id",
  "hook_event_name",
  "model",
  "transcript_path",
  "user_email",
  "workspace_roots",
] as const;
const CURSOR_OPTIONAL_COMMON_INPUT_FIELDS = ["model_id", "model_params"] as const;
/** Shown in the tool hooks' example payloads; the reference's input tables do not list them. */
const CURSOR_TOOL_INPUT_FIELDS = ["tool_name", "tool_input", "tool_use_id", "cwd"] as const;

const CURSOR_HOOK_EVENT_FACTS = [
  cursorFact("AfterAgentResponse", "ignored", false),
  cursorFact("AfterAgentThought", "ignored", false),
  cursorFact("AfterFileEdit", "file-name", false),
  cursorFact("AfterMCPExecution", "mcp-server", false, { runtimeNotes: ["not-available-in-cloud"] }),
  cursorFact("AfterShellExecution", "ignored", false, {
    inputFields: { required: ["command", "output", "duration", "sandbox"] },
  }),
  cursorFact("AfterTabFileEdit", "file-name", false, { runtimeNotes: ["ide-only"] }),
  cursorFact("BeforeMCPExecution", "mcp-server", true, { runtimeNotes: ["not-available-in-cloud"] }),
  cursorFact("BeforeReadFile", "file-name", true),
  cursorFact("BeforeShellExecution", "ignored", true, {
    inputFields: { unestablished: ["command", "cwd", "sandbox"] },
    outputFields: ["permission", "user_message", "agent_message"],
  }),
  cursorFact("BeforeSubmitPrompt", "ignored", true, {
    inputFields: { unestablished: ["prompt", "attachments"] },
    outputFields: ["continue", "user_message"],
  }),
  cursorFact("BeforeTabFileRead", "file-name", true, { runtimeNotes: ["ide-only"] }),
  cursorFact("PostCompact", "compact-trigger", false),
  cursorFact("PostToolUse", "tool", false, {
    inputFields: { required: ["tool_output", "duration"], unestablished: CURSOR_TOOL_INPUT_FIELDS },
    outputFields: ["updated_mcp_tool_output", "additional_context"],
  }),
  cursorFact("PostToolUseFailure", "tool", false, {
    inputFields: {
      required: ["error_message", "failure_type", "duration", "is_interrupt"],
      unestablished: CURSOR_TOOL_INPUT_FIELDS,
    },
    outputFields: ["additional_context"],
  }),
  cursorFact("PreCompact", "compact-trigger", true),
  cursorFact("PreToolUse", "tool", true, {
    inputFields: { unestablished: [...CURSOR_TOOL_INPUT_FIELDS, "agent_message"] },
    outputFields: ["permission", "user_message", "agent_message", "updated_input"],
  }),
  cursorFact("SessionEnd", "session-end-reason", false, {
    inputFields: {
      optional: ["error_message"],
      required: ["session_id", "reason", "duration_ms", "is_background_agent", "final_status"],
    },
    runtimeNotes: ["not-available-in-cloud"],
  }),
  cursorFact("SessionStart", "session-source", false, {
    inputFields: { optional: ["composer_mode"], required: ["session_id", "is_background_agent"] },
    outputFields: ["env", "additional_context"],
    runtimeNotes: ["not-available-in-cloud"],
    unsupportedOutputFields: ["continue", "user_message"],
  }),
  cursorFact("Stop", "ignored", true),
  cursorFact("SubagentStart", "agent-type", false, {
    inputFields: {
      optional: ["git_branch"],
      required: ["subagent_id", "subagent_type", "task", "parent_conversation_id", "tool_call_id", "subagent_model", "is_parallel_worker"],
    },
    outputFields: ["permission", "user_message"],
  }),
  cursorFact("SubagentStop", "agent-type", true, {
    inputFields: {
      required: [
        "subagent_type",
        "status",
        "task",
        "description",
        "summary",
        "duration_ms",
        "message_count",
        "tool_call_count",
        "loop_count",
        "modified_files",
        "agent_transcript_path",
      ],
    },
    outputFields: ["followup_message"],
  }),
  cursorFact("WorkspaceOpen", "ignored", false, { runtimeNotes: ["ide-only"] }),
] as const;

// Codex 0.175.0 distinguishes handler options from event payload schemas.
const CODEX_COMMON_HANDLER_FIELDS = ["type", "timeout", "statusMessage", "onFailure", "additionalContextLimit"] as const;

const codexHookEvidence = defineProviderHookEvidence({
  pluginRuntime: {
    rootEnvironment: ["PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT"],
    source: "https://developers.openai.com/plugins/build/plugins#bundled-mcp-servers-and-lifecycle-hooks",
    verifiedAt: "2026-10-29",
  },
  config: {
    handlerEnvelope: "grouped",
    groupFields: ["matcher", "hooks"],
    handlerCommonFields: CODEX_COMMON_HANDLER_FIELDS,
    rootFields: ["hooks"],
  },
  events: CODEX_EVENT_FACTS.map(codexEvent),
  evidenceKind: "schema-backed",
  handlerTypes: [
    { type: "command", fields: [...CODEX_COMMON_HANDLER_FIELDS, "command", "commandWindows", "command_windows", "async"] },
    { type: "mcp_tool", fields: [...CODEX_COMMON_HANDLER_FIELDS, "server", "tool", "input"] },
  ],
  outputLimits: [
    {
      approximate: true,
      field: "additionalContext",
      kind: "default-spill-threshold",
      source: "https://developers.openai.com/codex/hooks",
      unit: "tokens",
      value: 2_500,
      verifiedAt: "2026-09-16",
    },
    {
      approximate: false,
      field: "additionalContext",
      kind: "configured-example",
      source: "https://developers.openai.com/codex/hooks",
      unit: "tokens",
      value: 5_000,
      verifiedAt: "2026-09-16",
    },
  ],
  providerRef: "codex-hooks-schema",
  sources: [
    "https://developers.openai.com/codex/hooks",
    "https://json.schemastore.org/codex-hooks.json",
    "https://github.com/openai/codex/blob/e238de1bcd1053af0d24da373a37391f5dd4df63/codex-rs/protocol/src/hooks.rs#L143-L234",
    "https://github.com/openai/codex/blob/e238de1bcd1053af0d24da373a37391f5dd4df63/codex-rs/hooks/src/engine/discovery.rs#L621-L805",
    "https://github.com/openai/codex/blob/e238de1bcd1053af0d24da373a37391f5dd4df63/codex-rs/hooks/src/engine/discovery.rs#L949-L1005",
    "https://raw.githubusercontent.com/openai/codex/main/codex-rs/hooks/schema/generated/",
  ],
  target: "codex",
});

const cursorHookEvidence = defineProviderHookEvidence({
  pluginRuntime: {
    rootEnvironment: ["CURSOR_PLUGIN_ROOT"],
    source: "https://cursor.com/docs/hooks#environment-variables",
    verifiedAt: "2026-10-29",
  },
  config: {
    handlerEnvelope: "flat",
    groupFields: [],
    handlerCommonFields: ["type", "timeout", "loop_limit", "failClosed", "matcher"],
    rootFields: ["version", "hooks"],
  },
  events: CURSOR_HOOK_EVENT_FACTS.map(cursorEvent),
  evidenceKind: "docs-backed-overlay",
  handlerTypes: [
    { type: "command", fields: ["type", "command", "timeout", "loop_limit", "failClosed", "matcher"] },
    { type: "prompt", fields: ["type", "prompt", "timeout", "loop_limit", "failClosed", "matcher", "model"] },
  ],
  outputLimits: [],
  providerRef: "cursor-hooks-docs",
  sources: [
    "https://cursor.com/docs/hooks",
    "https://cursor.com/docs/reference/third-party-hooks",
    "https://github.com/cursor/plugins/blob/e87eaecc7bd3a06160035b5bc1a76d8cd695273a/ralph-loop/hooks/hooks.json",
  ],
  target: "cursor",
});

const providerHookEvidence = {
  claude: claudeHookEvidence,
  codex: codexHookEvidence,
  cursor: cursorHookEvidence,
} as const satisfies Readonly<Record<ProviderHookEvidenceTarget, ProviderHookEvidence>>;

export function listProviderHookEvidence(): readonly ProviderHookEvidence[] {
  return [providerHookEvidence.claude, providerHookEvidence.codex, providerHookEvidence.cursor];
}

export function getProviderHookEvidence(target: ProviderHookEvidenceTarget): ProviderHookEvidence {
  return providerHookEvidence[target];
}

function defineProviderHookEvidence(evidence: ProviderHookEvidence): ProviderHookEvidence {
  return {
    ...evidence,
    events: [...evidence.events].sort((left, right) => left.name.localeCompare(right.name)),
    handlerTypes: [...evidence.handlerTypes].sort((left, right) => left.type.localeCompare(right.type)),
    outputLimits: [...evidence.outputLimits],
  };
}

function claudeEvent(
  name: string,
  matcherKind: ProviderHookMatcherKind,
  matcherValues: readonly string[],
  inputFields: readonly string[],
  canBlock: boolean,
  options: {
    readonly matcherEvaluation?: ProviderHookMatcherEvaluation;
    readonly outputFields?: readonly string[];
    readonly rawOutputFields?: readonly string[];
    readonly requiredInputFields?: readonly string[];
    readonly runtimeNotes?: readonly string[];
    readonly unsupportedOutputFields?: readonly string[];
  } = {}
): ProviderHookEventEvidence {
  const matcherEvaluation = options.matcherEvaluation ?? (matcherKind === "ignored" ? "ignored" : matcherValues.length > 0 ? "exact-values" : "exact-list-or-regex");
  const outputFields = uniqueSorted(options.outputFields ?? CLAUDE_STANDARD_OUTPUT_FIELDS);
  const rawOutputFields = uniqueSorted(options.rawOutputFields ?? outputFields);
  const unsupportedOutputFields = uniqueSorted(options.unsupportedOutputFields ?? []);
  const required = [...CLAUDE_COMMON_INPUT_FIELDS, ...(options.requiredInputFields ?? [])];
  return {
    canBlock,
    evidenceKind: "docs-backed-overlay",
    handlerTypes: claudeHandlerTypesForEvent(name),
    inputFields: fields([...required, ...inputFields], required),
    matcherEvaluation,
    matcherKind,
    matcherValues,
    name,
    outputFields,
    providerRef: "claude-hooks-overlay",
    rawOutputFields,
    runtimeNotes: options.runtimeNotes ?? [],
    unsupportedOutputFields,
  };
}

function claudeHandlerTypesForEvent(event: string): readonly string[] {
  if (CLAUDE_ALL_HANDLER_EVENTS.has(event)) return ["agent", "command", "http", "mcp_tool", "prompt"];
  if (event === "SessionStart" || event === "Setup") return ["command", "mcp_tool"];
  return ["command", "http", "mcp_tool"];
}

function codexFact(
  name: string,
  schemaPrefix: string,
  matcherKind: ProviderHookMatcherKind,
  canBlock: boolean,
  options: {
    readonly matcherValues?: readonly string[];
    readonly runtimeNotes?: readonly string[];
    /** Required fields the schema declares in this event's `oneOf` branch, which the snapshot summary does not carry. */
    readonly variantInputFields?: readonly string[];
  } = {}
): {
  readonly canBlock: boolean;
  readonly matcherKind: ProviderHookMatcherKind;
  readonly matcherValues: readonly string[];
  readonly name: string;
  readonly runtimeNotes: readonly string[];
  readonly schemaPrefix: string;
  readonly variantInputFields: readonly string[];
} {
  return {
    canBlock,
    matcherKind,
    matcherValues: options.matcherValues ?? [],
    name,
    runtimeNotes: options.runtimeNotes ?? [],
    schemaPrefix,
    variantInputFields: options.variantInputFields ?? [],
  };
}

function codexEvent(fact: (typeof CODEX_EVENT_FACTS)[number]): ProviderHookEventEvidence {
  const input = codexSchemaEntry(`${fact.schemaPrefix}.command.input`);
  const output = codexSchemaEntry(`${fact.schemaPrefix}.command.output`);
  const rawOutputFields = uniqueSorted(output?.properties ?? []);
  const outputFields = supportedCodexOutputFields(fact.name, rawOutputFields);
  const unsupportedOutputFields = rawOutputFields.filter((field) => !outputFields.includes(field));
  const matcherEvaluation = fact.matcherKind === "ignored" ? "ignored" : fact.matcherValues.length > 0 ? "exact-values" : "provider-native";
  const runtimeNotes = [
    ...fact.runtimeNotes,
    ...(matcherEvaluation === "provider-native" ? ["matcher-values-provider-native"] : []),
    ...(fact.name === "PermissionRequest" ? ["command-event-schema-only"] : []),
    ...(fact.name === "SessionEnd" ? ["mcp-tool-handlers-skipped", "async-command-runs-synchronously"] : []),
  ];
  return {
    canBlock: fact.canBlock,
    evidenceKind: "schema-backed",
    handlerTypes: fact.name === "SessionEnd" ? ["command"] : ["command", "mcp_tool"],
    inputFields: input === undefined
      ? []
      : fields([...input.properties, ...fact.variantInputFields], [...input.required, ...fact.variantInputFields]),
    matcherEvaluation,
    matcherKind: fact.matcherKind,
    matcherValues: fact.matcherValues,
    name: fact.name,
    outputFields,
    providerRef: "codex-hook-event-schemas",
    rawOutputFields,
    runtimeNotes,
    unsupportedOutputFields,
  };
}

function supportedCodexOutputFields(event: string, rawOutputFields: readonly string[]): readonly string[] {
  const supported = CODEX_SUPPORTED_OUTPUT_FIELDS_BY_EVENT[event] ?? [];
  return uniqueSorted(supported.filter((field) => rawOutputFields.includes(field)));
}

function codexSchemaEntry(title: string): ProviderSchemaSetEntry | undefined {
  return CODEX_HOOK_EVENT_ENTRIES.find((entry) => entry.title === title);
}

export function getCodexHookSchemaSummaries(event: string): {
  readonly input: ProviderSchemaSetEntry | undefined;
  readonly output: ProviderSchemaSetEntry | undefined;
} {
  const fact = CODEX_EVENT_FACTS.find(({ name }) => name === event);
  return {
    input: fact && pinnedCodexHookSchema(`${fact.schemaPrefix}.command.input`),
    output: fact && pinnedCodexHookSchema(`${fact.schemaPrefix}.command.output`),
  };
}

function pinnedCodexHookSchema(title: string): ProviderSchemaSetEntry | undefined {
  const summary = codexSchemaEntry(title);
  if (summary === undefined) return undefined;
  // This revision reproduces the recorded schema bytes.
  const revision = "6056f5980426da1a38a57067a34f2115b4ac249a";
  return { ...summary, url: summary.url.replace("/main/", `/${revision}/`) };
}

function cursorFact(
  name: string,
  matcherKind: ProviderHookMatcherKind,
  canBlock: boolean,
  options: {
    /**
     * Event-specific input fields; the common agent-hook fields are added. Omit when not inventoried.
     * The Cursor reference lists fields in tables and marks the ones that may be absent "(optional)";
     * fields shown only in an example payload have no established requiredness.
     */
    readonly inputFields?: CursorInputFields;
    readonly matcherValues?: readonly string[];
    readonly outputFields?: readonly string[];
    readonly runtimeNotes?: readonly string[];
    readonly unsupportedOutputFields?: readonly string[];
  } = {}
): {
  readonly canBlock: boolean;
  readonly inputFields: readonly ProviderHookFieldEvidence[];
  readonly matcherKind: ProviderHookMatcherKind;
  readonly matcherValues: readonly string[];
  readonly name: string;
  readonly outputFields: readonly string[];
  readonly runtimeNotes: readonly string[];
  readonly unsupportedOutputFields: readonly string[];
} {
  const inputFields =
    options.inputFields === undefined
      ? []
      : cursorInputFields({
          optional: [...CURSOR_OPTIONAL_COMMON_INPUT_FIELDS, ...(options.inputFields.optional ?? [])],
          required: [...CURSOR_COMMON_INPUT_FIELDS, ...(options.inputFields.required ?? [])],
          unestablished: options.inputFields.unestablished ?? [],
        });
  return {
    canBlock,
    inputFields,
    matcherKind,
    matcherValues: options.matcherValues ?? [],
    name,
    outputFields: uniqueSorted(options.outputFields ?? []),
    runtimeNotes: options.runtimeNotes ?? [],
    unsupportedOutputFields: uniqueSorted(options.unsupportedOutputFields ?? []),
  };
}

function cursorEvent(fact: (typeof CURSOR_HOOK_EVENT_FACTS)[number]): ProviderHookEventEvidence {
  const matcherEvaluation = fact.matcherKind === "ignored" ? "ignored" : fact.matcherValues.length > 0 ? "exact-values" : "provider-native";
  const handlerTypes =
    fact.name === "WorkspaceOpen" || fact.name === "BeforeTabFileRead" || fact.name === "AfterTabFileEdit"
      ? ["command"]
      : ["command", "prompt"];
  return {
    canBlock: fact.canBlock,
    evidenceKind: "docs-backed-overlay",
    handlerTypes,
    inputFields: fact.inputFields,
    matcherEvaluation,
    matcherKind: fact.matcherKind,
    matcherValues: fact.matcherValues,
    name: fact.name,
    outputFields: fact.outputFields,
    providerRef: "cursor-hooks-docs",
    rawOutputFields: uniqueSorted([...fact.outputFields, ...fact.unsupportedOutputFields]),
    runtimeNotes: [
      ...fact.runtimeNotes,
      "native-event-names-are-lower-camel",
      ...(handlerTypes.includes("prompt") ? ["prompt-handlers-unavailable-in-cloud"] : []),
      ...(matcherEvaluation === "provider-native" ? ["matcher-values-provider-native"] : []),
    ],
    unsupportedOutputFields: fact.unsupportedOutputFields,
  };
}

interface CursorInputFields {
  readonly optional?: readonly string[];
  readonly required?: readonly string[];
  readonly unestablished?: readonly string[];
}

function cursorInputFields(input: Required<CursorInputFields>): readonly ProviderHookFieldEvidence[] {
  const byName = new Map<string, boolean | null>();
  for (const name of input.unestablished) byName.set(name, null);
  for (const name of input.optional) byName.set(name, false);
  for (const name of input.required) byName.set(name, true);
  return [...byName.keys()].sort().map((name) => ({ name, required: byName.get(name) ?? null }));
}

function fields(names: readonly string[], required: readonly string[]): readonly ProviderHookFieldEvidence[] {
  const requiredSet = new Set(required);
  return uniqueSorted(names).map((name) => ({ name, required: requiredSet.has(name) }));
}

function uniqueSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort();
}

function readProviderSchemaSetEntries(value: unknown): readonly ProviderSchemaSetEntry[] {
  if (!isSchemaSetSummary(value)) return [];
  const entries = Array.isArray(value.entries) ? value.entries : [];
  return entries.filter(isProviderSchemaSetEntry).map((entry) => ({
    contentHash: entry.contentHash,
    name: entry.name,
    properties: [...entry.properties],
    required: [...entry.required],
    title: entry.title,
    url: entry.url,
  }));
}

function isSchemaSetSummary(value: unknown): value is ProviderSchemaSetSummary {
  return value !== null && typeof value === "object" && "schemaCount" in value && "entries" in value;
}

function isProviderSchemaSetEntry(value: unknown): value is ProviderSchemaSetEntry {
  return value !== null &&
    typeof value === "object" &&
    "contentHash" in value &&
    typeof value.contentHash === "string" &&
    "name" in value &&
    typeof value.name === "string" &&
    "properties" in value &&
    Array.isArray(value.properties) &&
    value.properties.every((item) => typeof item === "string") &&
    "required" in value &&
    Array.isArray(value.required) &&
    value.required.every((item) => typeof item === "string") &&
    "title" in value &&
    typeof value.title === "string" &&
    "url" in value &&
    typeof value.url === "string";
}
