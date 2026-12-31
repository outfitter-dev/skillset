import { importCapabilityAssessmentSchema } from "./import-capability-assessment";
import { importNormalizationSchema } from "./import-normalization";
import { MIGRATION_LOCATION_PATTERN, migrationStateSchema } from "./migration-state-contract";
export { MIGRATION_STATE_SCHEMA_VERSION, MIGRATION_FLAG_STATES, MIGRATION_FLAG_SEVERITIES, MIGRATION_FLAG_DISPOSITIONS, MIGRATION_MARKER_LABELS } from "./migration-state-contract";
import { sortSchemaRecord } from "./json";
import { lintPackageSchema, lintPolicySchema } from "./lint-schema";
import { RETIRED_RULE_IMPORT_KIND } from "./retired-vocabulary";
import type { SchemaJsonRecord, SkillsetSchemaContract } from "./types";
import {
  ADAPTIVE_HOOK_SCRIPT_PREFIX_PATTERN,
  ADAPTIVE_HOOK_UNSAFE_RELATIVE_PATH_PATTERN,
  PROVIDER_NATIVE_REFERENCE_NAME_PATTERN,
  REPORT_REPOSITORY_IDENTITY_PATTERN,
  REPORT_WORKSPACE_NAME_PATTERN,
  MCP_COMMIT_PATTERN,
  SEMVER_PATTERN,
  SOURCE_PRESENTATION_FIELD_TYPES,
  WORKSPACE_ID_MAX_LENGTH,
  WORKSPACE_ID_PATTERN,
} from "./value-contracts";

export const SKILLSET_SCHEMA_VERSION = "0.1.0";
export const SKILLSET_SCHEMA_URI_BASE =
  "https://raw.githubusercontent.com/outfitter-dev/skillset/main/docs/reference/schemas";
export const CLI_RESULT_SCHEMA_VERSION = "skillset.cli.result@1";
export const CLI_EVENT_SCHEMA_VERSION = "skillset.cli.event@1";
export const REPORT_SCHEMA_VERSION = "skillset.report@1";
/** Maximum decisions a new adoption may retain in either coalescing report list. Each decision is independently bounded by the report contract, so this also places a finite upper bound on each new list without invalidating legacy receipts. */
export const REPORT_COALESCING_DECISION_LIMIT = 200;
export const REPORT_KINDS = [
  "operation",
  "adoption",
  "import",
  "external-fixture",
] as const;
export const RENDERED_METADATA_SCHEMA_KEY = "skillset.schema";
export const RENDERED_METADATA_SCHEMA_VERSION = "1";
export const RETIRED_RENDERED_SKILL_METADATA_KEYS = ["generated"] as const;
export const RENDERED_SKILL_METADATA_RESERVED_KEYS = [
  ...RETIRED_RENDERED_SKILL_METADATA_KEYS,
  "version",
  RENDERED_METADATA_SCHEMA_KEY,
] as const;

export const DEFAULT_SURFACES = [
  "agents",
  "plugins",
  "rules",
  "skills",
] as const;
export type DefaultSurface = (typeof DEFAULT_SURFACES)[number];

export const TARGET_NAMES = ["claude", "codex", "cursor"] as const;
export const ALLOWED_TOOLS_TARGET_KEYS = [...TARGET_NAMES, "agents"] as const;
export const REPORT_EXTERNAL_FIXTURE_PHASES = [
  "acquire",
  "init",
  "import",
  "lint",
  "build",
  "purity",
  "compare",
] as const;
// Receipts recorded before ADR-0039 name rule candidates with the retired import kind.
export const REPORT_RELATIVE_ID_PATTERN =
  `^(?!/)(?!.*//)(?!.*(?:^|/)\\.(?:/|$))(?!.*(?:^|/)\\.\\.(?:/|$))(?!.*(?:^|/)\\.git(?:/|$))(?:(?:plugin:\\.)|(?:(?:${RETIRED_RULE_IMPORT_KIND}|plugin|plugins|rules|skills):(?!(?:\\.|\\.git)(?:/|$))(?:[A-Za-z0-9]|\\.[A-Za-z0-9_])[A-Za-z0-9._/-]*)|(?:skill:[a-z0-9][a-z0-9._-]*)|(?:[A-Za-z0-9.][A-Za-z0-9._/-]*))$`;
/**
 * A workspace-relative file path retained in a report. Unlike report ids it
 * admits ordinary filename characters such as spaces, but still rejects
 * absolute, drive-qualified, backslash, empty, dot, dot-dot, `.git`, and
 * control-character segments.
 */
export const REPORT_RELATIVE_PATH_PATTERN =
  "^(?!/)(?![A-Za-z]:)(?!.*\\\\)(?!.*//)(?!.*(?:^|/)\\.{1,2}(?:/|$))(?!.*(?:^|/)\\.git(?:/|$))[^\\u0000-\\u001f\\u007f/]+(?:/[^\\u0000-\\u001f\\u007f/]+)*$";
export const DEFAULT_TARGET_NAMES = TARGET_NAMES;
export const COMPILE_BUILD_MODES = ["all", "updated"] as const;
export const SESSION_START_HOOK_MODES = ["auto", "off", "on"] as const;
export const UNSUPPORTED_DESTINATION_POLICIES = [
  "error",
  "warn",
  "skip",
  "force",
] as const;
export const INSTRUCTION_FRONT_PAGE_DESTINATIONS = [
  "claude-dir",
  "repo-root",
] as const;
export const PACKAGE_OUTPUT_PATH_PATTERN =
  "^(?:\\.|(?!/)(?![A-Za-z]:)(?!.*\\\\)(?!.*//)(?!.*(?:^|/)\\.{1,2}(?:/|$))(?!.*\\{\\{)(?!.*\\$PROJECT_ROOT)(?!.*\\[name\\].*\\[name\\])[^/]+(?:/[^/]+)*/?)$";
/** Plugin segments admit only Core's slug plugin ids (`^[a-z0-9][a-z0-9-]*$`), so a `.` always ends the segment. */
export const SOURCE_UNIT_SELECTOR_PATTERN =
  "^(?:config:root|skill:[a-z0-9][a-z0-9._-]*|plugin:[a-z0-9][a-z0-9-]*|(?:agent|rule):[A-Za-z0-9][A-Za-z0-9._/-]*|plugin\\.[a-z0-9][a-z0-9-]*\\.(?:config:root|(?:skill|feature|companion):[A-Za-z0-9][A-Za-z0-9._/-]*))$";
export const ROOT_DRAFT_SELECTOR_PATTERN =
  "^(?:skill:[a-z0-9][a-z0-9._-]*|plugin\\.[a-z0-9][a-z0-9-]*\\.skill:[a-z0-9][a-z0-9._-]*)$";
export const PLUGIN_DRAFT_SELECTOR_PATTERN =
  "^skill:[a-z0-9][a-z0-9._-]*$";
export const DISTRIBUTION_SOURCE_SELECTOR_PATTERN =
  "^(?:plugins|(?:plugin|skill):[a-z0-9][a-z0-9-]*)$";
export const CODEX_MARKETPLACE_SOURCE_KINDS = [
  "git-subdir",
  "local",
  "npm",
  "url",
] as const;
export const CODEX_MARKETPLACE_INSTALLATION_POLICIES = [
  "AVAILABLE",
  "INSTALLED_BY_DEFAULT",
  "NOT_AVAILABLE",
] as const;
export const CODEX_MARKETPLACE_AUTHENTICATION_POLICIES = [
  "ON_INSTALL",
  "ON_USE",
] as const;
export const CODEX_MARKETPLACE_PRODUCTS = ["atlas", "chatgpt", "codex"] as const;
export const CODEX_MARKETPLACE_PRODUCT_INPUTS = [
  ...CODEX_MARKETPLACE_PRODUCTS,
  "ATLAS",
  "CHATGPT",
  "CODEX",
] as const;
export const CODEX_MARKETPLACE_INTERFACE_KEYS = [
  "brandColor",
  "capabilities",
  "category",
  "composerIcon",
  "defaultPrompt",
  "developerName",
  "displayName",
  "logo",
  "logoDark",
  "longDescription",
  "privacyPolicyUrl",
  "screenshots",
  "shortDescription",
  "termsOfServiceUrl",
  "websiteUrl",
] as const;
export const SOURCE_LICENSE_IDS = [
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MIT",
  "MPL-2.0",
] as const;
export const SOURCE_LICENSE_NONE = "none";

const SHARED_CONFIG_KEYS = [
  "changes",
  ...TARGET_NAMES,
  "defaults",
  "dependencies",
  "skillset",
  "supports",
] as const;

/** Allowed keys in a root `skillset.yaml` that combines workspace and source metadata. */
export const SINGLE_FILE_ROOT_CONFIG_KEYS = [
  ...SHARED_CONFIG_KEYS,
  "compile",
  "drafts",
  "distributions",
  "internal_marker",
  "marketplaces",
  "plugins",
  "workspace",
] as const;

/** Allowed keys in split-layout `.skillset/config.yaml`. */
export const SPLIT_WORKSPACE_CONFIG_KEYS = [
  "changes",
  ...TARGET_NAMES,
  "compile",
  "defaults",
  "dependencies",
  "distributions",
  "marketplaces",
  "workspace",
] as const;

/** Allowed keys in a split-layout root `.skillset/skillset.yaml` manifest. */
export const ROOT_SOURCE_MANIFEST_KEYS = [
  "dependencies",
  "skillset",
  "supports",
] as const;

/** Allowed keys in a plugin `skillset.yaml` manifest. */
export const PLUGIN_CONFIG_KEYS = [
  ...SHARED_CONFIG_KEYS,
  "bin",
  "drafts",
  "hooks",
  "mcp",
] as const;

export const SOURCE_METADATA_KEYS = [
  "author",
  "category",
  "description",
  "homepage",
  "keywords",
  "license",
  "listing",
  "manifest",
  "marketplace",
  "name",
  "origin",
  "owner",
  "outputs",
  "presentation",
  "preprocess",
  "repository",
  "schema",
  "strict",
  "summary",
  "title",
  "unresolved_frontmatter",
  "version",
] as const;

/** Skills declare identity at the top level; workspace/plugin metadata retains these fields. */
export const SKILL_TOP_LEVEL_IDENTITY_FIELDS = ["name", "version"] as const;

export const SOURCE_LISTING_KEYS = [
  "capabilities",
  "category",
  "color",
  "composer_icon",
  "default_prompt",
  "description",
  "display_name",
  "keywords",
  "logo",
  "logo_dark",
  "privacy_policy_url",
  "screenshots",
  "summary",
  "terms_of_service_url",
  "website_url",
] as const;

/**
 * Portable `skillset.manifest` keys Skillset understands.
 *
 * `name`, `displayName`, and `logo` have plugin-manifest destinations;
 * `category` and `tags` have none and are reported as omitted meaning. The
 * block stays open to additional keys because workspaces carry portable
 * manifest material Skillset does not consume, so this list is the validated
 * vocabulary rather than a closed key set.
 */
export const SOURCE_PORTABLE_MANIFEST_KEYS = [
  "category",
  "displayName",
  "logo",
  "name",
  "tags",
] as const;

export const COMMON_FRONTMATTER_KEYS = [
  "allowed_tools",
  "bin",
  ...TARGET_NAMES,
  "compatibility",
  "dependencies",
  "description",
  "dialect",
  "hooks",
  "implicit_invocation",
  "mcp",
  "metadata",
  "model",
  "name",
  "resources",
  "schema",
  "skillset",
  "summary",
  "supports",
  "title",
  "tools",
  "version",
] as const;

export const AGENT_FRONTMATTER_KEYS = [
  ...TARGET_NAMES,
  "description",
  "hooks",
  "initialPrompt",
  "metadata",
  "model",
  "name",
  "skillset",
  "skills",
  "supports",
] as const;

export const RULE_FRONTMATTER_KEYS = [
  ...TARGET_NAMES,
  "dialect",
  "metadata",
  "name",
  "skillset",
  "supports",
] as const;

export const WORKSPACE_KEYS = ["cacheKey", "nativeAgents"] as const;

function strictObjectSchema(
  properties: Record<string, SchemaJsonRecord>
): SchemaJsonRecord {
  return {
    additionalProperties: false,
    properties,
    type: "object",
  };
}

function requiredObjectSchema(
  properties: Record<string, SchemaJsonRecord>,
  required: readonly string[]
): SchemaJsonRecord {
  return { ...strictObjectSchema(properties), required: [...required] };
}

function semverStringSchema(): SchemaJsonRecord {
  return { pattern: SEMVER_PATTERN, type: "string" };
}

export const workspaceConfigContract = contract(
  "workspace-config",
  "Workspace Config",
  "Skillset workspace configuration.",
  {
    additionalProperties: false,
    properties: {
      changes: {
        type: "object",
        additionalProperties: true,
        properties: {
          reason: {
            type: "object",
            additionalProperties: true,
            properties: { minLength: { type: "integer", minimum: 1 } },
          },
        },
      },
      claude: workspaceTargetOverrideSchema(),
      codex: workspaceTargetOverrideSchema(),
      cursor: workspaceTargetOverrideSchema(),
      compile: strictObjectSchema({
        build: enumSchema(COMPILE_BUILD_MODES),
        features: strictObjectSchema({
          promptArguments: { type: "boolean" },
        }),
        mcp: requiredObjectSchema({
          commit: { pattern: MCP_COMMIT_PATTERN, type: "string" },
          version: semverStringSchema(),
        }, ["commit", "version"]),
        skillset: strictObjectSchema({
          metadata: { type: "boolean" },
        }),
        instruction_front_page: enumSchema(INSTRUCTION_FRONT_PAGE_DESTINATIONS),
        session_start_hook: enumSchema(SESSION_START_HOOK_MODES),
        targets: arraySchema(enumSchema(TARGET_NAMES), {
          uniqueItems: true,
        }),
        unsupportedDestination: enumSchema(UNSUPPORTED_DESTINATION_POLICIES),
      }),
      defaults: targetDefaultsSchema(),
      dependencies: dependenciesSchema(),
      drafts: draftSelectorsSchema(ROOT_DRAFT_SELECTOR_PATTERN),
      distributions: { type: "object" },
      internal_marker: { type: "boolean" },
      marketplaces: marketplaceCatalogsSchema(),
      plugins: workspacePluginsSchema(),
      skillset: sourceMetadataSchema(),
      supports: supportsSchema(),
      workspace: strictObjectSchema({
        nativeAgents: { const: true, type: "boolean" },
        cacheKey: {
          maxLength: WORKSPACE_ID_MAX_LENGTH,
          pattern: WORKSPACE_ID_PATTERN,
          type: "string",
        },
      }),
    },
    type: "object",
  }
);

export const pluginConfigContract = contract(
  "plugin-config",
  "Plugin Config",
  "Skillset plugin configuration.",
  {
    additionalProperties: false,
    properties: {
      bin: targetOverrideSchema(),
      changes: { type: "object" },
      ...Object.fromEntries(
        TARGET_NAMES.map((target) => [target, pluginTargetOverrideSchema(target)])
      ),
      defaults: targetDefaultsSchema(),
      dependencies: dependenciesSchema(),
      drafts: draftSelectorsSchema(PLUGIN_DRAFT_SELECTOR_PATTERN),
      hooks: hookAttachmentSchema(),
      mcp: targetOverrideSchema(),
      skillset: sourceMetadataSchema(),
      supports: supportsSchema(),
    },
    type: "object",
  }
);

export const sourceMetadataContract = contract(
  "source-metadata",
  "Source Metadata",
  "Shared source metadata for workspaces, plugins, and generated attribution.",
  sourceMetadataSchema()
);

export const skillFrontmatterContract = contract(
  "skill-frontmatter",
  "Skill Frontmatter",
  "Adaptive Skillset skill frontmatter.",
  {
    additionalProperties: true,
    properties: {
      allowed_tools: allowedToolsSchema(),
      bin: targetFeatureSchema(),
      claude: targetOverrideSchema(),
      compatibility: { maxLength: 500, minLength: 1, type: "string" },
      codex: targetOverrideSchema(),
      cursor: targetOverrideSchema(),
      dependencies: dependenciesSchema(),
      description: nonEmptyStringSchema(),
      dialect: { enum: ["claude"], type: "string" },
      implicit_invocation: implicitInvocationSchema(),
      hooks: hookAttachmentSchema(),
      mcp: targetFeatureSchema(),
      metadata: skillMetadataSchema(),
      model: nonEmptyStringSchema(),
      name: nonEmptyStringSchema(),
      resources: resourceDeclarationSchema(),
      schema: {
        anyOf: [nonEmptyStringSchema(), { minimum: 1, type: "integer" }],
      },
      skillset: skillSourceMetadataSchema(),
      summary: nonEmptyStringSchema(),
      supports: supportsSchema(),
      title: nonEmptyStringSchema(),
      tools: toolsPolicySchema(),
      version: semverStringSchema(),
    },
    type: "object",
  }
);

export const agentFrontmatterContract = contract(
  "agent-frontmatter",
  "Agent Frontmatter",
  "Adaptive Skillset agent frontmatter.",
  {
    additionalProperties: false,
    properties: {
      claude: agentTargetOverrideSchema(),
      codex: agentTargetOverrideSchema(),
      cursor: agentTargetOverrideSchema(),
      description: nonEmptyStringSchema(),
      hooks: hookAttachmentSchema(),
      initialPrompt: nonEmptyStringSchema(),
      metadata: providerMetadataSchema(),
      model: nonEmptyStringSchema(),
      name: nonEmptyStringSchema(),
      skillset: sourceMetadataSchema(),
      skills: arraySchema(nonEmptyStringSchema()),
      supports: supportsSchema(),
    },
    required: ["description"],
    type: "object",
  }
);

export const ruleFrontmatterContract = contract(
  "rule-frontmatter",
  "Rule Frontmatter",
  "Adaptive Skillset rule frontmatter.",
  {
    additionalProperties: true,
    properties: {
      claude: targetOverrideSchema(),
      codex: ruleCodexOverrideSchema(),
      cursor: targetOverrideSchema(),
      description: nonEmptyStringSchema(),
      dialect: { enum: ["claude"], type: "string" },
      metadata: providerMetadataSchema(),
      name: nonEmptyStringSchema(),
      paths: arraySchema(nonEmptyStringSchema()),
      skillset: sourceMetadataSchema(),
      summary: nonEmptyStringSchema(),
      supports: supportsSchema(),
      title: nonEmptyStringSchema(),
      version: semverStringSchema(),
    },
    type: "object",
  }
);

export const hookContract = contract(
  "hook",
  "Hook Definition",
  "Skillset hook definition source contract for aggregate hook event maps.",
  {
    additionalProperties: hookEventGroupsSchema(),
    properties: {
      hooks: hookEventsSchema(),
    },
    type: "object",
  }
);

export const adaptiveHookContract = contract(
  "adaptive-hook",
  "Adaptive Hook Unit",
  "Skillset adaptive hook unit source contract for reusable portable hooks.",
  {
    ...strictObjectSchema({
      claude: adaptiveHookProviderOverrideSchema(),
      context: adaptiveHookContextSchema(),
      codex: adaptiveHookProviderOverrideSchema(),
      cursor: adaptiveHookProviderOverrideSchema(),
      description: nonEmptyStringSchema(),
      events: arraySchema(nonEmptyStringSchema(), {
        minItems: 1,
        uniqueItems: true,
      }),
      match: {
        anyOf: [nonEmptyStringSchema(), { type: "object" }],
      },
      name: nonEmptyStringSchema(),
      providers: arraySchema(enumSchema(TARGET_NAMES), {
        minItems: 1,
        uniqueItems: true,
      }),
      run: adaptiveHookRunSchema(),
      status: nonEmptyStringSchema(),
    }),
    allOf: TARGET_NAMES.map((target) => ({
      if: { required: ["providers", target] },
      then: { properties: { providers: { contains: { const: target } } } },
    })),
    required: ["events", "run"],
  }
);

function adaptiveHookRunSchema(): SchemaJsonRecord {
  return {
    ...strictObjectSchema({
      args: arraySchema(nonEmptyStringSchema()),
      command: { ...nonEmptyStringSchema(), pattern: "\\S" },
      cwd: {
        ...nonEmptyStringSchema(),
        pattern: "\\S",
        not: { pattern: ADAPTIVE_HOOK_UNSAFE_RELATIVE_PATH_PATTERN },
      },
      env: { additionalProperties: { type: "string" }, type: "object" },
      script: {
        ...nonEmptyStringSchema(),
        pattern: ADAPTIVE_HOOK_SCRIPT_PREFIX_PATTERN,
        not: { pattern: ADAPTIVE_HOOK_UNSAFE_RELATIVE_PATH_PATTERN },
      },
    }),
    anyOf: [{ required: ["command"] }, { required: ["script"] }],
  };
}

function adaptiveHookContextSchema(): SchemaJsonRecord {
  return {
    ...strictObjectSchema({
      env: arraySchema(enumSchema(["hook.event", "provider", "session.id"]), {
        minItems: 1,
        uniqueItems: true,
      }),
      includeRaw: { type: "boolean" },
      strategy: enumSchema(["inline", "none", "toolkit"]),
    }),
    if: { properties: { strategy: { const: "inline" } } },
    required: ["strategy"],
    then: { required: ["env"] },
  };
}

function adaptiveHookProviderOverrideSchema(): SchemaJsonRecord {
  return strictObjectSchema({
    context: {
      anyOf: [
        { type: "null" },
        adaptiveHookContextSchema(),
      ],
    },
    events: arraySchema(nonEmptyStringSchema(), {
      minItems: 1,
      uniqueItems: true,
    }),
    match: {
      anyOf: [{ type: "null" }, nonEmptyStringSchema(), { type: "object" }],
    },
    run: adaptiveHookRunSchema(),
  });
}

export const changeEntryContract = contract(
  "change-entry",
  "Change Entry",
  "Compatibility-only legacy pending change-entry frontmatter contract.",
  {
    additionalProperties: true,
    anyOf: [{ required: ["scope"] }, { required: ["scopes"] }],
    properties: {
      bump: { enum: ["major", "minor", "none", "patch"], type: "string" },
      evidence: evidenceSchema(),
      external: {
        description: "Unsupported legacy issue metadata; use group instead.",
        type: ["array", "object", "string"],
      },
      group: {
        anyOf: [
          nonEmptyStringSchema(),
          {
            ...strictObjectSchema({
              id: nonEmptyStringSchema(),
              provider: nonEmptyStringSchema(),
            }),
            required: ["id"],
          },
        ],
      },
      id: { pattern: "^[0-9a-f]{12}$", type: "string" },
      ignored: { type: "boolean" },
      scope: nonEmptyStringSchema(),
      scopes: arraySchema(nonEmptyStringSchema()),
    },
    required: ["bump"],
    type: "object",
  }
);

export const testDeclarationContract = contract(
  "test-declaration",
  "Test Declaration",
  "A deterministic Skillset test with optional explicit live-runtime activation assertions.",
  {
    additionalProperties: false,
    properties: {
      activation: arraySchema({
        additionalProperties: false,
        allOf: [
          { oneOf: [{ required: ["prompt"] }, { required: ["promptFile"] }] },
        ],
        properties: {
          expect: {
            additionalProperties: false,
            oneOf: [
              { required: ["agent"] },
              { required: ["plugin"] },
              { required: ["skill"] },
            ],
            properties: {
              agent: nonEmptyStringSchema(),
              plugin: nonEmptyStringSchema(),
              skill: nonEmptyStringSchema(),
            },
            type: "object",
          },
          name: nonEmptyStringSchema(),
          prompt: nonEmptyStringSchema(),
          promptFile: nonEmptyStringSchema(),
          runtime: {
            ...strictObjectSchema({
              claude: {
                ...strictObjectSchema({
                  settingSources: enumSchema([
                    "isolated",
                    "local",
                    "project",
                    "user",
                  ]),
                }),
                required: ["settingSources"],
              },
              expect: {
                ...strictObjectSchema({
                  contains: nonBlankStringSchema(),
                  notContains: nonBlankStringSchema(),
                }),
                anyOf: [
                  { required: ["contains"] },
                  { required: ["notContains"] },
                ],
              },
              claims: activationProofClaimsSchema(),
              timeoutMs: { minimum: 1, type: "integer" },
            }),
            required: ["expect"],
          },
          targets: arraySchema(enumSchema(TARGET_NAMES), {
            minItems: 1,
            uniqueItems: true,
          }),
        },
        required: ["expect"],
        type: "object",
      }),
      checks: {
        ...strictObjectSchema({
          files: arraySchema(
            {
              ...strictObjectSchema({
                contains: nonBlankStringSchema(),
                path: nonBlankStringSchema(),
              }),
              required: ["path"],
            },
            { minItems: 1 }
          ),
          pluginManifests: { type: "boolean" },
          projection: { type: "boolean" },
        }),
        anyOf: [
          { required: ["files"] },
          {
            properties: { pluginManifests: { const: true } },
            required: ["pluginManifests"],
          },
          {
            properties: { projection: { const: true } },
            required: ["projection"],
          },
        ],
      },
      select: {
        ...strictObjectSchema({
          agents: selectorSchema(),
          plugins: {
            anyOf: [
              selectorSchema(),
              {
                ...strictObjectSchema({
                  include: selectorSchema(),
                  skills: selectorSchema(),
                }),
                minProperties: 1,
              },
            ],
          },
          skills: {
            anyOf: [
              selectorSchema(),
              {
                ...strictObjectSchema({
                  plugin: {
                    anyOf: [
                      selectorSchema(),
                      {
                        additionalProperties: selectorSchema(),
                        minProperties: 1,
                        type: "object",
                      },
                    ],
                  },
                  primary: selectorSchema(),
                }),
                minProperties: 1,
              },
            ],
          },
        }),
        minProperties: 1,
      },
      targets: arraySchema(enumSchema(TARGET_NAMES), {
        minItems: 1,
        uniqueItems: true,
      }),
    },
    required: ["checks"],
    type: "object",
  }
);

/**
 * Portable skill-local eval cases. The base fields intentionally follow the
 * Anthropic skill-creator file shape; `skillset` is reserved for compiler
 * metadata rather than adding provider vocabulary at the top level.
 */
export const skillEvalContract = contract(
  "skill-eval",
  "Skill Eval",
  "Portable skill-local eval cases compatible with Anthropic skill-creator.",
  {
    additionalProperties: false,
    properties: {
      evals: arraySchema({
        additionalProperties: false,
        properties: {
          expected_output: nonEmptyStringSchema(),
          expectations: arraySchema(nonEmptyStringSchema()),
          files: arraySchema(nonEmptyStringSchema()),
          id: { type: "integer" },
          prompt: nonEmptyStringSchema(),
          skillset: skillEvalExtensionSchema(),
        },
        required: ["id", "prompt", "expected_output"],
        type: "object",
      }),
      skill_name: nonEmptyStringSchema(),
    },
    required: ["skill_name", "evals"],
    type: "object",
  }
);

export const cliResultContract = contract(
  "cli-result",
  "Skillset CLI Result",
  "Finite machine-readable result emitted by a Skillset CLI command.",
  {
    additionalProperties: false,
    oneOf: [
      { properties: { exitCode: { const: 0 }, ok: { const: true } } },
      { properties: { exitCode: { minimum: 1 }, ok: { const: false } } },
    ],
    properties: {
      changes: {
        items: {
          ...strictObjectSchema({
            action: enumSchema(["create", "delete", "move", "update"]),
            path: nonEmptyStringSchema(),
            reason: nonEmptyStringSchema(),
            state: enumSchema(["planned", "refused", "skipped", "written"]),
          }),
          required: ["action", "path", "state"],
        },
        type: "array",
      },
      command: nonEmptyStringSchema(),
      data: { type: "object" },
      diagnostics: {
        items: {
          ...strictObjectSchema({
            code: nonEmptyStringSchema(),
            column: { minimum: 1, type: "integer" },
            help: nonEmptyStringSchema(),
            line: { minimum: 1, type: "integer" },
            message: nonEmptyStringSchema(),
            path: nonEmptyStringSchema(),
            severity: enumSchema(["error", "info", "warning"]),
          }),
          required: ["code", "message", "severity"],
        },
        type: "array",
      },
      exitCode: { minimum: 0, type: "integer" },
      kind: nonEmptyStringSchema(),
      meta: { type: "object" },
      ok: { type: "boolean" },
      schemaVersion: { const: CLI_RESULT_SCHEMA_VERSION, type: "string" },
    },
    required: [
      "changes",
      "command",
      "data",
      "diagnostics",
      "exitCode",
      "kind",
      "meta",
      "ok",
      "schemaVersion",
    ],
    type: "object",
  }
);

export const migrationStateContract = contract(
  "migration-state",
  "Skillset Migration State",
  "Workspace migration flags, stable identity evidence, and explicit review decisions.",
  migrationStateSchema
);

export const lintPolicyContract = contract(
  "lint-policy",
  "Skillset Lint Policy",
  "Lint policy in `skillset.lint.yaml` or `skillset.lint.json`, or a policy file that one extends.",
  lintPolicySchema
);

export const lintPackageContract = contract(
  "lint-package",
  "Skillset Lint Package",
  "Package of lint rules and presets in `skillset.lint-package.yaml` or `skillset.lint-package.json`.",
  lintPackageSchema
);

export const reportContract = contract(
  "report",
  "Skillset Operational Report",
  "Immutable structured receipt retained by the Skillset report store.",
  {
    additionalProperties: false,
    oneOf: [
      reportKindSchema("operation", reportOperationPayloadSchema()),
      reportKindSchema("adoption", reportAdoptionPayloadSchema(), "init.adopt"),
      reportKindSchema("import", reportImportPayloadSchema(), "import"),
      reportKindSchema(
        "external-fixture",
        reportExternalFixturePayloadSchema(),
        "conformance.external",
        true
      ),
    ],
    properties: {
      createdAt: {
        format: "date-time",
        pattern:
          "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$",
        type: "string",
      },
      id: {
        pattern:
          "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        type: "string",
      },
      kind: enumSchema([...REPORT_KINDS]),
      payload: { type: "object" },
      result: {
        additionalProperties: false,
        oneOf: [
          { properties: { exitCode: { const: 0 }, ok: { const: true } } },
          { properties: { exitCode: { minimum: 1 }, ok: { const: false } } },
        ],
        properties: {
          command: {
            pattern: "^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$",
            type: "string",
          },
          exitCode: { minimum: 0, type: "integer" },
          ok: { type: "boolean" },
        },
        required: ["command", "exitCode", "ok"],
        type: "object",
      },
      schemaVersion: { const: REPORT_SCHEMA_VERSION, type: "string" },
      skillset: {
        additionalProperties: false,
        properties: {
          version: semverStringSchema(),
        },
        required: ["version"],
        type: "object",
      },
      workspace: {
        additionalProperties: false,
        properties: {
          id: {
            maxLength: WORKSPACE_ID_MAX_LENGTH,
            pattern: WORKSPACE_ID_PATTERN,
            type: "string",
          },
          name: {
            maxLength: 160,
            minLength: 1,
            pattern: REPORT_WORKSPACE_NAME_PATTERN,
            type: "string",
          },
          repository: {
            additionalProperties: false,
            properties: {
              commit: {
                pattern: "^[0-9a-f]{40}$",
                type: "string",
              },
              dirty: { type: "boolean" },
              identity: {
                maxLength: 512,
                minLength: 1,
                pattern: REPORT_REPOSITORY_IDENTITY_PATTERN,
                type: "string",
              },
            },
            required: ["identity"],
            type: "object",
          },
        },
        required: ["id"],
        type: "object",
      },
    },
    required: [
      "createdAt",
      "id",
      "kind",
      "payload",
      "result",
      "schemaVersion",
      "skillset",
      "workspace",
    ],
    type: "object",
  }
);

export const activationInspectionContract = contract(
  "activation-inspection",
  "Skillset Activation Inspection",
  "Versioned observational activation readiness and bounded provider-inspection receipts.",
  {
    additionalProperties: false,
    properties: {
      inspections: arraySchema({
        ...strictObjectSchema({
          binaryVersion: nonEmptyStringSchema(),
          capability: enumSchema(["app", "mcp-server", "plugin-dependency"]),
          effect: enumSchema(["active", "none", "passive"]),
          inspectorId: nonEmptyStringSchema(),
          outcome: enumSchema([
            "malformed",
            "ran",
            "skipped",
            "timed_out",
            "unavailable",
          ]),
          stderrBytes: nonNegativeSafeIntegerSchema(),
          stderrTruncated: { type: "boolean" },
          stdoutBytes: nonNegativeSafeIntegerSchema(),
          stdoutTruncated: { type: "boolean" },
          subjects: arraySchema(nonEmptyStringSchema(), {
            uniqueItems: true,
          }),
          summary: nonEmptyStringSchema(),
          target: enumSchema([...TARGET_NAMES]),
        }),
        required: [
          "capability",
          "effect",
          "inspectorId",
          "outcome",
          "subjects",
          "summary",
          "target",
        ],
      }),
      readiness: activationReadinessReportSchema(),
      schema: {
        const: "skillset.activation-inspection@1",
        type: "string",
      },
    },
    required: ["inspections", "readiness", "schema"],
    type: "object",
  }
);

export const activationProofReceiptContract = contract(
  "activation-proof-receipt",
  "Skillset Activation Proof Receipt",
  "Versioned declared-runtime proof with deterministic source and projection freshness identity.",
  {
    additionalProperties: false,
    properties: {
      claimIds: arraySchema(nonEmptyStringSchema(), {
        minItems: 1,
        uniqueItems: true,
      }),
      identity: {
        ...strictObjectSchema({
          adapterId: nonEmptyStringSchema(),
          declarationHash: nonEmptyStringSchema(),
          projectionHash: nonEmptyStringSchema(),
          sourceHash: nonEmptyStringSchema(),
          target: enumSchema([...TARGET_NAMES]),
        }),
        required: [
          "adapterId",
          "declarationHash",
          "projectionHash",
          "sourceHash",
          "target",
        ],
      },
      outcome: enumSchema(["cancelled", "failed", "passed", "timed_out"]),
      runtimeVersion: nonEmptyStringSchema(),
      schema: {
        const: "skillset.activation-proof-receipt@2",
        type: "string",
      },
    },
    required: ["claimIds", "identity", "outcome", "schema"],
    type: "object",
  }
);

export const cliEventContract = contract(
  "cli-event",
  "Skillset CLI Event",
  "One machine-readable event in a Skillset CLI JSONL stream.",
  {
    additionalProperties: false,
    properties: {
      command: nonEmptyStringSchema(),
      data: { type: "object" },
      event: nonEmptyStringSchema(),
      schemaVersion: { const: CLI_EVENT_SCHEMA_VERSION, type: "string" },
      sequence: { minimum: 1, type: "integer" },
    },
    required: ["command", "data", "event", "schemaVersion", "sequence"],
    type: "object",
  }
);

export const skillsetSchemaContracts = [
  workspaceConfigContract,
  pluginConfigContract,
  sourceMetadataContract,
  skillFrontmatterContract,
  agentFrontmatterContract,
  ruleFrontmatterContract,
  hookContract,
  adaptiveHookContract,
  changeEntryContract,
  testDeclarationContract,
  skillEvalContract,
] as const satisfies readonly SkillsetSchemaContract[];

function activationReadinessReportSchema(): SchemaJsonRecord {
  return {
    ...strictObjectSchema({
      counts: {
        ...strictObjectSchema({
          blocked: nonNegativeSafeIntegerSchema(),
          missing: nonNegativeSafeIntegerSchema(),
          notApplicable: nonNegativeSafeIntegerSchema(),
          satisfied: nonNegativeSafeIntegerSchema(),
          stale: nonNegativeSafeIntegerSchema(),
          unverified: nonNegativeSafeIntegerSchema(),
        }),
        required: [
          "blocked",
          "missing",
          "notApplicable",
          "satisfied",
          "stale",
          "unverified",
        ],
      },
      enabledTargets: arraySchema(enumSchema([...TARGET_NAMES]), {
        uniqueItems: true,
      }),
      requirements: arraySchema({
        ...strictObjectSchema({
          capability: enumSchema(["app", "mcp-server", "plugin-dependency"]),
          id: nonEmptyStringSchema(),
          nextActions: arraySchema({
            ...strictObjectSchema({
              id: nonEmptyStringSchema(),
              label: nonEmptyStringSchema(),
              mutates: { type: "boolean" },
              url: nonEmptyStringSchema(),
            }),
            required: ["id", "label", "mutates", "url"],
          }),
          observationEffect: enumSchema(["active", "none", "passive"]),
          origin: enumSchema(["declared", "derived", "observed", "proven"]),
          reason: nonEmptyStringSchema(),
          required: { type: "boolean" },
          sourcePaths: arraySchema(nonEmptyStringSchema(), {
            uniqueItems: true,
          }),
          sourceUnits: arraySchema(nonEmptyStringSchema(), {
            uniqueItems: true,
          }),
          stage: enumSchema([
            "authenticated",
            "connected",
            "declared",
            "discoverable",
            "enabled",
            "proven",
            "rendered",
          ]),
          state: enumSchema([
            "blocked",
            "missing",
            "not_applicable",
            "satisfied",
            "stale",
            "unverified",
          ]),
          subject: nonEmptyStringSchema(),
          target: enumSchema([...TARGET_NAMES]),
        }),
        required: [
          "capability",
          "id",
          "nextActions",
          "observationEffect",
          "origin",
          "reason",
          "required",
          "sourcePaths",
          "sourceUnits",
          "stage",
          "state",
          "subject",
          "target",
        ],
      }),
      schema: {
        const: "skillset.activation-readiness@1",
        type: "string",
      },
      summary: enumSchema([
        "attention",
        "blocked",
        "ready",
        "ready_unverified",
      ]),
    }),
    required: ["counts", "enabledTargets", "requirements", "schema", "summary"],
  };
}

export function schemaUri(
  id: SkillsetSchemaContract["id"],
  version = SKILLSET_SCHEMA_VERSION
): string {
  return `${SKILLSET_SCHEMA_URI_BASE}/${version}/${id}.schema.json`;
}

function contract(
  id: SkillsetSchemaContract["id"],
  title: string,
  description: string,
  schema: SchemaJsonRecord
): SkillsetSchemaContract {
  return {
    description,
    id,
    schema: sortSchemaRecord({
      $id: schemaUri(id),
      $schema: "https://json-schema.org/draft/2020-12/schema",
      title,
      ...schema,
    }),
    title,
    version: SKILLSET_SCHEMA_VERSION,
  };
}

function sourceMetadataSchema(): SchemaJsonRecord {
  return strictObjectSchema({
    author: {
      anyOf: [
        nonEmptyStringSchema(),
        sourceAuthorObjectSchema(),
      ],
    },
    category: { type: "string" },
    description: nonEmptyStringSchema(),
    homepage: { type: "string" },
    keywords: arraySchema({ type: "string" }),
    license: enumSchema([...SOURCE_LICENSE_IDS, SOURCE_LICENSE_NONE]),
    listing: sourceListingSchema(),
    manifest: sourcePortableManifestSchema(),
    marketplace: { type: "object" },
    name: nonEmptyStringSchema(),
    origin: sourceOriginSchema(),
    owner: sourceAuthorObjectSchema(),
    outputs: sourceOutputsSchema(),
    presentation: {
      type: "object",
      additionalProperties: true,
      properties: Object.fromEntries(
        Object.entries(SOURCE_PRESENTATION_FIELD_TYPES).map(([key, type]) => [
          key, type === "string" ? { type: "string" } : arraySchema({ type: "string" }),
        ])
      ),
    },
    preprocess: { type: "boolean" },
    repository: { type: "string" },
    schema: { const: 1, type: "integer" },
    strict: { type: "boolean" },
    summary: nonEmptyStringSchema(),
    title: nonEmptyStringSchema(),
    unresolved_frontmatter: arraySchema(nonEmptyStringSchema(), { minItems: 1, uniqueItems: true }),
    version: semverStringSchema(),
  });
}

function skillSourceMetadataSchema(): SchemaJsonRecord {
  const schema = sourceMetadataSchema();
  const properties = { ...(schema.properties as SchemaJsonRecord) };
  for (const field of SKILL_TOP_LEVEL_IDENTITY_FIELDS) delete properties[field];
  return { ...schema, properties };
}

function sourceAuthorObjectSchema(): SchemaJsonRecord {
  return {
    additionalProperties: true,
    properties: {
      email: nonEmptyStringSchema(),
      name: nonEmptyStringSchema(),
      url: nonEmptyStringSchema(),
    },
    required: ["name"],
    type: "object",
  };
}

/**
 * Portable plugin manifest block. Keys with a rendering or omission meaning are
 * declared and validated; additional keys stay explicitly permitted so the open
 * shape workspaces already rely on is a stated contract rather than an accident
 * of an untyped `object`.
 */
function sourcePortableManifestSchema(): SchemaJsonRecord {
  return openObjectSchema({
    category: nonEmptyStringSchema(),
    displayName: nonEmptyStringSchema(),
    logo: nonEmptyStringSchema(),
    name: nonEmptyStringSchema(),
    tags: arraySchema(nonEmptyStringSchema()),
  });
}

function sourceListingSchema(): SchemaJsonRecord {
  return strictObjectSchema({
    capabilities: arraySchema(nonEmptyStringSchema()),
    category: nonEmptyStringSchema(),
    color: nonEmptyStringSchema(),
    composer_icon: nonEmptyStringSchema(),
    default_prompt: arraySchema(nonEmptyStringSchema()),
    description: nonEmptyStringSchema(),
    display_name: nonEmptyStringSchema(),
    keywords: arraySchema(nonEmptyStringSchema()),
    logo: nonEmptyStringSchema(),
    logo_dark: nonEmptyStringSchema(),
    privacy_policy_url: nonEmptyStringSchema(),
    screenshots: arraySchema(nonEmptyStringSchema()),
    summary: nonEmptyStringSchema(),
    terms_of_service_url: nonEmptyStringSchema(),
    website_url: nonEmptyStringSchema(),
  });
}

function skillMetadataSchema(): SchemaJsonRecord {
  return {
    additionalProperties: true,
    properties: {
      [RENDERED_METADATA_SCHEMA_KEY]: {
        const: RENDERED_METADATA_SCHEMA_VERSION,
        type: "string",
      },
      version: semverStringSchema(),
    },
    type: "object",
  };
}

function providerMetadataSchema(): SchemaJsonRecord {
  return {
    additionalProperties: true,
    type: "object",
  };
}

function skillEvalExtensionSchema(): SchemaJsonRecord {
  return strictObjectSchema({
    targets: arraySchema(enumSchema(TARGET_NAMES), {
      minItems: 1,
      uniqueItems: true,
    }),
  });
}

function activationProofClaimsSchema(): SchemaJsonRecord {
  return arraySchema(
    {
      ...strictObjectSchema({
        capability: enumSchema(["app", "mcp-server", "plugin-dependency"]),
        subject: nonEmptyStringSchema(),
      }),
      required: ["capability", "subject"],
    },
    { minItems: 1 }
  );
}

function sourceOriginSchema(): SchemaJsonRecord {
  return {
    ...strictObjectSchema({
      path: nonEmptyStringSchema(),
      ref: nonEmptyStringSchema(),
      repo: nonEmptyStringSchema(),
    }),
    dependentRequired: {
      ref: ["repo"],
      repo: ["ref"],
    },
    required: ["path"],
  };
}

function marketplaceCatalogsSchema(): SchemaJsonRecord {
  return {
    additionalProperties: {
      ...strictObjectSchema({
        description: nonEmptyStringSchema(),
        plugins: arraySchema(marketplacePluginEntrySchema(), { minItems: 1 }),
        targets: arraySchema(enumSchema(TARGET_NAMES), {
          minItems: 1,
          uniqueItems: true,
        }),
        title: nonEmptyStringSchema(),
      }),
      required: ["plugins"],
    },
    propertyNames: { pattern: "^[a-z0-9][a-z0-9._-]*$" },
    type: "object",
  };
}

function marketplacePluginEntrySchema(): SchemaJsonRecord {
  return {
    ...strictObjectSchema({
      channel: { const: "latest", type: "string" },
      codex: codexMarketplacePluginSchema(),
      id: { pattern: "^[a-z0-9][a-z0-9-]*$", type: "string" },
      plugin: { pattern: "^[a-z0-9][a-z0-9-]*$", type: "string" },
      ref: {
        pattern:
          "^(?!.*(?:\\.\\.|//|@\\{|\\.lock$))[A-Za-z0-9][A-Za-z0-9._/-]*(?<![./])$",
        type: "string",
      },
      repo: {
        pattern:
          "^(?:github:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:\\.git)?|[^:@/\\s]+@[^:\\s/]+:[^\\s]+|https://(?![^/]*@)[^\\s/?#]+/[^\\s?#]+|ssh://(?:[^:@\\s]+@)?[^\\s/?#]+/[^\\s?#]+)$",
        type: "string",
      },
      sha: { pattern: "^[0-9a-f]{40}$", type: "string" },
      targets: arraySchema(enumSchema(TARGET_NAMES), {
        minItems: 1,
        uniqueItems: true,
      }),
      version: semverStringSchema(),
    }),
    allOf: [
      ["channel", "ref"],
      ["channel", "sha"],
      ["channel", "version"],
      ["ref", "sha"],
      ["ref", "version"],
      ["sha", "version"],
    ].map((required) => ({ not: { required } })),
    required: ["plugin"],
  };
}

function codexMarketplacePluginSchema(): SchemaJsonRecord {
  return strictObjectSchema({
    author: {
      ...strictObjectSchema({
        email: nonEmptyStringSchema(),
        name: nonEmptyStringSchema(),
        url: nonEmptyStringSchema(),
      }),
      required: ["name"],
    },
    category: nonEmptyStringSchema(),
    description: nonEmptyStringSchema(),
    displayName: nonEmptyStringSchema(),
    homepage: nonEmptyStringSchema(),
    interface: codexMarketplaceInterfaceSchema(),
    keywords: arraySchema(nonEmptyStringSchema(), { minItems: 1 }),
    policy: strictObjectSchema({
      authentication: enumSchema(CODEX_MARKETPLACE_AUTHENTICATION_POLICIES),
      installation: enumSchema(CODEX_MARKETPLACE_INSTALLATION_POLICIES),
      products: {
        ...arraySchema(enumSchema(CODEX_MARKETPLACE_PRODUCT_INPUTS), {
          uniqueItems: true,
        }),
        allOf: CODEX_MARKETPLACE_PRODUCTS.map((product) => ({
          not: {
            allOf: [
              { contains: { const: product } },
              { contains: { const: product.toUpperCase() } },
            ],
          },
        })),
      },
    }),
    source: codexMarketplaceSourceSchema(),
    version: semverStringSchema(),
  });
}

function codexMarketplaceSourceSchema(): SchemaJsonRecord {
  const localPath = {
    pattern:
      "^\\./(?!.*(?:^|/)\\.\\.(?:/|$))(?!.*//)[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$",
    type: "string",
  };
  const gitUrl = {
    pattern:
      "^(?:github:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:\\.git)?|[^:@/\\s]+@[^:\\s/]+:[^\\s]+|https://(?![^/]*@)[^\\s/?#]+/[^\\s?#]+|ssh://(?:[^:@\\s]+@)?[^\\s/?#]+/[^\\s?#]+|file:///[^\\s]+|/[^\\s]+)$",
    type: "string",
  };
  const gitSelectors = {
    ref: {
      pattern:
        "^(?!.*(?:\\.\\.|//|@\\{|\\.lock$))[A-Za-z0-9][A-Za-z0-9._/-]*(?<![./])$",
      type: "string",
    },
    sha: { pattern: "^[0-9a-f]{40}$", type: "string" },
  };
  return {
    oneOf: [
      localPath,
      {
        ...strictObjectSchema({
          path: localPath,
          source: { const: "local", type: "string" },
        }),
        required: ["path", "source"],
      },
      {
        ...strictObjectSchema({
          ...gitSelectors,
          path: localPath,
          source: { const: "url", type: "string" },
          url: gitUrl,
        }),
        required: ["source", "url"],
      },
      {
        ...strictObjectSchema({
          ...gitSelectors,
          path: localPath,
          source: { const: "git-subdir", type: "string" },
          url: gitUrl,
        }),
        required: ["path", "source", "url"],
      },
      {
        ...strictObjectSchema({
          package: {
            pattern:
              "^(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$",
            type: "string",
          },
          registry: {
            pattern: "^https://(?![^/]*@)[^\\s/?#]+(?:/[^\\s?#]*)?$",
            type: "string",
          },
          source: { const: "npm", type: "string" },
          version: {
            pattern: "^(?!\\.?\\.?$)(?!\\s)(?!.*\\s$)[^/\\\\:]+$",
            type: "string",
          },
        }),
        required: ["package", "source"],
      },
    ],
  };
}

function codexMarketplaceInterfaceSchema(): SchemaJsonRecord {
  const assetPath = {
    pattern:
      "^\\./(?!.*(?:^|/)\\.\\.(?:/|$))(?!.*//)[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$",
    type: "string",
  };
  return strictObjectSchema({
    brandColor: nonEmptyStringSchema(),
    capabilities: arraySchema(nonEmptyStringSchema(), { minItems: 1 }),
    category: nonEmptyStringSchema(),
    composerIcon: assetPath,
    defaultPrompt: arraySchema(
      { maxLength: 128, ...nonEmptyStringSchema() },
      { maxItems: 3, minItems: 1 }
    ),
    developerName: nonEmptyStringSchema(),
    displayName: nonEmptyStringSchema(),
    logo: assetPath,
    logoDark: assetPath,
    longDescription: nonEmptyStringSchema(),
    privacyPolicyUrl: nonEmptyStringSchema(),
    screenshots: arraySchema(assetPath, { minItems: 1 }),
    shortDescription: nonEmptyStringSchema(),
    termsOfServiceUrl: nonEmptyStringSchema(),
    websiteUrl: nonEmptyStringSchema(),
  });
}

function supportsSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      { type: "string" },
      arraySchema({
        anyOf: [
          { type: "string" },
          strictObjectSchema({
            name: { type: "string" },
            onMismatch: { enum: ["error", "warn"], type: "string" },
            range: { type: "string" },
            source: { type: "string" },
          }),
        ],
      }),
      {
        ...strictObjectSchema({
          packages: arraySchema({
            anyOf: [
              { type: "string" },
              strictObjectSchema({
                name: { type: "string" },
                onMismatch: { enum: ["error", "warn"], type: "string" },
                range: { type: "string" },
                source: { type: "string" },
              }),
            ],
          }),
        }),
        required: ["packages"],
      },
    ],
  };
}

function resourceDeclarationSchema(): SchemaJsonRecord {
  const resourceEntry: SchemaJsonRecord = {
    anyOf: [
      nonEmptyStringSchema(),
      strictObjectSchema({
        from: nonEmptyStringSchema(),
        to: nonEmptyStringSchema(),
      }),
    ],
  };
  return {
    anyOf: [
      nonEmptyStringSchema(),
      arraySchema(resourceEntry),
      {
        additionalProperties: {
          anyOf: [nonEmptyStringSchema(), arraySchema(resourceEntry)],
        },
        type: "object",
      },
    ],
  };
}

function hookAttachmentSchema(): SchemaJsonRecord {
  const attachmentObject = strictObjectSchema({
    hook: nonBlankStringSchema(),
    match: {
      anyOf: [nonBlankStringSchema(), { type: "object" }],
    },
    providers: arraySchema(enumSchema(TARGET_NAMES), {
      minItems: 1,
      uniqueItems: true,
    }),
    status: nonBlankStringSchema(),
  });
  const attachmentEntry: SchemaJsonRecord = {
    anyOf: [
      nonBlankStringSchema(),
      { ...attachmentObject, required: ["hook"] },
    ],
  };
  return {
    additionalProperties: arraySchema(attachmentEntry, { minItems: 1 }),
    properties: {
      auto: arraySchema(attachmentEntry, { minItems: 1 }),
    },
    propertyNames: { minLength: 1, pattern: "\\S" },
    type: "object",
  };
}

function hookEventsSchema(): SchemaJsonRecord {
  return {
    additionalProperties: hookEventGroupsSchema(),
    type: "object",
  };
}

function hookEventGroupsSchema(): SchemaJsonRecord {
  return arraySchema(hookEventGroupSchema());
}

function hookEventGroupSchema(): SchemaJsonRecord {
  return {
    additionalProperties: true,
    // A flat entry can be a handler. A group delegates status to its handlers.
    not: { required: ["hooks", "statusMessage"] },
    properties: {
      hooks: arraySchema(hookHandlerSchema()),
      matcher: {
        anyOf: [nonEmptyStringSchema(), { type: "object" }],
      },
      statusMessage: nonEmptyStringSchema(),
    },
    type: "object",
  };
}

function hookHandlerSchema(): SchemaJsonRecord {
  return {
    additionalProperties: true,
    properties: {
      agent: nonEmptyStringSchema(),
      async: { type: "boolean" },
      command: nonEmptyStringSchema(),
      prompt: nonEmptyStringSchema(),
      statusMessage: nonEmptyStringSchema(),
      timeout: { minimum: 0, type: "number" },
      type: nonEmptyStringSchema(),
    },
    required: ["type"],
    type: "object",
  };
}

function evidenceSchema(): SchemaJsonRecord {
  const evidenceEntry = {
    additionalProperties: true,
    properties: {
      currentHash: nonEmptyStringSchema(),
      hash: nonEmptyStringSchema(),
      scope: nonEmptyStringSchema(),
      sourceHash: nonEmptyStringSchema(),
    },
    type: "object",
  } satisfies SchemaJsonRecord;
  return {
    anyOf: [
      arraySchema(evidenceEntry),
      {
        additionalProperties: {
          anyOf: [nonEmptyStringSchema(), evidenceEntry],
        },
        properties: {
          currentHash: nonEmptyStringSchema(),
          hash: nonEmptyStringSchema(),
          sourceHash: nonEmptyStringSchema(),
        },
        type: "object",
      },
    ],
  };
}

function dependenciesSchema(): SchemaJsonRecord {
  return strictObjectSchema({
    plugins: arraySchema({
      anyOf: [
        { type: "string" },
        strictObjectSchema({
          marketplace: { type: "string" },
          name: { type: "string" },
          plugin: { type: "string" },
          range: { type: "string" },
          unversioned: { type: "boolean" },
        }),
      ],
    }),
  });
}

function allowedToolsSchema(): SchemaJsonRecord {
  const value = {
    anyOf: [
      { const: false },
      nonEmptyStringSchema(),
      arraySchema(nonEmptyStringSchema(), { minItems: 1 }),
    ],
  };
  return {
    anyOf: [
      ...value.anyOf,
      strictObjectSchema({
        agents: value,
        claude: value,
        codex: value,
        cursor: value,
      }),
    ],
  };
}

function toolsPolicySchema(): SchemaJsonRecord {
  const rulesOrFlag = (flag: SchemaJsonRecord): SchemaJsonRecord => ({
    anyOf: [
      flag,
      nonBlankStringSchema(),
      arraySchema(nonBlankStringSchema(), { minItems: 1 }),
    ],
  });
  const portable: Record<string, SchemaJsonRecord> = {
    mcp: {
      anyOf: [
        { const: false },
        {
          additionalProperties: rulesOrFlag({ type: "boolean" }),
          propertyNames: { minLength: 1, pattern: "^[^*]*[^*\\s][^*]*$" },
          type: "object",
        },
      ],
    },
    read: { type: "boolean" },
    search: { type: "boolean" },
    shell: rulesOrFlag({ type: "boolean" }),
    write: { type: "boolean" },
  };
  const provider = strictObjectSchema({
    ...portable,
    allow: rulesOrFlag({ const: false }),
    deny: rulesOrFlag({ const: false }),
  });
  return {
    anyOf: [
      { const: "readonly" },
      strictObjectSchema({
        ...portable,
        ...Object.fromEntries(
          TARGET_NAMES.map((target) => [target, provider])
        ),
      }),
    ],
  };
}

function implicitInvocationSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      { type: "boolean" },
      strictObjectSchema({
        claude: { type: "boolean" },
        codex: { type: "boolean" },
        cursor: { type: "boolean" },
      }),
    ],
  };
}

function targetFeatureSchema(): SchemaJsonRecord {
  return {
    anyOf: [{ const: false }, { type: "object" }],
  };
}

function targetOverrideSchema(): SchemaJsonRecord {
  return {
    anyOf: [{ type: "boolean" }, { type: "object", not: { required: ["opaque"] } }],
  };
}

function defaultSurfacesSchema(): SchemaJsonRecord {
  // Surface values retain their existing feature-specific interpretation.
  return strictObjectSchema(
    Object.fromEntries(DEFAULT_SURFACES.map((surface) => [surface, {}]))
  );
}

function targetDefaultsSchema(): SchemaJsonRecord {
  return strictObjectSchema(
    Object.fromEntries(
      TARGET_NAMES.map((target) => [target, defaultSurfacesSchema()])
    )
  );
}

function workspaceTargetOverrideSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      { type: "boolean" },
      {
        additionalProperties: true,
        not: { anyOf: [{ required: ["bundle"] }, { required: ["opaque"] }] },
        properties: {
          defaults: defaultSurfacesSchema(),
          skills: fixedSkillOutputSelectionSchema(),
        },
        type: "object",
      },
    ],
  };
}

function pluginTargetOverrideSchema(target: (typeof TARGET_NAMES)[number]): SchemaJsonRecord {
  const objectSchema: SchemaJsonRecord = target === "claude"
    ? {
        additionalProperties: true,
        properties: {
          defaults: defaultSurfacesSchema(),
          bundle: {
            ...strictObjectSchema({
              path: {
                description:
                  "Exact workspace-relative root for this plugin's complete Claude bundle, without leading or trailing whitespace.",
                pattern:
                  "^(?!\\s)(?![\\s\\S]*\\s$)(?!/)(?![A-Za-z]:)(?!.*\\\\)(?!.*//)(?!.*(?:^|/)\\.\\.(?:/|$))(?!.*(?:^|/)\\.(?:/|$))[^/]+(?:/[^/]+)*$",
                type: "string",
              },
            }),
            required: ["path"],
          },
          opaque: opaqueIslandDirectoriesSchema(),
          skills: fixedSkillOutputSelectionSchema(),
        },
        type: "object",
      }
    : {
        additionalProperties: true,
        not: { required: ["bundle"] },
        properties: {
          defaults: defaultSurfacesSchema(),
          opaque: opaqueIslandDirectoriesSchema(),
          skills: fixedSkillOutputSelectionSchema(),
        },
        type: "object",
      };
  return {
    anyOf: [{ type: "boolean" }, objectSchema],
  };
}

function opaqueIslandDirectoriesSchema(): SchemaJsonRecord {
  return arraySchema({
    description: "Directory relative to this plugin's provider island; all contained files are copied byte-for-byte without document parsing.",
    pattern: "^(?!\\s)(?![\\s\\S]*\\s$)(?!/)(?![A-Za-z]:)(?!.*[\\\\\\u0000-\\u001f\\u007f])(?!.*//)(?!.*(?:^|/)\\.\\.(?:/|$))(?!.*(?:^|/)\\.(?:/|$))[^/]+(?:/[^/]+)*$",
    type: "string",
  }, { uniqueItems: true });
}

function fixedSkillOutputSelectionSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      { type: "boolean" },
      arraySchema({ type: "string" }),
      {
        additionalProperties: true,
        not: { required: ["path"] },
        properties: {
          enabled: { type: "boolean" },
          include: arraySchema({ type: "string" }),
        },
        type: "object",
      },
    ],
  };
}

function draftSelectorsSchema(pattern: string): SchemaJsonRecord {
  return arraySchema(
    {
      minLength: 1,
      pattern,
      type: "string",
    },
    { uniqueItems: true }
  );
}

function internalUseSelectorSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      { type: "boolean" },
      arraySchema(nonEmptyStringSchema(), { uniqueItems: true }),
    ],
  };
}

function internalUseByPluginSchema(): SchemaJsonRecord {
  return {
    additionalProperties: internalUseSelectorSchema(),
    type: "object",
  };
}

function internalUseDraftsByPluginSchema(): SchemaJsonRecord {
  return {
    additionalProperties: {
      anyOf: [
        internalUseSelectorSchema(),
        { enum: ["only", "override"], type: "string" },
      ],
    },
    type: "object",
  };
}

function workspacePluginsSchema(): SchemaJsonRecord {
  const targetOutputProperties = Object.fromEntries(
    TARGET_NAMES.map((target) => [target, packageOutputTargetSchema()])
  );
  return strictObjectSchema({
    internal_use: {
      anyOf: [
        { type: "boolean" },
        strictObjectSchema({
          drafts: internalUseDraftsByPluginSchema(),
          plugins: internalUseSelectorSchema(),
          skills: internalUseByPluginSchema(),
        }),
      ],
    },
    output: {
      anyOf: [
        packageOutputPathSchema(),
        strictObjectSchema({
          path: packageOutputPathSchema(),
          ...targetOutputProperties,
        }),
      ],
    },
  });
}

function packageOutputTargetSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      packageOutputPathSchema(),
      strictObjectSchema({
        combine: { type: "boolean" },
        name: nonEmptyStringSchema(),
        path: packageOutputPathSchema(),
      }),
    ],
  };
}

function packageOutputPathSchema(): SchemaJsonRecord {
  return {
    minLength: 1,
    pattern: PACKAGE_OUTPUT_PATH_PATTERN,
    type: "string",
  };
}

function sourceOutputsSchema(): SchemaJsonRecord {
  return {
    additionalProperties: true,
    properties: {
      plugins: {
        additionalProperties: true,
        properties: Object.fromEntries(TARGET_NAMES.map((target) => [target, { type: "string", pattern: "\\S" }])),
        type: "object",
      },
      skills: {
        additionalProperties: true,
        allOf: TARGET_NAMES.map((target) => ({ not: { required: [target] } })),
        type: "object",
      },
    },
    type: "object",
  };
}

function agentTargetOverrideSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      { type: "boolean" },
      {
        additionalProperties: true,
        not: { required: ["opaque"] },
        properties: {
          skills: arraySchema({
            anyOf: [
              nonEmptyStringSchema(),
              {
                ...strictObjectSchema({
                  native: {
                    pattern: PROVIDER_NATIVE_REFERENCE_NAME_PATTERN,
                    type: "string",
                  },
                }),
                required: ["native"],
              },
            ],
          }),
        },
        type: "object",
      },
    ],
  };
}

function ruleCodexOverrideSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      { type: "boolean" },
      {
        not: {
          anyOf: [
            { properties: { mode: { const: "symlink" } }, required: ["mode"] },
            { required: ["opaque"] },
          ],
        },
        type: "object",
      },
    ],
  };
}

function reportKindSchema(
  kind: (typeof REPORT_KINDS)[number],
  payload: SchemaJsonRecord,
  command?: string,
  requiresRepositoryState = false
): SchemaJsonRecord {
  return {
    properties: {
      kind: { const: kind, type: "string" },
      payload,
      ...(command === undefined
        ? {}
        : {
            result: {
              properties: {
                command: { const: command, type: "string" },
                exitCode: { maximum: 4 },
              },
              required: ["command"],
            },
          }),
      ...(requiresRepositoryState
        ? {
            workspace: {
              properties: {
                repository: {
                  required: ["commit", "dirty", "identity"],
                },
              },
              required: ["repository"],
            },
          }
        : {}),
    },
    required: ["kind", "payload"],
  };
}

function reportOperationPayloadSchema(): SchemaJsonRecord {
  return strictObjectSchema({});
}

function reportCodeSchema(): SchemaJsonRecord {
  return {
    maxLength: 96,
    pattern: "^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$",
    type: "string",
  };
}

function reportRelativeIdSchema(): SchemaJsonRecord {
  return {
    maxLength: 256,
    pattern: REPORT_RELATIVE_ID_PATTERN,
    type: "string",
  };
}

function reportRelativePathListSchema(): SchemaJsonRecord {
  return arraySchema(
    { maxLength: 512, pattern: REPORT_RELATIVE_PATH_PATTERN, type: "string" },
    { maxItems: 200, uniqueItems: true }
  );
}

function reportSha256Schema(): SchemaJsonRecord {
  return { pattern: "^[0-9a-f]{64}$", type: "string" };
}

function reportBoundedCountSchema(): SchemaJsonRecord {
  return { maximum: 1_000_000, minimum: 0, type: "integer" };
}

function reportPhaseStatusSchema(): SchemaJsonRecord {
  return enumSchema(["failed", "not-run", "passed", "skipped"]);
}

function reportPhaseSummarySchema(): SchemaJsonRecord {
  return requiredObjectSchema(
    {
      count: reportBoundedCountSchema(),
      status: reportPhaseStatusSchema(),
    },
    ["count", "status"]
  );
}

function reportEvidenceDescriptorSchema(): SchemaJsonRecord {
  return requiredObjectSchema(
    {
      available: { type: "boolean" },
      bytes: nonNegativeSafeIntegerSchema(),
      entries: reportBoundedCountSchema(),
      id: reportRelativeIdSchema(),
      sha256: reportSha256Schema(),
    },
    ["available", "bytes", "entries", "id", "sha256"]
  );
}

function reportRenderResultCountsSchema(): SchemaJsonRecord {
  return requiredObjectSchema(
    {
      failed: reportBoundedCountSchema(),
      rendered: reportBoundedCountSchema(),
      skipped: reportBoundedCountSchema(),
      unsupported: reportBoundedCountSchema(),
    },
    ["failed", "rendered", "skipped", "unsupported"]
  );
}

function reportIdListSchema(): SchemaJsonRecord {
  return arraySchema(reportRelativeIdSchema(), {
    maxItems: 200,
    uniqueItems: true,
  });
}

function reportCodeListSchema(): SchemaJsonRecord {
  return arraySchema(reportCodeSchema(), {
    maxItems: 200,
    uniqueItems: true,
  });
}

function reportListCountsSchema(keys: readonly string[]): SchemaJsonRecord {
  return requiredObjectSchema(
    Object.fromEntries(keys.map((key) => [key, reportBoundedCountSchema()])),
    keys
  );
}

function reportSkillCoalescingSchema(): SchemaJsonRecord {
  const path = { type: "string", pattern: MIGRATION_LOCATION_PATTERN, maxLength: 256 };
  return arraySchema(requiredObjectSchema({
    destination: path, sources: arraySchema(path, { maxItems: 200, uniqueItems: true }),
    selectedSource: path, status: { enum: ["compatible", "conflict"] },
    reason: { type: "string", minLength: 1, maxLength: 1024 },
  }, ["destination", "sources", "status", "reason"]));
}

function reportAdoptionPayloadSchema(): SchemaJsonRecord {
  return requiredObjectSchema(
    {
      behavior: reportListCountsSchema(["lost", "normalized", "preserved", "review", "unsupported"]),
      capabilityAssessments: arraySchema(importCapabilityAssessmentSchema(TARGET_NAMES)),
      normalizations: arraySchema(importNormalizationSchema(TARGET_NAMES)),
      alreadyAdopted: { type: "boolean" },
      skillCoalescing: reportSkillCoalescingSchema(),
      pluginCoalescing: reportSkillCoalescingSchema(),
      candidateIds: reportIdListSchema(),
      cutover: requiredObjectSchema({ paths: reportRelativePathListSchema(), total: reportBoundedCountSchema() }, ["paths", "total"]),
      destinations: reportIdListSchema(),
      diagnosticCodes: reportCodeListSchema(),
      importedUnitIds: reportIdListSchema(),
      guidancePaths: reportIdListSchema(),
      isolatedOutput: reportEvidenceDescriptorSchema(),
      listCounts: reportListCountsSchema([
        "candidateIds",
        "destinations",
        "importedUnitIds",
      ]),
      migrationFlagCodes: reportCodeListSchema(),
      phases: requiredObjectSchema(
        {
          build: reportPhaseSummarySchema(),
          import: reportPhaseSummarySchema(),
          lint: reportPhaseSummarySchema(),
          setup: reportPhaseSummarySchema(),
        },
        ["build", "import", "lint", "setup"]
      ),
      renderResults: reportRenderResultCountsSchema(),
    },
    [
      "alreadyAdopted",
      "candidateIds",
      "destinations",
      "diagnosticCodes",
      "importedUnitIds",
      "listCounts",
      "migrationFlagCodes",
      "phases",
      "renderResults",
    ]
  );
}

function reportImportPayloadSchema(): SchemaJsonRecord {
  return requiredObjectSchema(
    {
      capabilityAssessments: arraySchema(importCapabilityAssessmentSchema(TARGET_NAMES)),
      normalizations: arraySchema(importNormalizationSchema(TARGET_NAMES)),
      destinations: reportIdListSchema(),
      diagnosticCodes: reportCodeListSchema(),
      fields: requiredObjectSchema(
        {
          inferred: reportBoundedCountSchema(),
          preserved: reportBoundedCountSchema(),
          unsupported: reportBoundedCountSchema(),
        },
        ["inferred", "preserved", "unsupported"]
      ),
      fileCount: reportBoundedCountSchema(),
      importedUnitIds: reportIdListSchema(),
      listCounts: reportListCountsSchema([
        "destinations",
        "importedUnitIds",
      ]),
      partial: { type: "boolean" },
      requestedKind: enumSchema([
        "auto",
        "plugin",
        "plugins",
        "skill",
        "skills",
      ]),
      requestedProvider: enumSchema(["agents", ...TARGET_NAMES, "skillset"]),
      renderResults: reportRenderResultCountsSchema(),
      warningCodes: reportCodeListSchema(),
    },
    [
      "destinations",
      "diagnosticCodes",
      "fields",
      "fileCount",
      "importedUnitIds",
      "listCounts",
      "partial",
      "requestedKind",
      "renderResults",
      "warningCodes",
    ]
  );
}

function reportExternalFixturePayloadSchema(): SchemaJsonRecord {
  const phaseSchema = {
    ...requiredObjectSchema(
      {
        exitClass: enumSchema([
          "command-failure",
          "not-run",
          "signal",
          "success",
          "timeout",
        ]),
        status: reportPhaseStatusSchema(),
      },
      ["exitClass", "status"]
    ),
    oneOf: [
      {
        properties: {
          exitClass: { const: "success" },
          status: { const: "passed" },
        },
        required: ["exitClass", "status"],
      },
      {
        properties: {
          exitClass: { const: "not-run" },
          status: { enum: ["not-run", "skipped"] },
        },
        required: ["exitClass", "status"],
      },
      {
        properties: {
          exitClass: { enum: ["command-failure", "signal", "timeout"] },
          status: { const: "failed" },
        },
        required: ["exitClass", "status"],
      },
    ],
  };
  const payloadSchema = requiredObjectSchema(
    {
      evidence: arraySchema(reportEvidenceDescriptorSchema(), {
        maxItems: 40,
      }),
      fixture: requiredObjectSchema(
        {
          manifestEntryCount: reportBoundedCountSchema(),
          manifestEntrySha256: {
            ...reportSha256Schema(),
            description:
              "SHA-256 over canonical UTF-8 JSON of the parsed selected manifest entry after default-target expansion and fixed key ordering.",
          },
          manifestSha256: {
            ...reportSha256Schema(),
            description: "SHA-256 over the manifest's raw file bytes.",
          },
          name: {
            maxLength: 160,
            pattern: "^[a-z0-9][a-z0-9._-]*$",
            type: "string",
          },
          pinnedCommit: { pattern: "^[0-9a-f]{40}$", type: "string" },
          repository: {
            maxLength: 512,
            pattern: REPORT_REPOSITORY_IDENTITY_PATTERN,
            type: "string",
          },
          targets: arraySchema(enumSchema([...TARGET_NAMES]), {
            maxItems: TARGET_NAMES.length,
            minItems: 1,
            uniqueItems: true,
          }),
        },
        [
          "manifestEntryCount",
          "manifestEntrySha256",
          "manifestSha256",
          "name",
          "pinnedCommit",
          "repository",
          "targets",
        ]
      ),
      pipelinePassed: { type: "boolean" },
      runtime: requiredObjectSchema(
        {
          bunVersion: semverStringSchema(),
        },
        ["bunVersion"]
      ),
      phases: requiredObjectSchema(
        Object.fromEntries(
          REPORT_EXTERNAL_FIXTURE_PHASES.map((phase) => [phase, phaseSchema])
        ),
        REPORT_EXTERNAL_FIXTURE_PHASES
      ),
      summaries: requiredObjectSchema(
        {
          comparisonDifferences: reportBoundedCountSchema(),
          importedUnits: reportBoundedCountSchema(),
          migrationFlags: reportBoundedCountSchema(),
          renderResults: reportRenderResultCountsSchema(),
          surveyCandidates: reportBoundedCountSchema(),
        },
        [
          "comparisonDifferences",
          "importedUnits",
          "migrationFlags",
          "renderResults",
          "surveyCandidates",
        ]
      ),
    },
    ["evidence", "fixture", "phases", "pipelinePassed", "runtime", "summaries"]
  );
  return {
    ...payloadSchema,
    oneOf: [
      {
        properties: {
          phases: {
            properties: Object.fromEntries(
              REPORT_EXTERNAL_FIXTURE_PHASES.map((phase) => [
                phase,
                {
                  properties: {
                    exitClass: { const: "success" },
                    status: { const: "passed" },
                  },
                },
              ])
            ),
          },
          pipelinePassed: { const: true },
        },
      },
      {
        properties: {
          phases: {
            anyOf: REPORT_EXTERNAL_FIXTURE_PHASES.map((phase) => ({
              properties: {
                [phase]: {
                  properties: {
                    status: { enum: ["failed", "not-run", "skipped"] },
                  },
                },
              },
            })),
          },
          pipelinePassed: { const: false },
        },
      },
    ],
  };
}

function nonEmptyStringSchema(): SchemaJsonRecord {
  return { minLength: 1, type: "string" };
}

/** For values whose validator trims before it checks for content. */
function nonBlankStringSchema(): SchemaJsonRecord {
  return { ...nonEmptyStringSchema(), pattern: "\\S" };
}

function nonNegativeSafeIntegerSchema(): SchemaJsonRecord {
  return {
    maximum: Number.MAX_SAFE_INTEGER,
    minimum: 0,
    type: "integer",
  };
}

function selectorSchema(): SchemaJsonRecord {
  return {
    anyOf: [
      { const: true, type: "boolean" },
      arraySchema(nonEmptyStringSchema(), { minItems: 1, uniqueItems: true }),
    ],
  };
}

/** Object schema that declares known properties and permits additional keys. */
function openObjectSchema(
  properties: Record<string, SchemaJsonRecord>
): SchemaJsonRecord {
  return {
    additionalProperties: true,
    properties,
    type: "object",
  };
}

function arraySchema(
  items: SchemaJsonRecord,
  extras: SchemaJsonRecord = {}
): SchemaJsonRecord {
  return {
    items,
    type: "array",
    ...extras,
  };
}

function enumSchema(values: readonly string[]): SchemaJsonRecord {
  return {
    enum: [...values],
    type: "string",
  };
}
