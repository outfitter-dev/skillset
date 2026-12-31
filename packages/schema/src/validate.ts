import { isActivationCapability } from "./activation-readiness";
import { validateConfigDefaults } from "./validate-defaults";
import {
  WORKSPACE_KEYS,
  AGENT_FRONTMATTER_KEYS,
  ALLOWED_TOOLS_TARGET_KEYS,
  CLI_EVENT_SCHEMA_VERSION,
  CLI_RESULT_SCHEMA_VERSION,
  COMPILE_BUILD_MODES,
  CODEX_MARKETPLACE_AUTHENTICATION_POLICIES,
  CODEX_MARKETPLACE_INSTALLATION_POLICIES,
  CODEX_MARKETPLACE_INTERFACE_KEYS,
  CODEX_MARKETPLACE_PRODUCT_INPUTS,
  CODEX_MARKETPLACE_SOURCE_KINDS,
  INSTRUCTION_FRONT_PAGE_DESTINATIONS,
  PACKAGE_OUTPUT_PATH_PATTERN,
  PLUGIN_DRAFT_SELECTOR_PATTERN,
  PLUGIN_CONFIG_KEYS,
  RENDERED_METADATA_SCHEMA_KEY,
  RENDERED_METADATA_SCHEMA_VERSION,
  ROOT_SOURCE_MANIFEST_KEYS,
  ROOT_DRAFT_SELECTOR_PATTERN,
  SESSION_START_HOOK_MODES,
  SINGLE_FILE_ROOT_CONFIG_KEYS,
  SPLIT_WORKSPACE_CONFIG_KEYS,
  SOURCE_LICENSE_IDS,
  SOURCE_LICENSE_NONE,
  SOURCE_METADATA_KEYS,
  SKILL_TOP_LEVEL_IDENTITY_FIELDS,
  SOURCE_LISTING_KEYS,
  SOURCE_UNIT_SELECTOR_PATTERN,
  TARGET_NAMES,
  UNSUPPORTED_DESTINATION_POLICIES,
} from "./contracts";
import { isSchemaRecord } from "./json";
import type {
  SchemaJsonRecord,
  SchemaJsonValue,
  SkillsetSchemaDiagnostic,
  SkillsetSkillEvalValidationContext,
  SkillsetSchemaValidationResult,
} from "./types";
import {
  ADAPTIVE_HOOK_SCRIPT_PREFIX_PATTERN,
  ADAPTIVE_HOOK_UNSAFE_RELATIVE_PATH_PATTERN,
  SOURCE_PRESENTATION_FIELD_TYPES,
  createSemverRegExp,
  isMcpRelease,
  formatList,
  isProviderNativeReferenceName,
  isWorkspaceId,
} from "./value-contracts";

type KeySet = ReadonlySet<string>;

const singleFileRootConfigKeys = new Set<string>(SINGLE_FILE_ROOT_CONFIG_KEYS);
const splitWorkspaceConfigKeys = new Set<string>(SPLIT_WORKSPACE_CONFIG_KEYS);
const rootSourceManifestKeys = new Set<string>(ROOT_SOURCE_MANIFEST_KEYS);
const pluginConfigKeys = new Set<string>(PLUGIN_CONFIG_KEYS);
const sourceMetadataKeys = new Set<string>(SOURCE_METADATA_KEYS);
const sourceListingKeys = new Set<string>(SOURCE_LISTING_KEYS);
const agentFrontmatterKeys = new Set<string>(AGENT_FRONTMATTER_KEYS);
const targetNames = new Set<string>(TARGET_NAMES);
const allowedToolsTargetKeys = new Set<string>(ALLOWED_TOOLS_TARGET_KEYS);
const targetListText = formatList(TARGET_NAMES);
const compileBuildModes = new Set<string>(COMPILE_BUILD_MODES);
const sessionStartHookModes = new Set<string>(SESSION_START_HOOK_MODES);
const unsupportedDestinationPolicies = new Set<string>(
  UNSUPPORTED_DESTINATION_POLICIES
);
const instructionFrontPageDestinations = new Set<string>(
  INSTRUCTION_FRONT_PAGE_DESTINATIONS
);
const packageOutputPathPattern = new RegExp(PACKAGE_OUTPUT_PATH_PATTERN);
const pluginDraftSelectorPattern = new RegExp(PLUGIN_DRAFT_SELECTOR_PATTERN);
const rootDraftSelectorPattern = new RegExp(ROOT_DRAFT_SELECTOR_PATTERN);
const sourceLicenseValues = new Set<string>([
  ...SOURCE_LICENSE_IDS,
  SOURCE_LICENSE_NONE,
]);
const toolsPolicyKeys = new Set<string>([
  ...TARGET_NAMES,
  "mcp",
  "read",
  "search",
  "shell",
  "write",
]);
const toolsProviderKeys = new Set<string>([
  "allow",
  "deny",
  "mcp",
  "read",
  "search",
  "shell",
  "write",
]);
const semverPattern = createSemverRegExp();
const fullGitShaPattern = /^[0-9a-f]{40}$/;
const safeGitRefPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const codexMarketplaceSourceKinds = new Set<string>(
  CODEX_MARKETPLACE_SOURCE_KINDS
);
const codexMarketplaceInstallationPolicies = new Set<string>(
  CODEX_MARKETPLACE_INSTALLATION_POLICIES
);
const codexMarketplaceAuthenticationPolicies = new Set<string>(
  CODEX_MARKETPLACE_AUTHENTICATION_POLICIES
);
const codexMarketplaceProductInputs = new Set<string>(
  CODEX_MARKETPLACE_PRODUCT_INPUTS
);
const codexMarketplaceInterfaceKeys = new Set<string>(
  CODEX_MARKETPLACE_INTERFACE_KEYS
);

export function validateCliResult(
  value: unknown,
  root = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        root,
        "schema/cli-result/type",
        "CLI result must be an object"
      ),
    ]);
  checkAllowedKeys(
    value,
    new Set([
      "changes",
      "command",
      "data",
      "diagnostics",
      "exitCode",
      "kind",
      "meta",
      "ok",
      "schemaVersion",
    ]),
    root,
    "schema/cli-result/key",
    diagnostics
  );
  checkRequiredNonEmptyString(
    value.command,
    `${root}.command`,
    "schema/cli-result/command",
    diagnostics
  );
  checkRequiredNonEmptyString(
    value.kind,
    `${root}.kind`,
    "schema/cli-result/kind",
    diagnostics
  );
  if (value.schemaVersion !== CLI_RESULT_SCHEMA_VERSION)
    diagnostics.push(
      diagnostic(
        `${root}.schemaVersion`,
        "schema/cli-result/version",
        `schemaVersion must be ${CLI_RESULT_SCHEMA_VERSION}`
      )
    );
  if (typeof value.ok !== "boolean")
    diagnostics.push(
      diagnostic(`${root}.ok`, "schema/cli-result/ok", "ok must be a boolean")
    );
  if (!Number.isInteger(value.exitCode) || Number(value.exitCode) < 0)
    diagnostics.push(
      diagnostic(
        `${root}.exitCode`,
        "schema/cli-result/exit-code",
        "exitCode must be a non-negative integer"
      )
    );
  if (
    typeof value.ok === "boolean" &&
    Number.isInteger(value.exitCode) &&
    value.ok !== (value.exitCode === 0)
  )
    diagnostics.push(
      diagnostic(
        root,
        "schema/cli-result/state",
        "ok must be true exactly when exitCode is zero"
      )
    );
  for (const key of ["data", "meta"] as const)
    if (!isSchemaRecord(value[key]))
      diagnostics.push(
        diagnostic(
          `${root}.${key}`,
          "schema/cli-result/object",
          `${key} must be an object`
        )
      );
  if (!Array.isArray(value.changes))
    diagnostics.push(
      diagnostic(
        `${root}.changes`,
        "schema/cli-result/array",
        "changes must be an array"
      )
    );
  else
    for (const [index, item] of value.changes.entries())
      checkCliChange(item, `${root}.changes[${index}]`, diagnostics);
  if (!Array.isArray(value.diagnostics))
    diagnostics.push(
      diagnostic(
        `${root}.diagnostics`,
        "schema/cli-result/array",
        "diagnostics must be an array"
      )
    );
  else
    for (const [index, item] of value.diagnostics.entries())
      checkCliDiagnostic(item, `${root}.diagnostics[${index}]`, diagnostics);
  return result(diagnostics);
}

export function validateCliEvent(
  value: unknown,
  root = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(root, "schema/cli-event/type", "CLI event must be an object"),
    ]);
  checkAllowedKeys(
    value,
    new Set(["command", "data", "event", "schemaVersion", "sequence"]),
    root,
    "schema/cli-event/key",
    diagnostics
  );
  checkRequiredNonEmptyString(
    value.command,
    `${root}.command`,
    "schema/cli-event/command",
    diagnostics
  );
  checkRequiredNonEmptyString(
    value.event,
    `${root}.event`,
    "schema/cli-event/event",
    diagnostics
  );
  if (value.schemaVersion !== CLI_EVENT_SCHEMA_VERSION)
    diagnostics.push(
      diagnostic(
        `${root}.schemaVersion`,
        "schema/cli-event/version",
        `schemaVersion must be ${CLI_EVENT_SCHEMA_VERSION}`
      )
    );
  if (!Number.isInteger(value.sequence) || Number(value.sequence) < 1)
    diagnostics.push(
      diagnostic(
        `${root}.sequence`,
        "schema/cli-event/sequence",
        "sequence must be a positive integer"
      )
    );
  if (!isSchemaRecord(value.data))
    diagnostics.push(
      diagnostic(
        `${root}.data`,
        "schema/cli-event/data",
        "data must be an object"
      )
    );
  return result(diagnostics);
}

function checkCliDiagnostic(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/cli-result/diagnostic",
        "diagnostic must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["code", "column", "help", "line", "message", "path", "severity"]),
    path,
    "schema/cli-result/diagnostic-key",
    diagnostics
  );
  checkRequiredNonEmptyString(
    value.code,
    `${path}.code`,
    "schema/cli-result/diagnostic-code",
    diagnostics
  );
  checkRequiredNonEmptyString(
    value.message,
    `${path}.message`,
    "schema/cli-result/diagnostic-message",
    diagnostics
  );
  for (const key of ["help", "path"] as const) {
    checkOptionalNonEmptyString(
      value[key],
      `${path}.${key}`,
      "schema/cli-result/diagnostic-string",
      diagnostics
    );
  }
  for (const key of ["column", "line"] as const) {
    if (
      value[key] !== undefined &&
      (!Number.isInteger(value[key]) || Number(value[key]) < 1)
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          "schema/cli-result/diagnostic-position",
          `${key} must be a positive integer`
        )
      );
    }
  }
  if (!new Set(["error", "info", "warning"]).has(String(value.severity)))
    diagnostics.push(
      diagnostic(
        `${path}.severity`,
        "schema/cli-result/diagnostic-severity",
        "severity must be error, info, or warning"
      )
    );
}

function checkCliChange(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(path, "schema/cli-result/change", "change must be an object")
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["action", "path", "reason", "state"]),
    path,
    "schema/cli-result/change-key",
    diagnostics
  );
  checkRequiredNonEmptyString(
    value.path,
    `${path}.path`,
    "schema/cli-result/change-path",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.reason,
    `${path}.reason`,
    "schema/cli-result/change-reason",
    diagnostics
  );
  if (
    !new Set(["create", "delete", "move", "update"]).has(String(value.action))
  )
    diagnostics.push(
      diagnostic(
        `${path}.action`,
        "schema/cli-result/change-action",
        "action must be create, delete, move, or update"
      )
    );
  if (
    !new Set(["planned", "refused", "skipped", "written"]).has(
      String(value.state)
    )
  )
    diagnostics.push(
      diagnostic(
        `${path}.state`,
        "schema/cli-result/change-state",
        "state must be planned, refused, skipped, or written"
      )
    );
}

export function validateWorkspaceConfig(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  return validateConfigContext(value, path, {
    code: "workspace-config",
    keys: singleFileRootConfigKeys,
    label: "workspace config",
    supportsBundleDestinations: false,
    supportsCompile: true,
    supportsHooks: false,
    supportsMarketplaces: true,
    supportsPluginFeatures: false,
    supportsSourceMetadata: true,
    supportsWorkspace: true,
  });
}

/** Validates a root `skillset.yaml` that combines workspace and source metadata. */
export function validateSingleFileRootConfig(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  return validateConfigContext(value, path, {
    code: "single-file-root-config",
    keys: singleFileRootConfigKeys,
    label: "single-file root config",
    supportsBundleDestinations: false,
    supportsCompile: true,
    supportsHooks: false,
    supportsMarketplaces: true,
    supportsPluginFeatures: false,
    supportsSourceMetadata: true,
    supportsWorkspace: true,
  });
}

/** Validates split-layout `.skillset/config.yaml` workspace configuration. */
export function validateSplitWorkspaceConfig(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  return validateConfigContext(value, path, {
    code: "split-workspace-config",
    keys: splitWorkspaceConfigKeys,
    label: "split workspace config",
    supportsBundleDestinations: false,
    supportsCompile: true,
    supportsHooks: false,
    supportsMarketplaces: true,
    supportsPluginFeatures: false,
    supportsSourceMetadata: false,
    supportsWorkspace: true,
  });
}

/** Validates split-layout root `.skillset/skillset.yaml` source metadata. */
export function validateRootSourceManifest(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        "schema/root-source-manifest/type",
        "root source manifest must be an object"
      ),
    ]);

  checkAllowedKeys(
    value,
    rootSourceManifestKeys,
    path,
    "schema/root-source-manifest/key",
    diagnostics
  );
  if (value.targets !== undefined) {
    diagnostics.push(
      diagnostic(
        `${path}.targets`,
        "schema/root-source-manifest/targets",
        "root source manifest must use compile.targets in the split workspace config instead of targets"
      )
    );
  }
  checkDependencies(
    value.dependencies,
    `${path}.dependencies`,
    "schema/root-source-manifest/dependencies",
    diagnostics
  );
  checkSourceMetadata(value.skillset, `${path}.skillset`, diagnostics);
  checkSupports(value.supports, `${path}.supports`, diagnostics);
  return result(diagnostics);
}

/** Validates a plugin `skillset.yaml` manifest. */
export function validatePluginConfig(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  return validateConfigContext(value, path, {
    code: "plugin-config",
    keys: pluginConfigKeys,
    label: "plugin config",
    supportsBundleDestinations: true,
    supportsCompile: false,
    supportsHooks: true,
    supportsMarketplaces: false,
    supportsPluginFeatures: true,
    supportsSourceMetadata: true,
    supportsWorkspace: false,
  });
}

interface ConfigValidationContext {
  readonly code: string;
  readonly keys: ReadonlySet<string>;
  readonly label: string;
  readonly supportsBundleDestinations: boolean;
  readonly supportsCompile: boolean;
  readonly supportsHooks: boolean;
  readonly supportsMarketplaces: boolean;
  readonly supportsPluginFeatures: boolean;
  readonly supportsSourceMetadata: boolean;
  readonly supportsWorkspace: boolean;
}

function validateConfigContext(
  value: unknown,
  path: string,
  context: ConfigValidationContext
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        `schema/${context.code}/type`,
        `${context.label} must be an object`
      ),
    ]);

  checkAllowedKeys(
    value,
    context.keys,
    path,
    `schema/${context.code}/key`,
    diagnostics
  );
  if (value.targets !== undefined) {
    diagnostics.push(
      diagnostic(
        `${path}.targets`,
        `schema/${context.code}/targets`,
        `${context.label} must use compile.targets instead of targets`
      )
    );
  }
  checkTargetBlock(
    value.claude,
    `${path}.claude`,
    `schema/${context.code}/target`,
    diagnostics
  );
  checkTargetBlock(
    value.codex,
    `${path}.codex`,
    `schema/${context.code}/target`,
    diagnostics
  );
  checkTargetBlock(
    value.cursor,
    `${path}.cursor`,
    `schema/${context.code}/target`,
    diagnostics
  );
  diagnostics.push(...validateConfigDefaults(value, path));
  checkTargetBundleDestinations(value, path, context, diagnostics);
  checkFixedSkillOutputSelections(
    value,
    path,
    `schema/${context.code}/skills`,
    diagnostics
  );
  if (context.supportsCompile)
    checkCompile(
      value.compile,
      `${path}.compile`,
      diagnostics,
      `schema/${context.code}`
    );
  if (value.drafts !== undefined)
    checkDraftSelectors(
      value.drafts,
      `${path}.drafts`,
      `schema/${context.code}/drafts`,
      diagnostics,
      context.supportsPluginFeatures
        ? pluginDraftSelectorPattern
        : rootDraftSelectorPattern
    );
  if (context.supportsCompile) {
    checkOptionalBoolean(
      value.internal_marker,
      `${path}.internal_marker`,
      `schema/${context.code}/internal-marker`,
      diagnostics
    );
    checkWorkspacePlugins(
      value.plugins,
      `${path}.plugins`,
      `schema/${context.code}/plugins`,
      diagnostics
    );
  }
  checkDependencies(
    value.dependencies,
    `${path}.dependencies`,
    `schema/${context.code}/dependencies`,
    diagnostics
  );
  if (context.supportsMarketplaces)
    checkMarketplaceCatalogs(
      value.marketplaces,
      `${path}.marketplaces`,
      diagnostics
    );
  if (context.supportsPluginFeatures) {
    checkPluginFeature(
      value.bin,
      `${path}.bin`,
      "schema/plugin-config/bin",
      diagnostics
    );
    checkPluginFeature(
      value.mcp,
      `${path}.mcp`,
      "schema/plugin-config/mcp",
      diagnostics
    );
  }
  if (context.supportsWorkspace) {
    checkWorkspace(value.workspace, `${path}.workspace`, diagnostics);
    checkWorkspaceChanges(value.changes, `${path}.changes`, diagnostics);
  }
  if (context.supportsSourceMetadata)
    checkSourceMetadata(value.skillset, `${path}.skillset`, diagnostics);
  checkSupports(value.supports, `${path}.supports`, diagnostics);
  if (context.supportsHooks)
    diagnostics.push(
      ...validateHookAttachmentsSource(value.hooks, `${path}.hooks`).diagnostics
    );
  return result(diagnostics);
}

export function validateTestDeclaration(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        "schema/test-declaration/type",
        "test declaration must be an object"
      ),
    ]);
  checkAllowedKeys(
    value,
    new Set(["activation", "checks", "select", "targets"]),
    path,
    "schema/test-declaration/key",
    diagnostics
  );
  if (!isSchemaRecord(value.checks)) {
    diagnostics.push(
      diagnostic(
        `${path}.checks`,
        "schema/test-declaration/checks",
        "test declaration checks must be an object"
      )
    );
  } else {
    checkTestChecks(value.checks, `${path}.checks`, diagnostics);
  }
  if (value.select !== undefined)
    checkTestSelection(value.select, `${path}.select`, diagnostics);
  if (value.targets !== undefined) {
    checkTargetNameArray(
      value.targets,
      `${path}.targets`,
      "schema/test-declaration/targets",
      diagnostics
    );
  }
  if (value.activation !== undefined) {
    if (!Array.isArray(value.activation)) {
      diagnostics.push(
        diagnostic(
          `${path}.activation`,
          "schema/test-declaration/activation",
          "activation must be an array"
        )
      );
    } else {
      for (const [index, probe] of value.activation.entries()) {
        checkTestActivationProbe(
          probe,
          `${path}.activation[${index}]`,
          diagnostics
        );
      }
    }
  }
  return result(diagnostics);
}

export function validateSkillEval(
  value: unknown,
  path = "$",
  context: SkillsetSkillEvalValidationContext = {}
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value)) {
    return result([
      diagnostic(
        path,
        "schema/skill-eval/type",
        "skill eval file must contain a JSON object"
      ),
    ]);
  }
  checkAllowedKeys(
    value,
    new Set(["evals", "skill_name"]),
    path,
    "schema/skill-eval/key",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.skill_name,
    `${path}.skill_name`,
    "schema/skill-eval/skill-name",
    diagnostics
  );
  if (value.skill_name === undefined) {
    diagnostics.push(
      diagnostic(
        `${path}.skill_name`,
        "schema/skill-eval/skill-name",
        "skill_name is required"
      )
    );
  } else if (
    context.skillName !== undefined &&
    value.skill_name !== context.skillName
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.skill_name`,
        "schema/skill-eval/skill-name",
        `skill_name ${value.skill_name} must match owning skill ${context.skillName}`
      )
    );
  }
  if (!Array.isArray(value.evals)) {
    diagnostics.push(
      diagnostic(
        `${path}.evals`,
        "schema/skill-eval/evals",
        "evals must be an array"
      )
    );
    return result(diagnostics);
  }

  const ids = new Set<number>();
  for (const [index, entry] of value.evals.entries()) {
    const entryPath = `${path}.evals[${index}]`;
    if (!isSchemaRecord(entry)) {
      diagnostics.push(
        diagnostic(
          entryPath,
          "schema/skill-eval/eval",
          "eval must be an object"
        )
      );
      continue;
    }
    checkAllowedKeys(
      entry,
      new Set([
        "expected_output",
        "expectations",
        "files",
        "id",
        "prompt",
        "skillset",
      ]),
      entryPath,
      "schema/skill-eval/eval-key",
      diagnostics
    );
    checkOptionalNonEmptyString(
      entry.prompt,
      `${entryPath}.prompt`,
      "schema/skill-eval/prompt",
      diagnostics
    );
    checkOptionalNonEmptyString(
      entry.expected_output,
      `${entryPath}.expected_output`,
      "schema/skill-eval/expected-output",
      diagnostics
    );
    if (entry.expectations !== undefined) {
      checkStringArray(
        entry.expectations,
        `${entryPath}.expectations`,
        "expectations",
        "schema/skill-eval/expectations",
        diagnostics,
        false,
        true
      );
    }
    if (entry.files !== undefined) {
      checkStringArray(
        entry.files,
        `${entryPath}.files`,
        "files",
        "schema/skill-eval/files",
        diagnostics,
        false,
        true
      );
      checkSkillEvalFiles(
        entry.files,
        `${entryPath}.files`,
        context,
        diagnostics
      );
    }
    checkSkillEvalExtension(
      entry.skillset,
      `${entryPath}.skillset`,
      diagnostics,
      context
    );
    if (entry.id === undefined) {
      diagnostics.push(
        diagnostic(
          `${entryPath}.id`,
          "schema/skill-eval/id",
          "eval id is required"
        )
      );
    } else if (
      typeof entry.id !== "number" ||
      !Number.isSafeInteger(entry.id)
    ) {
      diagnostics.push(
        diagnostic(
          `${entryPath}.id`,
          "schema/skill-eval/id",
          "eval id must be an integer"
        )
      );
    } else if (ids.has(entry.id)) {
      diagnostics.push(
        diagnostic(
          `${entryPath}.id`,
          "schema/skill-eval/id-duplicate",
          `duplicate eval id ${entry.id}`
        )
      );
    } else {
      ids.add(entry.id);
    }
    if (entry.prompt === undefined) {
      diagnostics.push(
        diagnostic(
          `${entryPath}.prompt`,
          "schema/skill-eval/prompt",
          "eval prompt is required"
        )
      );
    }
    if (entry.expected_output === undefined) {
      diagnostics.push(
        diagnostic(
          `${entryPath}.expected_output`,
          "schema/skill-eval/expected-output",
          "eval expected_output is required"
        )
      );
    }
  }
  return result(diagnostics);
}

function checkSkillEvalExtension(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[],
  context: SkillsetSkillEvalValidationContext
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/skill-eval/skillset",
        "skillset extension must be an object"
      )
    );
    return undefined;
  }
  checkAllowedKeys(
    value,
    new Set(["targets"]),
    path,
    "schema/skill-eval/skillset-key",
    diagnostics
  );
  if (value.targets !== undefined) {
    checkTargetNameArray(
      value.targets,
      `${path}.targets`,
      "schema/skill-eval/targets",
      diagnostics,
      "eval"
    );
    if (
      Array.isArray(value.targets) &&
      value.targets.every((target) => typeof target === "string")
    ) {
      if (context.targets !== undefined) {
        for (const target of value.targets) {
          if (!context.targets.includes(target)) {
            diagnostics.push(
              diagnostic(
                `${path}.targets`,
                "schema/skill-eval/target-unavailable",
                `eval target ${target} is not enabled for the owning skill`
              )
            );
          }
        }
      }
      return value.targets;
    }
  }
  return undefined;
}

function checkStringArray(
  value: SchemaJsonValue,
  path: string,
  name: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[],
  unique: boolean,
  allowEmpty = false
): void {
  if (
    !Array.isArray(value) ||
    (!allowEmpty && value.length === 0) ||
    value.some((item) => typeof item !== "string" || item.trim().length === 0)
  ) {
    diagnostics.push(
      diagnostic(
        path,
        code,
        `${name} must be a${allowEmpty ? "" : " non-empty"} string array`
      )
    );
    return;
  }
  if (unique && new Set(value).size !== value.length) {
    diagnostics.push(diagnostic(path, code, `${name} entries must be unique`));
  }
}

function checkSkillEvalFiles(
  value: SchemaJsonValue,
  path: string,
  context: SkillsetSkillEvalValidationContext,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!Array.isArray(value)) return;
  for (const [index, file] of value.entries()) {
    if (typeof file !== "string" || file.trim().length === 0) continue;
    const filePath = `${path}[${index}]`;
    if (
      file.startsWith("/") ||
      file.startsWith("\\") ||
      /^[A-Za-z]:[\\/]/.test(file) ||
      file.split(/[\\/]+/).includes("..")
    ) {
      diagnostics.push(
        diagnostic(
          filePath,
          "schema/skill-eval/file-path",
          "eval file must stay inside the skill root"
        )
      );
    } else if (context.files !== undefined && !context.files.has(file)) {
      diagnostics.push(
        diagnostic(
          filePath,
          "schema/skill-eval/file-missing",
          `eval file ${file} does not exist in the skill root`
        )
      );
    }
  }
}

function checkTestChecks(
  value: SchemaJsonRecord,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  checkAllowedKeys(
    value,
    new Set(["files", "pluginManifests", "projection"]),
    path,
    "schema/test-declaration/check-key",
    diagnostics
  );
  for (const key of ["pluginManifests", "projection"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "boolean") {
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          "schema/test-declaration/check",
          `${key} must be true or false`
        )
      );
    }
  }
  if (value.files !== undefined) {
    if (!Array.isArray(value.files) || value.files.length === 0) {
      diagnostics.push(
        diagnostic(
          `${path}.files`,
          "schema/test-declaration/check-files",
          "checks.files must be a non-empty array"
        )
      );
    } else {
      for (const [index, file] of value.files.entries()) {
        const filePath = `${path}.files[${index}]`;
        if (!isSchemaRecord(file)) {
          diagnostics.push(
            diagnostic(
              filePath,
              "schema/test-declaration/check-file",
              "file check must be an object"
            )
          );
          continue;
        }
        checkAllowedKeys(
          file,
          new Set(["contains", "path"]),
          filePath,
          "schema/test-declaration/check-file-key",
          diagnostics
        );
        checkOptionalNonEmptyString(
          file.path,
          `${filePath}.path`,
          "schema/test-declaration/check-file",
          diagnostics
        );
        if (file.path === undefined)
          diagnostics.push(
            diagnostic(
              `${filePath}.path`,
              "schema/test-declaration/check-file",
              "file check path is required"
            )
          );
        checkOptionalNonEmptyString(
          file.contains,
          `${filePath}.contains`,
          "schema/test-declaration/check-file",
          diagnostics
        );
      }
    }
  }
  if (
    value.files === undefined &&
    value.pluginManifests !== true &&
    value.projection !== true
  ) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/checks",
        "test checks must enable files, pluginManifests, or projection"
      )
    );
  }
}

function checkTestSelection(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/select",
        "test select must be an object"
      )
    );
    return;
  }
  if (Object.keys(value).length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/select",
        "test select must include agents, plugins, or skills"
      )
    );
  }
  checkAllowedKeys(
    value,
    new Set(["agents", "plugins", "skills"]),
    path,
    "schema/test-declaration/select-key",
    diagnostics
  );
  if (value.agents !== undefined)
    checkTestSelector(value.agents, `${path}.agents`, diagnostics);
  if (value.plugins !== undefined) {
    if (isSchemaRecord(value.plugins)) {
      if (Object.keys(value.plugins).length === 0) {
        diagnostics.push(
          diagnostic(
            `${path}.plugins`,
            "schema/test-declaration/select",
            "test plugin selector must include include or skills"
          )
        );
      }
      checkAllowedKeys(
        value.plugins,
        new Set(["include", "skills"]),
        `${path}.plugins`,
        "schema/test-declaration/select-key",
        diagnostics
      );
      if (value.plugins.include !== undefined)
        checkTestSelector(
          value.plugins.include,
          `${path}.plugins.include`,
          diagnostics
        );
      if (value.plugins.skills !== undefined)
        checkTestSelector(
          value.plugins.skills,
          `${path}.plugins.skills`,
          diagnostics
        );
    } else {
      checkTestSelector(value.plugins, `${path}.plugins`, diagnostics);
    }
  }
  if (value.skills !== undefined)
    checkTestSkillSelection(value.skills, `${path}.skills`, diagnostics);
}

function checkTestSkillSelection(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    checkTestSelector(value, path, diagnostics);
    return;
  }
  if (Object.keys(value).length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/select",
        "test skill selector must include primary or plugin"
      )
    );
  }
  checkAllowedKeys(
    value,
    new Set(["plugin", "primary"]),
    path,
    "schema/test-declaration/select-key",
    diagnostics
  );
  if (value.primary !== undefined)
    checkTestSelector(value.primary, `${path}.primary`, diagnostics);
  if (value.plugin !== undefined) {
    if (isSchemaRecord(value.plugin)) {
      if (Object.keys(value.plugin).length === 0) {
        diagnostics.push(
          diagnostic(
            `${path}.plugin`,
            "schema/test-declaration/select",
            "test plugin-skill selector must include at least one plugin"
          )
        );
      }
      for (const [plugin, selector] of Object.entries(value.plugin)) {
        if (selector !== undefined)
          checkTestSelector(selector, `${path}.plugin.${plugin}`, diagnostics);
      }
    } else {
      checkTestSelector(value.plugin, `${path}.plugin`, diagnostics);
    }
  }
}

function checkTestSelector(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === true) return;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((item) => typeof item !== "string" || item.trim().length === 0)
  ) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/select",
        "test selector must be true or a non-empty string array"
      )
    );
    return;
  }
  if (new Set(value).size !== value.length) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/select",
        "test selector entries must be unique"
      )
    );
  }
}

function checkTestActivationProbe(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/activation",
        "activation probe must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["expect", "name", "prompt", "promptFile", "runtime", "targets"]),
    path,
    "schema/test-declaration/activation-key",
    diagnostics
  );
  const hasPrompt =
    typeof value.prompt === "string" && value.prompt.trim().length > 0;
  const hasPromptFile =
    typeof value.promptFile === "string" && value.promptFile.trim().length > 0;
  if (hasPrompt === hasPromptFile) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/prompt",
        "activation probe must name exactly one of prompt or promptFile"
      )
    );
  }
  if (value.promptFile !== undefined && hasPromptFile) {
    const promptFile = String(value.promptFile);
    if (
      promptFile.startsWith("/") ||
      /^[A-Za-z]:[\\/]/.test(promptFile) ||
      promptFile.split(/[\\/]+/).includes("..")
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.promptFile`,
          "schema/test-declaration/prompt-file",
          "test promptFile must stay inside the source root"
        )
      );
    }
  }
  if (!isSchemaRecord(value.expect)) {
    diagnostics.push(
      diagnostic(
        `${path}.expect`,
        "schema/test-declaration/expect",
        "activation expectation must be an object"
      )
    );
  } else {
    checkAllowedKeys(
      value.expect,
      new Set(["agent", "plugin", "skill"]),
      `${path}.expect`,
      "schema/test-declaration/expect-key",
      diagnostics
    );
    const expected = [
      value.expect.agent,
      value.expect.plugin,
      value.expect.skill,
    ].filter((item) => typeof item === "string" && item.trim().length > 0);
    if (expected.length !== 1) {
      diagnostics.push(
        diagnostic(
          `${path}.expect`,
          "schema/test-declaration/expect",
          "activation expectation must name exactly one of agent, plugin, or skill"
        )
      );
    }
  }
  if (value.targets !== undefined) {
    checkTargetNameArray(
      value.targets,
      `${path}.targets`,
      "schema/test-declaration/targets",
      diagnostics
    );
  }
  if (value.runtime !== undefined)
    checkTestRuntime(value.runtime, `${path}.runtime`, diagnostics);
}

function checkTestRuntime(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/test-declaration/runtime",
        "runtime must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["claims", "claude", "expect", "timeoutMs"]),
    path,
    "schema/test-declaration/runtime-key",
    diagnostics
  );
  if (value.claims !== undefined) {
    checkActivationProofClaims(
      value.claims,
      `${path}.claims`,
      "schema/test-declaration/runtime-claims",
      diagnostics
    );
  }
  if (!isSchemaRecord(value.expect)) {
    diagnostics.push(
      diagnostic(
        `${path}.expect`,
        "schema/test-declaration/runtime-expect",
        "runtime expect must be an object"
      )
    );
  } else {
    checkAllowedKeys(
      value.expect,
      new Set(["contains", "notContains"]),
      `${path}.expect`,
      "schema/test-declaration/runtime-expect-key",
      diagnostics
    );
    for (const key of ["contains", "notContains"] as const) {
      const text = value.expect[key];
      if (text === undefined) continue;
      if (typeof text !== "string" || text.trim().length === 0) {
        diagnostics.push(
          diagnostic(
            `${path}.expect.${key}`,
            "schema/test-declaration/runtime-expect",
            `runtime expect ${key} must be a non-empty string; quote numbers and booleans`
          )
        );
      }
    }
    if (
      value.expect.contains === undefined &&
      value.expect.notContains === undefined
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.expect`,
          "schema/test-declaration/runtime-expect",
          "runtime expect must include contains or notContains"
        )
      );
    }
  }
  if (
    value.timeoutMs !== undefined &&
    (typeof value.timeoutMs !== "number" ||
      !Number.isSafeInteger(value.timeoutMs) ||
      value.timeoutMs <= 0)
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.timeoutMs`,
        "schema/test-declaration/runtime-timeout",
        "runtime timeoutMs must be a positive integer"
      )
    );
  }
  if (value.claude !== undefined) {
    if (!isSchemaRecord(value.claude)) {
      diagnostics.push(
        diagnostic(
          `${path}.claude`,
          "schema/test-declaration/runtime-claude",
          "runtime claude settings must be an object"
        )
      );
    } else {
      checkAllowedKeys(
        value.claude,
        new Set(["settingSources"]),
        `${path}.claude`,
        "schema/test-declaration/runtime-claude-key",
        diagnostics
      );
      if (
        !new Set(["isolated", "local", "project", "user"]).has(
          String(value.claude.settingSources)
        )
      ) {
        diagnostics.push(
          diagnostic(
            `${path}.claude.settingSources`,
            "schema/test-declaration/runtime-claude",
            "Claude runtime settingSources must be isolated, local, project, or user"
          )
        );
      }
    }
  }
}

function checkActivationProofClaims(
  value: SchemaJsonValue,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!Array.isArray(value) || value.length === 0) {
    diagnostics.push(
      diagnostic(path, code, "claims must be a non-empty array")
    );
    return;
  }
  const keys = new Set<string>();
  for (const [index, claim] of value.entries()) {
    const claimPath = `${path}[${index}]`;
    if (!isSchemaRecord(claim)) {
      diagnostics.push(diagnostic(claimPath, code, "claim must be an object"));
      continue;
    }
    checkAllowedKeys(
      claim,
      new Set(["capability", "subject"]),
      claimPath,
      `${code}-key`,
      diagnostics
    );
    const capability = claim.capability;
    const subject = claim.subject;
    if (!isActivationCapability(capability)) {
      diagnostics.push(
        diagnostic(
          `${claimPath}.capability`,
          code,
          "claim capability must be app, mcp-server, or plugin-dependency"
        )
      );
    }
    if (typeof subject !== "string" || subject.trim().length === 0) {
      diagnostics.push(
        diagnostic(
          `${claimPath}.subject`,
          code,
          "claim subject must be a non-empty string"
        )
      );
      continue;
    }
    if (typeof capability !== "string") continue;
    const key = `${capability}\0${subject.trim()}`;
    if (keys.has(key)) {
      diagnostics.push(
        diagnostic(
          claimPath,
          `${code}-duplicate`,
          `duplicate claim ${capability}:${subject.trim()}`
        )
      );
    }
    keys.add(key);
  }
}

function checkTargetNameArray(
  value: SchemaJsonValue,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[],
  subject = "test"
): void {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((item) => typeof item !== "string" || !targetNames.has(item))
  ) {
    diagnostics.push(
      diagnostic(
        path,
        code,
        `targets must be a non-empty array of ${targetListText}`
      )
    );
    return;
  }
  if (new Set(value).size !== value.length) {
    diagnostics.push(
      diagnostic(path, code, `${subject} targets must be unique`)
    );
  }
}

export function validateSourceMetadata(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (value !== undefined && !isSchemaRecord(value)) {
    return result([
      diagnostic(
        path,
        "schema/source-metadata/type",
        "skillset metadata must be an object"
      ),
    ]);
  }
  checkSourceMetadata(value, path, diagnostics);
  return result(diagnostics);
}

export function validateSkillFrontmatter(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        "schema/skill-frontmatter/type",
        "skill frontmatter must be an object"
      ),
    ]);
  checkRetiredTargetsKey(
    value,
    path,
    "schema/skill-frontmatter/key",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/skill-frontmatter/name",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.description,
    `${path}.description`,
    "schema/skill-frontmatter/description",
    diagnostics
  );
  checkCompatibility(value.compatibility, `${path}.compatibility`, diagnostics);
  checkOptionalNonEmptyString(
    value.summary,
    `${path}.summary`,
    "schema/skill-frontmatter/summary",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.title,
    `${path}.title`,
    "schema/skill-frontmatter/title",
    diagnostics
  );
  checkOptionalSemverString(
    value.version,
    `${path}.version`,
    "schema/skill-frontmatter/version",
    diagnostics
  );
  checkOptionalDialect(
    value.dialect,
    `${path}.dialect`,
    "schema/skill-frontmatter/dialect",
    diagnostics
  );
  checkTargetFeature(
    value.bin,
    `${path}.bin`,
    "schema/skill-frontmatter/bin",
    diagnostics
  );
  checkDependencies(
    value.dependencies,
    `${path}.dependencies`,
    "schema/skill-frontmatter/dependencies",
    diagnostics
  );
  checkSkillMetadata(
    value.metadata,
    `${path}.metadata`,
    "schema/skill-frontmatter/metadata",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.model,
    `${path}.model`,
    "schema/skill-frontmatter/model",
    diagnostics
  );
  checkTargetFeature(
    value.mcp,
    `${path}.mcp`,
    "schema/skill-frontmatter/mcp",
    diagnostics
  );
  checkOptionalStringOrPositiveInteger(
    value.schema,
    `${path}.schema`,
    "schema/skill-frontmatter/schema",
    diagnostics
  );
  checkTargetBlock(
    value.claude,
    `${path}.claude`,
    "schema/skill-frontmatter/target",
    diagnostics
  );
  checkTargetBlock(
    value.codex,
    `${path}.codex`,
    "schema/skill-frontmatter/target",
    diagnostics
  );
  checkTargetBlock(
    value.cursor,
    `${path}.cursor`,
    "schema/skill-frontmatter/target",
    diagnostics
  );
  checkHookAttachments(
    value.hooks,
    `${path}.hooks`,
    "schema/skill-frontmatter/hooks",
    diagnostics
  );
  checkImplicitInvocation(
    value.implicit_invocation,
    `${path}.implicit_invocation`,
    diagnostics
  );
  checkAllowedTools(value.allowed_tools, `${path}.allowed_tools`, diagnostics);
  if (value.tool_intent !== undefined) {
    diagnostics.push(
      diagnostic(
        `${path}.tool_intent`,
        "schema/skill-frontmatter/tool-intent-retired",
        `${path}.tool_intent is retired; use ${path}.tools`
      )
    );
  }
  checkToolsPolicy(value.tools, `${path}.tools`, diagnostics);
  checkSkillSourceMetadata(value.skillset, `${path}.skillset`, diagnostics);
  checkSupports(value.supports, `${path}.supports`, diagnostics);
  return result(diagnostics);
}

export function validateAgentFrontmatter(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        "schema/agent-frontmatter/type",
        "agent frontmatter must be an object"
      ),
    ]);
  checkAllowedKeys(
    value,
    agentFrontmatterKeys,
    path,
    "schema/agent-frontmatter/key",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/agent-frontmatter/name",
    diagnostics
  );
  if (value.description === undefined) {
    diagnostics.push(
      diagnostic(
        `${path}.description`,
        "schema/agent-frontmatter/description",
        "agent description is required"
      )
    );
  } else {
    checkOptionalNonEmptyString(
      value.description,
      `${path}.description`,
      "schema/agent-frontmatter/description",
      diagnostics
    );
  }
  checkOptionalNonEmptyString(
    value.initialPrompt,
    `${path}.initialPrompt`,
    "schema/agent-frontmatter/initialPrompt",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.model,
    `${path}.model`,
    "schema/agent-frontmatter/model",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.skills,
    `${path}.skills`,
    "schema/agent-frontmatter/skills",
    diagnostics
  );
  checkAgentTargetBlock(
    value.claude,
    `${path}.claude`,
    "schema/agent-frontmatter/target",
    diagnostics
  );
  checkAgentTargetBlock(
    value.codex,
    `${path}.codex`,
    "schema/agent-frontmatter/target",
    diagnostics
  );
  checkAgentTargetBlock(
    value.cursor,
    `${path}.cursor`,
    "schema/agent-frontmatter/target",
    diagnostics
  );
  checkHookAttachments(
    value.hooks,
    `${path}.hooks`,
    "schema/agent-frontmatter/hooks",
    diagnostics
  );
  checkOptionalObject(
    value.metadata,
    `${path}.metadata`,
    "schema/agent-frontmatter/metadata",
    diagnostics
  );
  checkSourceMetadata(value.skillset, `${path}.skillset`, diagnostics);
  checkSupports(value.supports, `${path}.supports`, diagnostics);
  return result(diagnostics);
}

export function validateRuleFrontmatter(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        "schema/rule-frontmatter/type",
        "rule frontmatter must be an object"
      ),
    ]);
  checkRetiredTargetsKey(
    value,
    path,
    "schema/rule-frontmatter/key",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/rule-frontmatter/name",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.description,
    `${path}.description`,
    "schema/rule-frontmatter/description",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.summary,
    `${path}.summary`,
    "schema/rule-frontmatter/summary",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.title,
    `${path}.title`,
    "schema/rule-frontmatter/title",
    diagnostics
  );
  checkOptionalSemverString(
    value.version,
    `${path}.version`,
    "schema/rule-frontmatter/version",
    diagnostics
  );
  checkOptionalDialect(
    value.dialect,
    `${path}.dialect`,
    "schema/rule-frontmatter/dialect",
    diagnostics
  );
  checkOptionalStringArray(
    value.paths,
    `${path}.paths`,
    "schema/rule-frontmatter/paths",
    diagnostics
  );
  checkTargetBlock(
    value.claude,
    `${path}.claude`,
    "schema/rule-frontmatter/target",
    diagnostics
  );
  checkTargetBlock(
    value.codex,
    `${path}.codex`,
    "schema/rule-frontmatter/target",
    diagnostics
  );
  if (isSchemaRecord(value.codex) && value.codex.mode === "symlink") {
    diagnostics.push(
      diagnostic(
        `${path}.codex.mode`,
        "schema/rule-frontmatter/codex-mode",
        "Codex rule mode symlink is unsupported; use codex: true or codex: false"
      )
    );
  }
  checkTargetBlock(
    value.cursor,
    `${path}.cursor`,
    "schema/rule-frontmatter/target",
    diagnostics
  );
  checkOptionalObject(
    value.metadata,
    `${path}.metadata`,
    "schema/rule-frontmatter/metadata",
    diagnostics
  );
  checkSourceMetadata(value.skillset, `${path}.skillset`, diagnostics);
  checkSupports(value.supports, `${path}.supports`, diagnostics);
  return result(diagnostics);
}

export function validateHookDefinitionSource(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        "schema/hook/type",
        "hook file must contain a JSON object"
      ),
    ]);

  if (value.hooks !== undefined && !isSchemaRecord(value.hooks)) {
    return result([
      diagnostic(
        `${path}.hooks`,
        "schema/hook/hooks",
        "hooks must be an object when present"
      ),
    ]);
  }

  const events = isSchemaRecord(value.hooks) ? value.hooks : value;
  for (const [event, groups] of Object.entries(events)) {
    if (events === value && event === "hooks") continue;
    checkHookEventGroups(groups, event, `${path}.${event}`, diagnostics);
  }
  return result(diagnostics);
}

export function validateAdaptiveHookUnitSource(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        "schema/adaptive-hook/type",
        "adaptive hook unit must contain an object"
      ),
    ]);

  checkAllowedKeys(
    value,
    new Set([
      ...TARGET_NAMES,
      "context",
      "description",
      "events",
      "match",
      "name",
      "providers",
      "run",
      "status",
    ]),
    path,
    "schema/adaptive-hook/key",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/adaptive-hook/name",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.description,
    `${path}.description`,
    "schema/adaptive-hook/description",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.status,
    `${path}.status`,
    "schema/adaptive-hook/status",
    diagnostics
  );
  checkAdaptiveHookEvents(value.events, `${path}.events`, diagnostics);
  checkAdaptiveHookProviders(value.providers, `${path}.providers`, diagnostics);
  checkAdaptiveHookMatch(value.match, `${path}.match`, diagnostics);
  for (const provider of TARGET_NAMES) {
    checkAdaptiveHookProviderOverride(
      value,
      provider,
      `${path}.${provider}`,
      diagnostics
    );
  }
  checkAdaptiveHookContext(value.context, `${path}.context`, diagnostics);
  checkAdaptiveHookRun(value.run, `${path}.run`, diagnostics);
  return result(diagnostics);
}

function checkAdaptiveHookProviderOverride(
  source: SchemaJsonRecord,
  provider: (typeof TARGET_NAMES)[number],
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  const value = source[provider];
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/provider-override",
        "adaptive hook provider override must be an object when present"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["context", "events", "match", "run"]),
    path,
    "schema/adaptive-hook/provider-override-key",
    diagnostics
  );
  const providers = source.providers;
  if (Array.isArray(providers) && !providers.includes(provider)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/provider-override-provider",
        `adaptive hook ${provider} override requires ${provider} in providers`
      )
    );
  }
  if (value.events !== undefined)
    checkAdaptiveHookEvents(value.events, `${path}.events`, diagnostics);
  if (value.match !== undefined && value.match !== null)
    checkAdaptiveHookMatch(value.match, `${path}.match`, diagnostics);
  if (value.context !== undefined && value.context !== null)
    checkAdaptiveHookContext(value.context, `${path}.context`, diagnostics);
  if (value.run !== undefined)
    checkAdaptiveHookRun(value.run, `${path}.run`, diagnostics);
}

export function validateHookAttachmentsSource(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  checkHookAttachments(
    value as SchemaJsonValue | undefined,
    path,
    "schema/hook-attachments",
    diagnostics
  );
  return result(diagnostics);
}

export function validateChangeEntryFrontmatter(
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (!isSchemaRecord(value))
    return result([
      diagnostic(
        path,
        "schema/change-entry/type",
        "change entry frontmatter must be an object"
      ),
    ]);

  checkOptionalChangeId(value.id, `${path}.id`, diagnostics);
  checkChangeBump(value.bump, `${path}.bump`, diagnostics);
  checkChangeScopes(value, path, diagnostics);
  checkChangeGroup(value.group, `${path}.group`, diagnostics);
  if (value.ignored !== undefined && typeof value.ignored !== "boolean") {
    diagnostics.push(
      diagnostic(
        `${path}.ignored`,
        "schema/change-entry/ignored",
        "ignored must be a boolean when present"
      )
    );
  }
  if (value.external !== undefined) {
    diagnostics.push(
      diagnostic(
        `${path}.external`,
        "schema/change-entry/external",
        "external issue ids belong in group"
      )
    );
  }
  checkChangeEvidence(value.evidence, `${path}.evidence`, diagnostics);
  return result(diagnostics);
}

function checkRetiredTargetsKey(
  value: SchemaJsonRecord,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value.targets !== undefined)
    diagnostics.push(
      diagnostic(`${path}.targets`, code, "unsupported key targets")
    );
}

function checkDraftSelectors(
  value: SchemaJsonValue,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[],
  pattern: RegExp
): void {
  checkStringArray(value, path, "drafts", code, diagnostics, true, true);
  if (!Array.isArray(value)) return;
  for (const [index, selector] of value.entries()) {
    if (typeof selector !== "string" || !pattern.test(selector)) {
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          code,
          "drafts entries must select skills in the current config scope"
        )
      );
    }
  }
}

function checkWorkspacePlugins(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(diagnostic(path, code, "plugins must be an object"));
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["internal_use", "output"]),
    path,
    `${code}-key`,
    diagnostics
  );
  checkInternalUse(value.internal_use, `${path}.internal_use`, code, diagnostics);
  checkPackageOutput(value.output, `${path}.output`, code, diagnostics);
}

function checkInternalUse(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || typeof value === "boolean") return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(path, `${code}-internal-use`, "plugins.internal_use must be a boolean or an object")
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["drafts", "plugins", "skills"]),
    path,
    `${code}-internal-use-key`,
    diagnostics
  );
  checkInternalUseSelector(value.plugins, `${path}.plugins`, code, diagnostics);
  checkInternalUseByPlugin(value.skills, `${path}.skills`, code, diagnostics);
  checkInternalUseDraftsByPlugin(value.drafts, `${path}.drafts`, code, diagnostics);
}

function checkInternalUseDraftsByPlugin(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(diagnostic(path, `${code}-selection`, `${path} must be an object`));
    return;
  }
  for (const [pluginId, selector] of Object.entries(value)) {
    if (selector === "only" || selector === "override") continue;
    checkInternalUseSelector(selector, `${path}.${pluginId}`, code, diagnostics);
  }
}

function checkInternalUseSelector(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || typeof value === "boolean") return;
  checkStringArray(value, path, "selection", `${code}-selection`, diagnostics, true, true);
}

function checkInternalUseByPlugin(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(diagnostic(path, `${code}-selection`, `${path} must be an object`));
    return;
  }
  for (const [pluginId, selector] of Object.entries(value)) {
    checkInternalUseSelector(
      selector,
      `${path}.${pluginId}`,
      code,
      diagnostics
    );
  }
}

function checkPackageOutput(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value === "string") {
    checkPackageOutputPath(value, path, code, diagnostics);
    return;
  }
  if (!isSchemaRecord(value)) {
    diagnostics.push(diagnostic(path, `${code}-output`, "plugins.output must be a path or an object"));
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["path", ...TARGET_NAMES]),
    path,
    `${code}-output-key`,
    diagnostics
  );
  if (value.path !== undefined) checkPackageOutputPath(value.path, `${path}.path`, code, diagnostics);
  for (const target of TARGET_NAMES) {
    checkPackageTargetOutput(value[target], `${path}.${target}`, code, diagnostics);
  }
}

function checkPackageTargetOutput(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value === "string") {
    checkPackageOutputPath(value, path, code, diagnostics);
    return;
  }
  if (!isSchemaRecord(value)) {
    diagnostics.push(diagnostic(path, `${code}-output`, `${path} must be a path or an object`));
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["combine", "name", "path"]),
    path,
    `${code}-output-key`,
    diagnostics
  );
  if (value.path !== undefined) checkPackageOutputPath(value.path, `${path}.path`, code, diagnostics);
  checkOptionalBoolean(value.combine, `${path}.combine`, `${code}-output-combine`, diagnostics);
  if (value.name !== undefined && (typeof value.name !== "string" || value.name.trim().length === 0)) {
    diagnostics.push(diagnostic(`${path}.name`, `${code}-output-name`, `${path}.name must be a non-empty string`));
  }
}

function checkPackageOutputPath(
  value: SchemaJsonValue,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (typeof value !== "string" || !packageOutputPathPattern.test(value)) {
    diagnostics.push(
      diagnostic(
        path,
        `${code}-output-path`,
        `${path} must be a relative forward-slash path using at most one [name] token`
      )
    );
  }
}

function diagnostic(
  path: string,
  code: string,
  message: string
): SkillsetSchemaDiagnostic {
  return { code, message, path };
}

function checkCompile(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[],
  codePrefix = "schema/workspace-config"
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(path, `${codePrefix}/compile`, "compile must be an object")
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set([
      "build",
      "features",
      "instruction_front_page",
      "mcp",
      "session_start_hook",
      "skillset",
      "targets",
      "unsupportedDestination",
    ]),
    path,
    `${codePrefix}/compile-key`,
    diagnostics
  );
  if (
    value.build !== undefined &&
    (typeof value.build !== "string" || !compileBuildModes.has(value.build))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.build`,
        `${codePrefix}/compile-build`,
        "compile.build must be all or updated"
      )
    );
  }
  if (value.mcp !== undefined && !isMcpRelease(value.mcp)) {
    diagnostics.push(
      diagnostic(
        `${path}.mcp`,
        `${codePrefix}/mcp-release`,
        "compile.mcp requires only version (exact SemVer) and commit (40 lowercase hexadecimal characters)"
      )
    );
  }
  if (
    value.unsupportedDestination !== undefined &&
    (typeof value.unsupportedDestination !== "string" ||
      !unsupportedDestinationPolicies.has(value.unsupportedDestination))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.unsupportedDestination`,
        `${codePrefix}/unsupported-destination`,
        "compile.unsupportedDestination must be one of error, warn, skip, force"
      )
    );
  }
  if (
    value.instruction_front_page !== undefined &&
    (typeof value.instruction_front_page !== "string" ||
      !instructionFrontPageDestinations.has(value.instruction_front_page))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.instruction_front_page`,
        `${codePrefix}/instruction-front-page`,
        "compile.instruction_front_page must be one of claude-dir, repo-root"
      )
    );
  }
  if (
    value.session_start_hook !== undefined &&
    (typeof value.session_start_hook !== "string" ||
      !sessionStartHookModes.has(value.session_start_hook))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.session_start_hook`,
        `${codePrefix}/session-start-hook`,
        "compile.session_start_hook must be one of auto, off, on"
      )
    );
  }
  if (value.targets !== undefined)
    checkTargets(
      value.targets,
      `${path}.targets`,
      diagnostics,
      "compile.targets",
      codePrefix
    );
  checkBooleanRecord(
    value.features,
    `${path}.features`,
    new Set(["promptArguments"]),
    diagnostics,
    codePrefix
  );
  checkBooleanRecord(
    value.skillset,
    `${path}.skillset`,
    new Set(["metadata"]),
    diagnostics,
    codePrefix
  );
}

function checkTargets(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[],
  label = "compile.targets",
  codePrefix = "schema/workspace-config"
): void {
  if (!Array.isArray(value)) {
    diagnostics.push(
      diagnostic(
        path,
        `${codePrefix}/targets`,
        `${label} must be an array`
      )
    );
    return;
  }
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || !targetNames.has(item)) {
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          `${codePrefix}/target`,
          `${label} entries must be ${targetListText}`
        )
      );
      continue;
    }
    if (seen.has(item))
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          `${codePrefix}/target-duplicate`,
          `duplicate target ${item}`
        )
      );
    seen.add(item);
  }
}

function validTargetValues(
  value: SchemaJsonValue | undefined
): readonly string[] | undefined {
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || !targetNames.has(item))
  ) {
    return undefined;
  }
  return value as readonly string[];
}

function checkMarketplaceCatalogs(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/marketplaces",
        "marketplaces must be an object"
      )
    );
    return;
  }
  let codexCatalog: string | undefined;
  for (const [name, catalog] of Object.entries(value)) {
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) {
      diagnostics.push(
        diagnostic(
          `${path}.${name}`,
          "schema/workspace-config/marketplace-id",
          "marketplace ids must be lowercase ids"
        )
      );
    }
    checkMarketplaceCatalog(catalog, `${path}.${name}`, diagnostics);
    if (
      isSchemaRecord(catalog) &&
      (catalog.targets === undefined ||
        (Array.isArray(catalog.targets) && catalog.targets.includes("codex")))
    ) {
      if (codexCatalog !== undefined) {
        diagnostics.push(
          diagnostic(
            `${path}.${name}.targets`,
            "schema/workspace-config/codex-marketplace-count",
            `Codex supports exactly one catalog; ${codexCatalog} already targets codex`
          )
        );
      } else {
        codexCatalog = name;
      }
    }
  }
}

function checkMarketplaceCatalog(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/marketplace",
        "marketplace catalog must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["description", "plugins", "targets", "title"]),
    path,
    "schema/workspace-config/marketplace-key",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.title,
    `${path}.title`,
    "schema/workspace-config/marketplace-title",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.description,
    `${path}.description`,
    "schema/workspace-config/marketplace-description",
    diagnostics
  );
  if (value.targets !== undefined)
    checkTargets(
      value.targets,
      `${path}.targets`,
      diagnostics,
      "marketplace targets"
    );
  if (!Array.isArray(value.plugins) || value.plugins.length === 0) {
    diagnostics.push(
      diagnostic(
        `${path}.plugins`,
        "schema/workspace-config/marketplace-plugins",
        "marketplace plugins must be a non-empty array"
      )
    );
    return;
  }
  const effectiveIds = new Map<string, Map<string, number>>();
  const catalogTargets = validTargetValues(value.targets) ?? TARGET_NAMES;
  for (const [index, entry] of value.plugins.entries()) {
    checkMarketplacePluginEntry(
      entry,
      `${path}.plugins[${index}]`,
      diagnostics
    );
    if (isSchemaRecord(entry)) {
      const effectiveId =
        typeof entry.id === "string"
          ? entry.id
          : typeof entry.plugin === "string"
            ? entry.plugin
            : undefined;
      if (effectiveId !== undefined) {
        const effectiveIdKey = typeof entry.id === "string" ? "id" : "plugin";
        const entryTargets = validTargetValues(entry.targets) ?? catalogTargets;
        const previousByTarget = effectiveIds.get(effectiveId) ?? new Map<string, number>();
        const previousIndex = entryTargets
          .map((target) => previousByTarget.get(target))
          .find((candidate): candidate is number => candidate !== undefined);
        if (previousIndex !== undefined) {
          diagnostics.push(
            diagnostic(
              `${path}.plugins[${index}].${effectiveIdKey}`,
              "schema/workspace-config/marketplace-plugin-id-duplicate",
              `marketplace plugin effective id ${effectiveId} duplicates plugins[${previousIndex}]`
            )
          );
        }
        for (const target of entryTargets) previousByTarget.set(target, index);
        effectiveIds.set(effectiveId, previousByTarget);
      }
    }
  }
}

function checkMarketplacePluginEntry(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/marketplace-plugin",
        "marketplace plugin entries must be objects"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set([
      "channel",
      "codex",
      "id",
      "plugin",
      "ref",
      "repo",
      "sha",
      "targets",
      "version",
    ]),
    path,
    "schema/workspace-config/marketplace-plugin-key",
    diagnostics
  );
  checkOptionalMarketplaceId(value.id, `${path}.id`, diagnostics);
  checkCodexMarketplacePlugin(value.codex, `${path}.codex`, diagnostics);
  if (value.plugin === undefined) {
    diagnostics.push(
      diagnostic(
        `${path}.plugin`,
        "schema/workspace-config/marketplace-plugin",
        "marketplace plugin entries require plugin"
      )
    );
  } else {
    checkOptionalMarketplaceId(value.plugin, `${path}.plugin`, diagnostics);
  }
  if (value.channel !== undefined && value.channel !== "latest") {
    diagnostics.push(
      diagnostic(
        `${path}.channel`,
        "schema/workspace-config/marketplace-plugin-channel",
        "marketplace plugin channel must be latest"
      )
    );
  }
  if (
    value.ref !== undefined &&
    (typeof value.ref !== "string" || !isSafeGitRef(value.ref))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.ref`,
        "schema/workspace-config/marketplace-plugin-ref",
        "marketplace plugin ref must be a safe Git ref"
      )
    );
  }
  if (
    value.sha !== undefined &&
    (typeof value.sha !== "string" || !fullGitShaPattern.test(value.sha))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.sha`,
        "schema/workspace-config/marketplace-plugin-sha",
        "marketplace plugin sha must be a full lowercase 40-character commit"
      )
    );
  }
  if (
    value.version !== undefined &&
    (typeof value.version !== "string" || !semverPattern.test(value.version))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.version`,
        "schema/workspace-config/marketplace-plugin-version",
        "marketplace plugin version must be a semantic version"
      )
    );
  }
  const policies = [value.channel, value.ref, value.sha, value.version].filter(
    (item) => item !== undefined
  );
  if (policies.length > 1) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/marketplace-plugin-policy",
        "marketplace plugin entries may set at most one of channel, ref, sha, or version"
      )
    );
  }
  checkMarketplaceRepo(value.repo, `${path}.repo`, diagnostics);
  if (value.targets !== undefined)
    checkTargets(
      value.targets,
      `${path}.targets`,
      diagnostics,
      "marketplace plugin targets"
    );
}

function checkCodexMarketplacePlugin(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/codex-marketplace-plugin",
        "codex marketplace plugin metadata must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set([
      "author",
      "category",
      "description",
      "displayName",
      "homepage",
      "interface",
      "keywords",
      "policy",
      "source",
      "version",
    ]),
    path,
    "schema/workspace-config/codex-marketplace-plugin-key",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.category,
    `${path}.category`,
    "schema/workspace-config/codex-marketplace-category",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.description,
    `${path}.description`,
    "schema/workspace-config/codex-marketplace-description",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.displayName,
    `${path}.displayName`,
    "schema/workspace-config/codex-marketplace-display-name",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.homepage,
    `${path}.homepage`,
    "schema/workspace-config/codex-marketplace-homepage",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.keywords,
    `${path}.keywords`,
    "schema/workspace-config/codex-marketplace-keywords",
    diagnostics
  );
  if (Array.isArray(value.keywords) && value.keywords.length === 0) {
    diagnostics.push(
      diagnostic(
        `${path}.keywords`,
        "schema/workspace-config/codex-marketplace-keywords",
        `${path}.keywords must be a non-empty string array`
      )
    );
  }
  checkOptionalSemverString(
    value.version,
    `${path}.version`,
    "schema/workspace-config/codex-marketplace-version",
    diagnostics
  );
  checkCodexMarketplaceAuthor(value.author, `${path}.author`, diagnostics);
  checkCodexMarketplaceInterface(
    value.interface,
    `${path}.interface`,
    diagnostics
  );
  checkCodexMarketplacePolicy(value.policy, `${path}.policy`, diagnostics);
  checkCodexMarketplaceSource(value.source, `${path}.source`, diagnostics);
}

function checkCodexMarketplaceAuthor(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/codex-marketplace-author",
        `${path} must be an object`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["email", "name", "url"]),
    path,
    "schema/workspace-config/codex-marketplace-author-key",
    diagnostics
  );
  checkRequiredNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/workspace-config/codex-marketplace-author-name",
    diagnostics
  );
  for (const key of ["email", "url"] as const) {
    checkOptionalNonEmptyString(
      value[key],
      `${path}.${key}`,
      `schema/workspace-config/codex-marketplace-author-${key}`,
      diagnostics
    );
  }
}

function checkCodexMarketplaceInterface(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/codex-marketplace-interface",
        `${path} must be an object`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    codexMarketplaceInterfaceKeys,
    path,
    "schema/workspace-config/codex-marketplace-interface-key",
    diagnostics
  );
  for (const key of [
    "brandColor",
    "category",
    "developerName",
    "displayName",
    "longDescription",
    "privacyPolicyUrl",
    "shortDescription",
    "termsOfServiceUrl",
    "websiteUrl",
  ] as const) {
    checkOptionalNonEmptyString(
      value[key],
      `${path}.${key}`,
      "schema/workspace-config/codex-marketplace-interface-field",
      diagnostics
    );
  }
  for (const key of ["composerIcon", "logo", "logoDark"] as const) {
    if (
      value[key] !== undefined &&
      (typeof value[key] !== "string" ||
        !isCodexMarketplaceLocalPath(value[key]))
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          "schema/workspace-config/codex-marketplace-interface-asset",
          `${path}.${key} must be a contained ./ asset path`
        )
      );
    }
  }
  for (const key of ["capabilities", "defaultPrompt", "screenshots"] as const) {
    const field = value[key];
    if (field === undefined) continue;
    checkStringArray(
      field,
      `${path}.${key}`,
      `${path}.${key}`,
      "schema/workspace-config/codex-marketplace-interface-field",
      diagnostics,
      false
    );
    if (
      key === "defaultPrompt" &&
      Array.isArray(field) &&
      (field.length > 3 ||
        field.some((item) => typeof item === "string" && [...item].length > 128))
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          "schema/workspace-config/codex-marketplace-default-prompt",
          `${path}.${key} permits at most three 128-character prompts`
        )
      );
    }
    if (
      key === "screenshots" &&
      Array.isArray(field) &&
      field.some(
        (item) => typeof item !== "string" || !isCodexMarketplaceLocalPath(item)
      )
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          "schema/workspace-config/codex-marketplace-interface-asset",
          `${path}.${key} entries must be contained ./ asset paths`
        )
      );
    }
  }
}

function checkCodexMarketplacePolicy(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/codex-marketplace-policy",
        `${path} must be an object`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["authentication", "installation", "products"]),
    path,
    "schema/workspace-config/codex-marketplace-policy-key",
    diagnostics
  );
  if (
    value.installation !== undefined &&
    (typeof value.installation !== "string" ||
      !codexMarketplaceInstallationPolicies.has(value.installation))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.installation`,
        "schema/workspace-config/codex-marketplace-installation",
        `${path}.installation must be AVAILABLE, INSTALLED_BY_DEFAULT, or NOT_AVAILABLE`
      )
    );
  }
  if (
    value.authentication !== undefined &&
    (typeof value.authentication !== "string" ||
      !codexMarketplaceAuthenticationPolicies.has(value.authentication))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.authentication`,
        "schema/workspace-config/codex-marketplace-authentication",
        `${path}.authentication must be ON_INSTALL or ON_USE`
      )
    );
  }
  if (value.products !== undefined) {
    if (!Array.isArray(value.products)) {
      diagnostics.push(
        diagnostic(
          `${path}.products`,
          "schema/workspace-config/codex-marketplace-products",
          `${path}.products must be an array`
        )
      );
    } else {
      for (const [index, product] of value.products.entries()) {
        if (
          typeof product !== "string" ||
          !codexMarketplaceProductInputs.has(product)
        ) {
          diagnostics.push(
            diagnostic(
              `${path}.products[${index}]`,
              "schema/workspace-config/codex-marketplace-products",
              `${path}.products entries must be atlas, chatgpt, or codex`
            )
          );
        }
      }
      const normalizedProducts = value.products.map((product) =>
        typeof product === "string" ? product.toLowerCase() : product
      );
      if (new Set(normalizedProducts).size !== normalizedProducts.length) {
        diagnostics.push(
          diagnostic(
            `${path}.products`,
            "schema/workspace-config/codex-marketplace-products",
            `${path}.products entries must be unique`
          )
        );
      }
    }
  }
}

function checkCodexMarketplaceSource(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value === "string") {
    if (!isCodexMarketplaceLocalPath(value)) {
      diagnostics.push(
        diagnostic(
          path,
          "schema/workspace-config/codex-marketplace-source-path",
          `${path} must be a contained ./ path relative to the marketplace root`
        )
      );
    }
    return;
  }
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/codex-marketplace-source",
        `${path} must be an object`
      )
    );
    return;
  }
  const kind = value.source;
  if (typeof kind !== "string" || !codexMarketplaceSourceKinds.has(kind)) {
    diagnostics.push(
      diagnostic(
        `${path}.source`,
        "schema/workspace-config/codex-marketplace-source-kind",
        `${path}.source must be git-subdir, local, npm, or url`
      )
    );
    return;
  }
  const allowed =
    kind === "local"
      ? new Set(["path", "source"])
      : kind === "npm"
        ? new Set(["package", "registry", "source", "version"])
        : kind === "git-subdir"
          ? new Set(["path", "ref", "sha", "source", "url"])
          : new Set(["path", "ref", "sha", "source", "url"]);
  checkAllowedKeys(
    value,
    allowed,
    path,
    "schema/workspace-config/codex-marketplace-source-key",
    diagnostics
  );
  if (kind === "local") {
    if (
      typeof value.path !== "string" ||
      !isCodexMarketplaceLocalPath(value.path)
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.path`,
          "schema/workspace-config/codex-marketplace-source-path",
          `${path}.path must be a contained ./ path relative to the marketplace root`
        )
      );
    }
    return;
  }
  if (kind === "npm") {
    if (
      typeof value.package !== "string" ||
      !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(
        value.package
      )
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.package`,
          "schema/workspace-config/codex-marketplace-source-package",
          `${path}.package must be an npm package name`
        )
      );
    }
    checkOptionalNonEmptyString(
      value.version,
      `${path}.version`,
      "schema/workspace-config/codex-marketplace-source-version",
      diagnostics
    );
    if (
      typeof value.version === "string" &&
      !isRegistryNpmVersionSelector(value.version)
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.version`,
          "schema/workspace-config/codex-marketplace-source-version",
          `${path}.version must be an npm registry version, tag, or range`
        )
      );
    }
    if (
      value.registry !== undefined &&
      (typeof value.registry !== "string" ||
        !isCredentialFreeHttpsUrl(value.registry))
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.registry`,
          "schema/workspace-config/codex-marketplace-source-registry",
          `${path}.registry must be a credential-free HTTPS URL`
        )
      );
    }
    return;
  }
  if (
    typeof value.url !== "string" ||
    !isSupportedCodexMarketplaceGitUrl(value.url)
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.url`,
        "schema/workspace-config/codex-marketplace-source-url",
        `${path}.url must be a credential-free remote Git URL, file URL, or absolute path`
      )
    );
  }
  if (
    (kind === "git-subdir" && value.path === undefined) ||
    (value.path !== undefined &&
      (typeof value.path !== "string" || !isCodexMarketplaceLocalPath(value.path)))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.path`,
        "schema/workspace-config/codex-marketplace-source-path",
        `${path}.path must be a contained ./ path relative to the repository root`
      )
    );
  }
  if (
    value.ref !== undefined &&
    (typeof value.ref !== "string" || !isSafeGitRef(value.ref))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.ref`,
        "schema/workspace-config/codex-marketplace-source-ref",
        `${path}.ref must be a safe Git ref`
      )
    );
  }
  if (
    value.sha !== undefined &&
    (typeof value.sha !== "string" || !fullGitShaPattern.test(value.sha))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.sha`,
        "schema/workspace-config/codex-marketplace-source-sha",
        `${path}.sha must be a full lowercase 40-character commit`
      )
    );
  }
}

function isRegistryNpmVersionSelector(value: string): boolean {
  return (
    value.length > 0 &&
    value === value.trim() &&
    value !== "." &&
    value !== ".." &&
    !/[\\/:]/u.test(value)
  );
}

function isCodexMarketplaceLocalPath(value: string): boolean {
  return value.startsWith("./") && isCodexMarketplaceRemoteSubdir(value.slice(2));
}

function isSupportedCodexMarketplaceGitUrl(value: string): boolean {
  if (value.startsWith("/")) return !value.includes("\\0");
  if (value.startsWith("file://")) {
    try {
      const url = new URL(value);
      return (
        url.protocol === "file:" &&
        url.username.length === 0 &&
        url.password.length === 0 &&
        url.search.length === 0 &&
        url.hash.length === 0 &&
        url.pathname.startsWith("/")
      );
    } catch {
      return false;
    }
  }
  return isSupportedRemoteRepository(value);
}

function isCodexMarketplaceRemoteSubdir(value: string): boolean {
  return (
    value.length > 0 &&
    value === value.trim() &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

function isCredentialFreeHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.hostname.length > 0 &&
      url.search.length === 0 &&
      url.hash.length === 0
    );
  } catch {
    return false;
  }
}

function checkOptionalMarketplaceId(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/marketplace-plugin-id",
        "marketplace plugin ids must be lowercase ids"
      )
    );
  }
}

function checkMarketplaceRepo(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value !== "string" || value.length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/marketplace-plugin-repo",
        "marketplace plugin repo must be a non-empty string"
      )
    );
    return;
  }
  if (!isSupportedRemoteRepository(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/marketplace-plugin-repo",
        "marketplace plugin repo must be a remote repo reference using credential-free GitHub, HTTPS, SSH, or SCP syntax, not a filesystem path"
      )
    );
  }
}

function isSafeGitRef(value: string): boolean {
  return (
    safeGitRefPattern.test(value) &&
    !value.includes("..") &&
    !value.includes("//") &&
    !value.includes("@{") &&
    !value.endsWith(".") &&
    !value.endsWith("/") &&
    !value.endsWith(".lock")
  );
}

function isSupportedRemoteRepository(value: string): boolean {
  if (/^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(value))
    return true;
  if (!value.includes("://") && /^[^:@/\s]+@[^:\s/]+:[^\s]+$/.test(value))
    return !value.includes("..");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "ssh:") return false;
  if (
    url.password.length > 0 ||
    (url.protocol === "https:" && url.username.length > 0)
  )
    return false;
  if (url.search.length > 0 || url.hash.length > 0 || url.hostname.length === 0)
    return false;
  try {
    const path = decodeURIComponent(url.pathname).replace(/^\/+|\.git$/g, "");
    return path.length > 0 && !path.includes("..");
  } catch {
    return false;
  }
}

/** Validate known policy fields without deciding the separate unknown-key policy. */
function checkWorkspaceChanges(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  const code = "schema/workspace-config/changes";
  checkOptionalObject(value, path, code, diagnostics);
  if (!isSchemaRecord(value)) return;
  checkOptionalObject(value.reason, `${path}.reason`, code, diagnostics);
  if (!isSchemaRecord(value.reason)) return;
  const minimum = value.reason.minLength;
  if (minimum !== undefined && (typeof minimum !== "number" || !Number.isInteger(minimum) || minimum < 1)) {
    diagnostics.push(diagnostic(`${path}.reason.minLength`, code, `${path}.reason.minLength must be a positive integer`));
  }
}

function checkWorkspace(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/workspace-config/workspace",
        "workspace must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(WORKSPACE_KEYS),
    path,
    "schema/workspace-config/workspace-key",
    diagnostics
  );
  if (value.nativeAgents !== undefined && value.nativeAgents !== true) {
    diagnostics.push(diagnostic(
      `${path}.nativeAgents`,
      "schema/workspace-config/native-agents",
      "workspace.nativeAgents must be true when present"
    ));
  }
  if (
    value.cacheKey !== undefined &&
    (typeof value.cacheKey !== "string" ||
      !isWorkspaceId(value.cacheKey))
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.cacheKey`,
        "schema/workspace-config/cache-key",
        "workspace.cacheKey must be a lowercase repo cache key"
      )
    );
  }
}

function checkSkillSourceMetadata(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    checkSourceMetadata(value, path, diagnostics);
    return;
  }
  const metadata = { ...value };
  for (const field of SKILL_TOP_LEVEL_IDENTITY_FIELDS) {
    if (value[field] !== undefined) diagnostics.push(diagnostic(
      `${path}.${field}`,
      "schema/skill-frontmatter/metadata-identity",
      `skillset.${field} is unsupported in skills; use top-level ${field}`
    ));
    delete metadata[field];
  }
  checkSourceMetadata(metadata, path, diagnostics);
}

function checkSourceMetadata(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/source-metadata/type",
        "skillset metadata must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    sourceMetadataKeys,
    path,
    "schema/source-metadata/key",
    diagnostics
  );
  if (value.unresolved_frontmatter !== undefined) {
    checkStringArray(value.unresolved_frontmatter, `${path}.unresolved_frontmatter`, "unresolved_frontmatter", "schema/source-metadata/unresolved-frontmatter", diagnostics, true);
  }
  checkOptionalSourceAuthor(
    value.author,
    `${path}.author`,
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/source-metadata/name",
    diagnostics
  );
  checkOptionalSupportedSourceSchema(
    value.schema,
    `${path}.schema`,
    "schema/source-metadata/schema",
    diagnostics
  );
  checkOptionalSemverString(
    value.version,
    `${path}.version`,
    "schema/source-metadata/version",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.description,
    `${path}.description`,
    "schema/source-metadata/description",
    diagnostics
  );
  checkOptionalString(
    value.homepage,
    `${path}.homepage`,
    "schema/source-metadata/homepage",
    diagnostics
  );
  checkOptionalLicense(value.license, `${path}.license`, diagnostics);
  checkSourceListing(value.listing, `${path}.listing`, diagnostics);
  checkSourcePortableManifest(value.manifest, `${path}.manifest`, diagnostics);
  checkOptionalObject(
    value.marketplace,
    `${path}.marketplace`,
    "schema/source-metadata/marketplace",
    diagnostics
  );
  checkSourceOrigin(value.origin, `${path}.origin`, diagnostics);
  checkOptionalSourceAuthorObject(
    value.owner,
    `${path}.owner`,
    diagnostics
  );
  checkSourceOutputs(value.outputs, `${path}.outputs`, diagnostics);
  checkSourcePresentation(value.presentation, `${path}.presentation`, diagnostics);
  if (value.preprocess !== undefined && typeof value.preprocess !== "boolean") {
    diagnostics.push(
      diagnostic(
        `${path}.preprocess`,
        "schema/source-metadata/preprocess",
        `${path}.preprocess must be a boolean`
      )
    );
  }
  checkOptionalString(
    value.repository,
    `${path}.repository`,
    "schema/source-metadata/repository",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.summary,
    `${path}.summary`,
    "schema/source-metadata/summary",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.title,
    `${path}.title`,
    "schema/source-metadata/title",
    diagnostics
  );
  checkOptionalString(
    value.category,
    `${path}.category`,
    "schema/source-metadata/category",
    diagnostics
  );
  if (value.strict !== undefined && typeof value.strict !== "boolean") {
    diagnostics.push(
      diagnostic(
        `${path}.strict`,
        "schema/source-metadata/strict",
        `${path}.strict must be a boolean`
      )
    );
  }
  checkOptionalStringArray(
    value.keywords,
    `${path}.keywords`,
    "schema/source-metadata/keywords",
    diagnostics
  );
}

function checkSourceOutputs(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  const code = "schema/source-metadata/outputs";
  checkOptionalObject(value, path, code, diagnostics);
  if (!isSchemaRecord(value)) return;
  checkOptionalObject(value.plugins, `${path}.plugins`, code, diagnostics);
  if (isSchemaRecord(value.plugins)) {
    for (const target of TARGET_NAMES) {
      checkOptionalNonEmptyString(value.plugins[target], `${path}.plugins.${target}`, code, diagnostics);
    }
  }
  if (value.skills === undefined) return;
  const skillsPath = `${path}.skills`;
  if (!isSchemaRecord(value.skills)) {
    diagnostics.push(diagnostic(skillsPath, code, `${skillsPath} must be an object`));
    return;
  }
  for (const target of TARGET_NAMES) {
    if (Object.hasOwn(value.skills, target))
      diagnostics.push(
        diagnostic(
          `${skillsPath}.${target}`,
          code,
          `unsupported ${skillsPath}.${target}; provider skill roots are fixed`
        )
      );
  }
}

/**
 * Validates the portable `skillset.manifest` block. Keys with a rendering or
 * omission meaning are validated against the shared contracts; unknown keys stay
 * permitted, so this deliberately does not call `checkAllowedKeys`.
 */
function checkSourcePortableManifest(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/source-metadata/manifest",
        `${path} must be an object`
      )
    );
    return;
  }
  checkOptionalNonEmptyString(
    value.category,
    `${path}.category`,
    "schema/source-metadata/manifest-category",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.displayName,
    `${path}.displayName`,
    "schema/source-metadata/manifest-display-name",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.logo,
    `${path}.logo`,
    "schema/source-metadata/manifest-logo",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/source-metadata/manifest-name",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.tags,
    `${path}.tags`,
    "schema/source-metadata/manifest-tags",
    diagnostics
  );
}

function checkSourceListing(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/source-metadata/listing",
        "listing must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    sourceListingKeys,
    path,
    "schema/source-metadata/listing-key",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.capabilities,
    `${path}.capabilities`,
    "schema/source-metadata/listing-capabilities",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.category,
    `${path}.category`,
    "schema/source-metadata/listing-category",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.color,
    `${path}.color`,
    "schema/source-metadata/listing-color",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.composer_icon,
    `${path}.composer_icon`,
    "schema/source-metadata/listing-composer-icon",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.default_prompt,
    `${path}.default_prompt`,
    "schema/source-metadata/listing-default-prompt",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.description,
    `${path}.description`,
    "schema/source-metadata/listing-description",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.display_name,
    `${path}.display_name`,
    "schema/source-metadata/listing-display-name",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.keywords,
    `${path}.keywords`,
    "schema/source-metadata/listing-keywords",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.logo,
    `${path}.logo`,
    "schema/source-metadata/listing-logo",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.privacy_policy_url,
    `${path}.privacy_policy_url`,
    "schema/source-metadata/listing-privacy-policy-url",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.screenshots,
    `${path}.screenshots`,
    "schema/source-metadata/listing-screenshots",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.summary,
    `${path}.summary`,
    "schema/source-metadata/listing-summary",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.terms_of_service_url,
    `${path}.terms_of_service_url`,
    "schema/source-metadata/listing-terms-of-service-url",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.website_url,
    `${path}.website_url`,
    "schema/source-metadata/listing-website-url",
    diagnostics
  );
}

function checkSupports(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || typeof value === "string") return;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries())
      checkSupportEntry(item, `${path}[${index}]`, diagnostics);
    return;
  }
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/supports/type",
        "supports must be a string, array, or object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["packages"]),
    path,
    "schema/supports/key",
    diagnostics
  );
  if (!Array.isArray(value.packages)) {
    diagnostics.push(
      diagnostic(
        `${path}.packages`,
        "schema/supports/packages",
        "supports.packages must be an array"
      )
    );
    return;
  }
  for (const [index, item] of value.packages.entries())
    checkSupportEntry(item, `${path}.packages[${index}]`, diagnostics);
}

function checkSupportEntry(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (typeof value === "string") return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/supports/entry",
        "support entries must be strings or objects"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["name", "onMismatch", "range", "source"]),
    path,
    "schema/supports/entry-key",
    diagnostics
  );
  checkOptionalString(
    value.name,
    `${path}.name`,
    "schema/supports/name",
    diagnostics
  );
  checkOptionalString(
    value.range,
    `${path}.range`,
    "schema/supports/range",
    diagnostics
  );
  if (
    value.onMismatch !== undefined &&
    value.onMismatch !== "error" &&
    value.onMismatch !== "warn"
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.onMismatch`,
        "schema/supports/on-mismatch",
        "supports onMismatch must be error or warn"
      )
    );
  }
}

function checkDependencies(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(diagnostic(path, code, `${path} must be an object`));
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["plugins"]),
    path,
    `${code}-key`,
    diagnostics
  );
  if (value.plugins === undefined) return;
  if (!Array.isArray(value.plugins)) {
    diagnostics.push(
      diagnostic(
        `${path}.plugins`,
        `${code}-plugins`,
        `${path}.plugins must be an array`
      )
    );
    return;
  }
  for (const [index, item] of value.plugins.entries())
    checkDependencyPlugin(item, `${path}.plugins[${index}]`, code, diagnostics);
}

function checkDependencyPlugin(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (typeof value === "string") return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(path, `${code}-plugin`, `${path} must be a string or object`)
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["marketplace", "name", "plugin", "range", "unversioned"]),
    path,
    `${code}-plugin-key`,
    diagnostics
  );
  checkOptionalString(
    value.marketplace,
    `${path}.marketplace`,
    `${code}-marketplace`,
    diagnostics
  );
  checkOptionalString(value.name, `${path}.name`, `${code}-name`, diagnostics);
  checkOptionalString(
    value.plugin,
    `${path}.plugin`,
    `${code}-plugin-name`,
    diagnostics
  );
  checkOptionalString(
    value.range,
    `${path}.range`,
    `${code}-range`,
    diagnostics
  );
  if (
    value.unversioned !== undefined &&
    typeof value.unversioned !== "boolean"
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.unversioned`,
        `${code}-unversioned`,
        `${path}.unversioned must be a boolean`
      )
    );
  }
}

function checkSourcePresentation(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  checkOptionalObject(value, path, "schema/source-metadata/presentation", diagnostics);
  if (!isSchemaRecord(value)) return;
  for (const [key, type] of Object.entries(SOURCE_PRESENTATION_FIELD_TYPES)) {
    const check = type === "string" ? checkOptionalString : checkOptionalStringArray;
    check(value[key], `${path}.${key}`, "schema/source-metadata/presentation-field", diagnostics);
  }
}

function checkOptionalString(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value !== undefined && typeof value !== "string")
    diagnostics.push(diagnostic(path, code, `${path} must be a string`));
}

function checkOptionalLicense(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !sourceLicenseValues.has(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/source-metadata/license",
        `${path} must be one of ${[...SOURCE_LICENSE_IDS, SOURCE_LICENSE_NONE].join(", ")}`
      )
    );
  }
}

function checkOptionalStringOrObject(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (
    value !== undefined &&
    typeof value !== "string" &&
    !isSchemaRecord(value)
  )
    diagnostics.push(
      diagnostic(path, code, `${path} must be a string or object`)
    );
}

function checkOptionalSourceAuthor(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value === "string") {
    if (value.trim().length === 0)
      diagnostics.push(
        diagnostic(path, "schema/source-metadata/author", `${path} must not be empty`)
      );
    return;
  }
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(path, "schema/source-metadata/author", `${path} must be a string or object`)
    );
    return;
  }
  checkRequiredNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/source-metadata/author-name",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.email,
    `${path}.email`,
    "schema/source-metadata/author-email",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.url,
    `${path}.url`,
    "schema/source-metadata/author-url",
    diagnostics
  );
}

function checkOptionalSourceAuthorObject(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(path, "schema/source-metadata/owner", `${path} must be an object`)
    );
    return;
  }
  checkRequiredNonEmptyString(
    value.name,
    `${path}.name`,
    "schema/source-metadata/owner-name",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.email,
    `${path}.email`,
    "schema/source-metadata/owner-email",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.url,
    `${path}.url`,
    "schema/source-metadata/owner-url",
    diagnostics
  );
}

function checkOptionalStringOrPositiveInteger(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (
    value !== undefined &&
    typeof value !== "string" &&
    !(typeof value === "number" && Number.isInteger(value) && value > 0)
  ) {
    diagnostics.push(
      diagnostic(path, code, `${path} must be a string or positive integer`)
    );
  }
}

function checkOptionalSupportedSourceSchema(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    diagnostics.push(
      diagnostic(path, code, `${path} must be a positive integer`)
    );
    return;
  }
  if (value !== 1) {
    diagnostics.push(diagnostic(path, code, `${path} must be 1`));
  }
}

function checkOptionalSemverString(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value !== "string" || value.trim().length === 0) {
    diagnostics.push(
      diagnostic(path, code, `${path} must be a semantic version string`)
    );
    return;
  }
  if (!semverPattern.test(value))
    diagnostics.push(
      diagnostic(path, code, `${path} must be a semantic version`)
    );
}

function checkOptionalNonEmptyString(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (
    value !== undefined &&
    (typeof value !== "string" || value.trim().length === 0)
  )
    diagnostics.push(
      diagnostic(path, code, `${path} must be a non-empty string`)
    );
}

function checkOptionalObject(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value !== undefined && !isSchemaRecord(value))
    diagnostics.push(diagnostic(path, code, `${path} must be an object`));
}

function checkSkillMetadata(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(diagnostic(path, code, `${path} must be an object`));
    return;
  }
  const renderedSchema = value[RENDERED_METADATA_SCHEMA_KEY];
  if (
    renderedSchema !== undefined &&
    renderedSchema !== RENDERED_METADATA_SCHEMA_VERSION
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.${RENDERED_METADATA_SCHEMA_KEY}`,
        `${code}-skillset-schema`,
        `${path}.${RENDERED_METADATA_SCHEMA_KEY} must be ${RENDERED_METADATA_SCHEMA_VERSION}`
      )
    );
  }
  checkOptionalSemverString(
    value.version,
    `${path}.version`,
    `${code}-version`,
    diagnostics
  );
}

function checkTargetBlock(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (isSchemaRecord(value) && value.opaque !== undefined) {
    const opaquePath = `${path}.opaque`;
    if (code !== "schema/plugin-config/target") {
      diagnostics.push(diagnostic(opaquePath, code, `${opaquePath} is only supported in a plugin skillset.yaml`));
    } else if (!Array.isArray(value.opaque) || value.opaque.some((directory) => typeof directory !== "string" || !isPortableBundleDestination(directory) || /[\u0000-\u001f\u007f]/.test(directory)) || new Set(value.opaque).size !== value.opaque.length) {
      diagnostics.push(diagnostic(opaquePath, "schema/plugin-config/opaque", `${opaquePath} must be a unique list of contained relative directory paths without traversal or control characters`));
    }
  }
  if (
    value !== undefined &&
    value !== true &&
    value !== false &&
    !isSchemaRecord(value)
  )
    diagnostics.push(
      diagnostic(path, code, `${path} must be true, false, or an object`)
    );
}

function checkTargetBundleDestinations(
  value: SchemaJsonRecord,
  path: string,
  context: ConfigValidationContext,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  for (const target of TARGET_NAMES) {
    const block = value[target];
    if (!isSchemaRecord(block) || block.bundle === undefined) continue;
    const bundlePath = `${path}.${target}.bundle`;
    const code = `schema/${context.code}/bundle`;
    if (!context.supportsBundleDestinations) {
      diagnostics.push(
        diagnostic(
          bundlePath,
          code,
          `${bundlePath} is only supported in a plugin skillset.yaml`
        )
      );
      continue;
    }
    if (target !== "claude") {
      diagnostics.push(
        diagnostic(
          bundlePath,
          code,
          `${bundlePath} is not supported; bundle destinations are only available for the claude target`
        )
      );
      continue;
    }
    const bundle = block.bundle;
    if (!isSchemaRecord(bundle)) {
      diagnostics.push(
        diagnostic(bundlePath, code, `${bundlePath} must be an object`)
      );
      continue;
    }
    for (const key of Object.keys(bundle)) {
      if (key !== "path") {
        diagnostics.push(
          diagnostic(`${bundlePath}.${key}`, code, `unsupported key ${key}`)
        );
      }
    }
    if (
      typeof bundle.path !== "string" ||
      !isPortableBundleDestination(bundle.path)
    ) {
      diagnostics.push(
        diagnostic(
          `${bundlePath}.path`,
          code,
          `${bundlePath}.path must be a workspace-relative directory path using forward slashes without traversal`
        )
      );
    }
  }
}

/** Mirrors the JSON Schema `fixedSkillOutputSelection`: provider skill roots are fixed. */
function checkFixedSkillOutputSelections(
  value: SchemaJsonRecord,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  for (const target of TARGET_NAMES) {
    const block = value[target];
    if (!isSchemaRecord(block) || block.skills === undefined) continue;
    const skills = block.skills;
    const skillsPath = `${path}.${target}.skills`;
    if (typeof skills === "boolean") continue;
    if (Array.isArray(skills)) {
      checkOptionalStringArray(skills, skillsPath, code, diagnostics);
      continue;
    }
    if (!isSchemaRecord(skills)) {
      diagnostics.push(
        diagnostic(
          skillsPath,
          code,
          `${skillsPath} must be true, false, a string array, or an object`
        )
      );
      continue;
    }
    if (Object.hasOwn(skills, "path"))
      diagnostics.push(
        diagnostic(
          `${skillsPath}.path`,
          code,
          `unsupported ${skillsPath}.path; provider skill roots are fixed`
        )
      );
    checkOptionalBoolean(skills.enabled, `${skillsPath}.enabled`, code, diagnostics);
    checkOptionalStringArray(skills.include, `${skillsPath}.include`, code, diagnostics);
  }
}

function isPortableBundleDestination(value: string): boolean {
  if (value.length === 0 || value !== value.trim() || value.includes("\\")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  return value
    .split("/")
    .every(
      (segment) => segment !== "" && segment !== "." && segment !== ".."
    );
}

function checkAgentTargetBlock(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  checkTargetBlock(value, path, code, diagnostics);
  if (!isSchemaRecord(value) || value.skills === undefined) return;
  if (!Array.isArray(value.skills)) {
    diagnostics.push(
      diagnostic(
        `${path}.skills`,
        "schema/agent-frontmatter/target-skills",
        `${path}.skills must be an array of managed strings or { native: string } entries`
      )
    );
    return;
  }
  for (const [index, entry] of value.skills.entries()) {
    if (typeof entry === "string" && entry.length > 0) continue;
    if (
      isSchemaRecord(entry) &&
      Object.keys(entry).length === 1 &&
      typeof entry.native === "string" &&
      isProviderNativeReferenceName(entry.native)
    ) {
      continue;
    }
    diagnostics.push(
      diagnostic(
        `${path}.skills[${index}]`,
        "schema/agent-frontmatter/target-skills",
        `${path}.skills[${index}] must be a non-empty managed string or exactly { native: <non-blank string without surrounding whitespace> }`
      )
    );
  }
}

function checkTargetFeature(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value !== undefined && value !== false && !isSchemaRecord(value))
    diagnostics.push(
      diagnostic(path, code, `${path} must be false or an object`)
    );
}

function checkPluginFeature(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (
    value !== undefined &&
    value !== true &&
    value !== false &&
    !isSchemaRecord(value)
  ) {
    diagnostics.push(
      diagnostic(path, code, `${path} must be true, false, or an object`)
    );
  }
}

function checkOptionalDialect(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value !== undefined && value !== "claude")
    diagnostics.push(
      diagnostic(path, code, `${path} must be claude when present`)
    );
}

function checkCompatibility(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (
    value !== undefined &&
    (typeof value !== "string" || [...value].length < 1 || [...value].length > 500)
  ) {
    diagnostics.push(
      diagnostic(path, "schema/skill-frontmatter/compatibility", `${path} must be a string between 1 and 500 characters`)
    );
  }
}

function checkImplicitInvocation(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || typeof value === "boolean") return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/skill-frontmatter/implicit-invocation",
        `${path} must be a boolean or target map of booleans`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    targetNames,
    path,
    "schema/skill-frontmatter/implicit-invocation-key",
    diagnostics
  );
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined && typeof item !== "boolean")
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          "schema/skill-frontmatter/implicit-invocation",
          `${path}.${key} must be a boolean`
        )
      );
  }
}

function checkAllowedTools(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || value === false) return;
  if (typeof value === "string") {
    if (value.trim().length === 0)
      diagnostics.push(
        diagnostic(
          path,
          "schema/skill-frontmatter/allowed-tools",
          `${path} must be a non-empty string`
        )
      );
    return;
  }
  if (isStringArray(value) && value.length > 0) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/skill-frontmatter/allowed-tools",
        `${path} must be false, a string, a string array, or a target map`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    allowedToolsTargetKeys,
    path,
    "schema/skill-frontmatter/allowed-tools-key",
    diagnostics
  );
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" && item.trim().length === 0) {
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          "schema/skill-frontmatter/allowed-tools",
          `${path}.${key} must be a non-empty string`
        )
      );
    } else if (
      item !== undefined &&
      item !== false &&
      typeof item !== "string" &&
      !(isStringArray(item) && item.length > 0)
    ) {
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          "schema/skill-frontmatter/allowed-tools",
          `${path}.${key} must be false, a string, or a string array`
        )
      );
    }
  }
}

function checkToolsPolicy(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (value === "readonly") return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/skill-frontmatter/tools",
        `${path} must be readonly or an object`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    toolsPolicyKeys,
    path,
    "schema/skill-frontmatter/tools-key",
    diagnostics
  );
  if (value.allow !== undefined || value.deny !== undefined) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/skill-frontmatter/tools-native",
        `${path}.allow and ${path}.deny must live under a provider block`
      )
    );
  }
  checkPortableTools(value, path, diagnostics);
  for (const target of TARGET_NAMES) {
    checkProviderTools(value[target], `${path}.${target}`, diagnostics);
  }
}

function checkProviderTools(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/skill-frontmatter/tools-provider",
        `${path} must be an object`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    toolsProviderKeys,
    path,
    "schema/skill-frontmatter/tools-provider-key",
    diagnostics
  );
  checkNativeRules(value.allow, `${path}.allow`, diagnostics);
  checkNativeRules(value.deny, `${path}.deny`, diagnostics);
  checkPortableTools(value, path, diagnostics);
}

function checkPortableTools(
  value: SchemaJsonRecord,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  checkOptionalBoolean(
    value.read,
    `${path}.read`,
    "schema/skill-frontmatter/tools-bool",
    diagnostics
  );
  checkOptionalBoolean(
    value.search,
    `${path}.search`,
    "schema/skill-frontmatter/tools-bool",
    diagnostics
  );
  checkOptionalBoolean(
    value.write,
    `${path}.write`,
    "schema/skill-frontmatter/tools-bool",
    diagnostics
  );
  checkShellTool(value.shell, `${path}.shell`, diagnostics);
  checkMcpTool(value.mcp, `${path}.mcp`, diagnostics);
}

function checkNativeRules(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || value === false) return;
  if (typeof value === "string") {
    if (value.trim().length === 0)
      diagnostics.push(
        diagnostic(
          path,
          "schema/skill-frontmatter/tools-native",
          `${path} must be a non-empty string`
        )
      );
    return;
  }
  if (isStringArray(value) && value.length > 0) return;
  diagnostics.push(
    diagnostic(
      path,
      "schema/skill-frontmatter/tools-native",
      `${path} must be a native rule string or string array`
    )
  );
}

function checkOptionalBoolean(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value !== undefined && typeof value !== "boolean")
    diagnostics.push(diagnostic(path, code, `${path} must be true or false`));
}

function checkShellTool(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || typeof value === "boolean") return;
  if (typeof value === "string") {
    if (value.trim().length === 0)
      diagnostics.push(
        diagnostic(
          path,
          "schema/skill-frontmatter/tools-shell",
          `${path} must be a non-empty shell pattern`
        )
      );
    return;
  }
  if (isStringArray(value) && value.length > 0) return;
  diagnostics.push(
    diagnostic(
      path,
      "schema/skill-frontmatter/tools-shell",
      `${path} must be true, false, a shell pattern, or a shell pattern list`
    )
  );
}

function checkMcpTool(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || value === false) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/skill-frontmatter/tools-mcp",
        `${path} must be false or an object keyed by literal MCP server name`
      )
    );
    return;
  }
  for (const [server, serverValue] of Object.entries(value)) {
    if (server.trim().length === 0 || server.includes("*")) {
      diagnostics.push(
        diagnostic(
          `${path}.${server}`,
          "schema/skill-frontmatter/tools-mcp-server",
          `${path}.${server} must use a literal MCP server name`
        )
      );
    }
    if (serverValue === undefined) continue;
    if (typeof serverValue === "boolean") continue;
    if (typeof serverValue === "string") {
      if (serverValue.trim().length === 0)
        diagnostics.push(
          diagnostic(
            `${path}.${server}`,
            "schema/skill-frontmatter/tools-mcp",
            `${path}.${server} must be a non-empty tool glob`
          )
        );
      continue;
    }
    if (isStringArray(serverValue) && serverValue.length > 0) continue;
    diagnostics.push(
      diagnostic(
        `${path}.${server}`,
        "schema/skill-frontmatter/tools-mcp",
        `${path}.${server} must be true, false, a tool glob, or a tool glob list`
      )
    );
  }
}

function checkSourceOrigin(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/source-metadata/origin",
        `${path} must be an object`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["path", "ref", "repo"]),
    path,
    "schema/source-metadata/origin-key",
    diagnostics
  );
  if (typeof value.path !== "string" || value.path.trim().length === 0) {
    diagnostics.push(
      diagnostic(
        `${path}.path`,
        "schema/source-metadata/origin",
        `${path}.path must be a non-empty string`
      )
    );
  }
  checkOptionalNonEmptyString(
    value.repo,
    `${path}.repo`,
    "schema/source-metadata/origin",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.ref,
    `${path}.ref`,
    "schema/source-metadata/origin",
    diagnostics
  );
  if ((value.repo === undefined) !== (value.ref === undefined)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/source-metadata/origin",
        `${path} must set repo and ref together`
      )
    );
  }
}

function checkOptionalStringArray(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    diagnostics.push(diagnostic(path, code, `${path} must be a string array`));
    return;
  }
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string")
      diagnostics.push(
        diagnostic(`${path}[${index}]`, code, `${path} entries must be strings`)
      );
  }
}

function checkOptionalNonEmptyStringArray(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    diagnostics.push(diagnostic(path, code, `${path} must be a string array`));
    return;
  }
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || item.trim().length === 0)
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          code,
          `${path} entries must be non-empty strings`
        )
      );
  }
}

function checkHookEventGroups(
  value: SchemaJsonValue | undefined,
  event: string,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!Array.isArray(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/hook/event",
        `hook event ${event} must be an array`
      )
    );
    return;
  }
  for (const [index, group] of value.entries()) {
    const groupPath = `${path}[${index}]`;
    if (!isSchemaRecord(group)) {
      diagnostics.push(
        diagnostic(
          groupPath,
          "schema/hook/group",
          `hook event ${event} entries must be objects`
        )
      );
      continue;
    }
    if (
      group.matcher !== undefined &&
      typeof group.matcher !== "string" &&
      !isSchemaRecord(group.matcher)
    ) {
      diagnostics.push(
        diagnostic(
          `${groupPath}.matcher`,
          "schema/hook/matcher",
          `hook event ${event} matcher must be a string or object when present`
        )
      );
    }
    if (group.hooks !== undefined && group.statusMessage !== undefined) {
      diagnostics.push(
        diagnostic(
          `${groupPath}.statusMessage`,
          "schema/hook/status-message",
          `hook event ${event} group statusMessage must be set on each handler`
        )
      );
    } else {
      checkOptionalNonEmptyString(
        group.statusMessage,
        `${groupPath}.statusMessage`,
        "schema/hook/status-message",
        diagnostics
      );
    }
    if (group.hooks !== undefined && !Array.isArray(group.hooks)) {
      diagnostics.push(
        diagnostic(
          `${groupPath}.hooks`,
          "schema/hook/hooks",
          `hook event ${event} hooks must be an array`
        )
      );
      continue;
    }
    if (Array.isArray(group.hooks))
      checkHookHandlers(group.hooks, event, `${groupPath}.hooks`, diagnostics);
  }
}

function checkHookHandlers(
  handlers: readonly SchemaJsonValue[],
  event: string,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  for (const [index, handler] of handlers.entries()) {
    const handlerPath = `${path}[${index}]`;
    if (!isSchemaRecord(handler)) {
      diagnostics.push(
        diagnostic(
          handlerPath,
          "schema/hook/handler",
          `hook event ${event} hook handlers must be objects`
        )
      );
      continue;
    }
    if (typeof handler.type !== "string" || handler.type.trim().length === 0) {
      diagnostics.push(
        diagnostic(
          `${handlerPath}.type`,
          "schema/hook/handler-type",
          `hook event ${event} hook handlers must include a non-empty string type`
        )
      );
    }
    checkOptionalNonEmptyString(
      handler.command,
      `${handlerPath}.command`,
      "schema/hook/handler-command",
      diagnostics
    );
    checkOptionalNonEmptyString(
      handler.prompt,
      `${handlerPath}.prompt`,
      "schema/hook/handler-prompt",
      diagnostics
    );
    checkOptionalNonEmptyString(
      handler.agent,
      `${handlerPath}.agent`,
      "schema/hook/handler-agent",
      diagnostics
    );
    checkOptionalNonEmptyString(
      handler.statusMessage,
      `${handlerPath}.statusMessage`,
      "schema/hook/status-message",
      diagnostics
    );
    if (handler.async !== undefined && typeof handler.async !== "boolean") {
      diagnostics.push(
        diagnostic(
          `${handlerPath}.async`,
          "schema/hook/handler-async",
          `hook event ${event} async must be a boolean when present`
        )
      );
    }
    if (
      handler.timeout !== undefined &&
      !(
        typeof handler.timeout === "number" &&
        Number.isFinite(handler.timeout) &&
        handler.timeout >= 0
      )
    ) {
      diagnostics.push(
        diagnostic(
          `${handlerPath}.timeout`,
          "schema/hook/handler-timeout",
          `hook event ${event} timeout must be a non-negative finite number when present`
        )
      );
    }
  }
}

function checkHookAttachments(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        code,
        "hooks must be an object keyed by event name or auto"
      )
    );
    return;
  }
  for (const [event, entries] of Object.entries(value).sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    if (event.trim().length === 0) {
      diagnostics.push(
        diagnostic(
          `${path}.${event}`,
          code,
          "hook attachment event names must be non-empty"
        )
      );
    }
    if (!Array.isArray(entries) || entries.length === 0) {
      diagnostics.push(
        diagnostic(
          `${path}.${event}`,
          code,
          "hook attachment entries must be a non-empty array"
        )
      );
      continue;
    }
    for (const [index, entry] of entries.entries()) {
      checkHookAttachmentEntry(
        entry,
        `${path}.${event}[${index}]`,
        code,
        diagnostics
      );
    }
  }
}

function checkHookAttachmentEntry(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (typeof value === "string") {
    if (value.trim().length === 0)
      diagnostics.push(
        diagnostic(
          path,
          code,
          "hook attachment references must be non-empty strings"
        )
      );
    return;
  }
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        code,
        "hook attachment entries must be strings or objects"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["hook", "match", "providers", "status"]),
    path,
    `${code}-key`,
    diagnostics
  );
  if (typeof value.hook !== "string" || value.hook.trim().length === 0) {
    diagnostics.push(
      diagnostic(
        `${path}.hook`,
        code,
        "hook attachment objects must include a non-empty hook"
      )
    );
  }
  checkHookAttachmentMatch(value.match, `${path}.match`, code, diagnostics);
  checkHookAttachmentProviders(
    value.providers,
    `${path}.providers`,
    code,
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.status,
    `${path}.status`,
    code,
    diagnostics
  );
}

function checkHookAttachmentMatch(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (
    value !== undefined &&
    typeof value !== "string" &&
    !isSchemaRecord(value)
  ) {
    diagnostics.push(
      diagnostic(
        path,
        code,
        "hook attachment match must be a string or object when present"
      )
    );
  }
  if (typeof value === "string" && value.trim().length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        code,
        "hook attachment match must be non-empty when present"
      )
    );
  }
}

function checkHookAttachmentProviders(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        code,
        "hook attachment providers must be a non-empty array when present"
      )
    );
    return;
  }
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || !targetNames.has(item)) {
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          code,
          `hook attachment providers entries must be ${targetListText}`
        )
      );
      continue;
    }
    if (seen.has(item))
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          `${code}-duplicate`,
          `duplicate hook attachment provider ${item}`
        )
      );
    seen.add(item);
  }
}

function checkAdaptiveHookEvents(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!Array.isArray(value) || value.length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/events",
        "adaptive hook events must be a non-empty string array"
      )
    );
    return;
  }
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || item.trim().length === 0) {
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          "schema/adaptive-hook/events",
          "adaptive hook events entries must be non-empty strings"
        )
      );
      continue;
    }
    if (seen.has(item))
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          "schema/adaptive-hook/events-duplicate",
          `duplicate adaptive hook event ${item}`
        )
      );
    seen.add(item);
  }
}

function checkAdaptiveHookProviders(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/providers",
        "adaptive hook providers must be a non-empty array when present"
      )
    );
    return;
  }
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || !targetNames.has(item)) {
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          "schema/adaptive-hook/providers",
          `adaptive hook providers entries must be ${targetListText}`
        )
      );
      continue;
    }
    if (seen.has(item))
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          "schema/adaptive-hook/providers-duplicate",
          `duplicate adaptive hook provider ${item}`
        )
      );
    seen.add(item);
  }
}

function checkAdaptiveHookMatch(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (
    value !== undefined &&
    typeof value !== "string" &&
    !isSchemaRecord(value)
  ) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/match",
        "adaptive hook match must be a string or object when present"
      )
    );
  }
  if (typeof value === "string" && value.trim().length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/match",
        "adaptive hook match must be non-empty when present"
      )
    );
  }
}

const adaptiveHookContextStrategies = new Set(["inline", "none", "toolkit"]);
const adaptiveHookContextEnvFields = new Set([
  "hook.event",
  "provider",
  "session.id",
]);

function checkAdaptiveHookContext(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/context",
        "adaptive hook context must be an object when present"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["env", "includeRaw", "strategy"]),
    path,
    "schema/adaptive-hook/context-key",
    diagnostics
  );
  if (
    typeof value.strategy !== "string" ||
    !adaptiveHookContextStrategies.has(value.strategy)
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.strategy`,
        "schema/adaptive-hook/context-strategy",
        "adaptive hook context.strategy must be inline, none, or toolkit"
      )
    );
  }
  if (value.includeRaw !== undefined && typeof value.includeRaw !== "boolean") {
    diagnostics.push(
      diagnostic(
        `${path}.includeRaw`,
        "schema/adaptive-hook/context-include-raw",
        "adaptive hook context.includeRaw must be a boolean"
      )
    );
  }
  if (value.env !== undefined)
    checkAdaptiveHookContextEnv(value.env, `${path}.env`, diagnostics);
  if (
    value.strategy === "inline" &&
    (!Array.isArray(value.env) || value.env.length === 0)
  ) {
    diagnostics.push(
      diagnostic(
        `${path}.env`,
        "schema/adaptive-hook/context-env",
        "adaptive hook context.env must be a non-empty array for inline strategy"
      )
    );
  }
}

function checkAdaptiveHookContextEnv(
  value: SchemaJsonValue,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!Array.isArray(value) || value.length === 0) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/context-env",
        "adaptive hook context.env must be a non-empty array when present"
      )
    );
    return;
  }
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || !adaptiveHookContextEnvFields.has(item)) {
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          "schema/adaptive-hook/context-env",
          "adaptive hook context.env entries must be provider, hook.event, or session.id"
        )
      );
      continue;
    }
    if (seen.has(item))
      diagnostics.push(
        diagnostic(
          `${path}[${index}]`,
          "schema/adaptive-hook/context-env-duplicate",
          `duplicate adaptive hook context env field ${item}`
        )
      );
    seen.add(item);
  }
}

function checkAdaptiveHookRun(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/run",
        "adaptive hook run must be an object"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["args", "command", "cwd", "env", "script"]),
    path,
    "schema/adaptive-hook/run-key",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.command,
    `${path}.command`,
    "schema/adaptive-hook/run-command",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.script,
    `${path}.script`,
    "schema/adaptive-hook/run-script",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.cwd,
    `${path}.cwd`,
    "schema/adaptive-hook/run-cwd",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.args,
    `${path}.args`,
    "schema/adaptive-hook/run-args",
    diagnostics
  );
  checkStringRecord(
    value.env,
    `${path}.env`,
    "schema/adaptive-hook/run-env",
    diagnostics
  );
  if (value.command === undefined && value.script === undefined) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/run-handler",
        "adaptive hook run must include command or script"
      )
    );
  }
  if (typeof value.script === "string")
    checkRuntimePath(value.script, `${path}.script`, "script", diagnostics);
  if (typeof value.cwd === "string")
    checkSafeRelativePath(value.cwd, `${path}.cwd`, "cwd", diagnostics);
}

function checkStringRecord(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(path, code, `${path} must be an object when present`)
    );
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string")
      diagnostics.push(
        diagnostic(`${path}.${key}`, code, `${path}.${key} must be a string`)
      );
  }
}

function checkRuntimePath(
  value: string,
  path: string,
  label: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  checkSafeRelativePath(value, path, label, diagnostics);
  if (!new RegExp(ADAPTIVE_HOOK_SCRIPT_PREFIX_PATTERN, "u").test(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/runtime-path-proof",
        `adaptive hook ${label} must use ./ or {{scripts.dir}}/`
      )
    );
  }
}

function checkSafeRelativePath(
  value: string,
  path: string,
  label: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (new RegExp(ADAPTIVE_HOOK_UNSAFE_RELATIVE_PATH_PATTERN, "u").test(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/adaptive-hook/path",
        `adaptive hook ${label} must not be absolute or escape with ..`
      )
    );
  }
}

function checkOptionalChangeId(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !/^[0-9a-f]{12}$/.test(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/change-entry/id",
        "pending change id must be 12 lower-case hex characters"
      )
    );
  }
}

function checkChangeBump(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/change-entry/bump",
        "pending change entry requires bump: major, minor, patch, or none"
      )
    );
    return;
  }
  if (
    value !== "major" &&
    value !== "minor" &&
    value !== "patch" &&
    value !== "none"
  ) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/change-entry/bump",
        "pending change entry requires bump: major, minor, patch, or none"
      )
    );
  }
}

function checkChangeScopes(
  value: SchemaJsonRecord,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value.scope === undefined && value.scopes === undefined) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/change-entry/scope",
        "pending change entry requires scope"
      )
    );
    return;
  }
  checkOptionalNonEmptyString(
    value.scope,
    `${path}.scope`,
    "schema/change-entry/scope",
    diagnostics
  );
  checkOptionalNonEmptyStringArray(
    value.scopes,
    `${path}.scopes`,
    "schema/change-entry/scopes",
    diagnostics
  );
}

function checkChangeGroup(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined || typeof value === "string") return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/change-entry/group",
        "group must be a string or an object with id"
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    new Set(["id", "provider"]),
    path,
    "schema/change-entry/group-key",
    diagnostics
  );
  if (typeof value.id !== "string" || value.id.trim().length === 0) {
    diagnostics.push(
      diagnostic(
        `${path}.id`,
        "schema/change-entry/group",
        "group id must be non-empty"
      )
    );
  }
  checkOptionalNonEmptyString(
    value.provider,
    `${path}.provider`,
    "schema/change-entry/group-provider",
    diagnostics
  );
}

function checkChangeEvidence(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (value === undefined) return;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries())
      checkChangeEvidenceEntry(item, `${path}[${index}]`, diagnostics);
    return;
  }
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/change-entry/evidence",
        "evidence must be an array or object when present"
      )
    );
    return;
  }
  checkOptionalNonEmptyString(
    value.hash,
    `${path}.hash`,
    "schema/change-entry/evidence-hash",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.sourceHash,
    `${path}.sourceHash`,
    "schema/change-entry/evidence-hash",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.currentHash,
    `${path}.currentHash`,
    "schema/change-entry/evidence-hash",
    diagnostics
  );
  for (const [key, item] of Object.entries(value)) {
    if (key === "hash" || key === "sourceHash" || key === "currentHash")
      continue;
    if (typeof item === "string") {
      if (item.trim().length === 0)
        diagnostics.push(
          diagnostic(
            `${path}.${key}`,
            "schema/change-entry/evidence-hash",
            "evidence hash values must be non-empty strings"
          )
        );
      continue;
    }
    checkChangeEvidenceEntry(item, `${path}.${key}`, diagnostics);
  }
}

function checkChangeEvidenceEntry(
  value: SchemaJsonValue | undefined,
  path: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        "schema/change-entry/evidence",
        "evidence entries must be objects"
      )
    );
    return;
  }
  checkOptionalNonEmptyString(
    value.scope,
    `${path}.scope`,
    "schema/change-entry/evidence-scope",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.hash,
    `${path}.hash`,
    "schema/change-entry/evidence-hash",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.sourceHash,
    `${path}.sourceHash`,
    "schema/change-entry/evidence-hash",
    diagnostics
  );
  checkOptionalNonEmptyString(
    value.currentHash,
    `${path}.currentHash`,
    "schema/change-entry/evidence-hash",
    diagnostics
  );
}

function isStringArray(value: SchemaJsonValue): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.trim().length > 0)
  );
}

function checkBooleanRecord(
  value: SchemaJsonValue | undefined,
  path: string,
  allowedKeys: KeySet,
  diagnostics: SkillsetSchemaDiagnostic[],
  codePrefix = "schema/workspace-config"
): void {
  if (value === undefined) return;
  if (!isSchemaRecord(value)) {
    diagnostics.push(
      diagnostic(
        path,
        `${codePrefix}/boolean-record`,
        `${path} must be an object`
      )
    );
    return;
  }
  checkAllowedKeys(
    value,
    allowedKeys,
    path,
    `${codePrefix}/boolean-record-key`,
    diagnostics
  );
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined && typeof item !== "boolean")
      diagnostics.push(
        diagnostic(
          `${path}.${key}`,
          `${codePrefix}/boolean-record-value`,
          `${path}.${key} must be a boolean`
        )
      );
  }
}

function checkAllowedKeys(
  record: SchemaJsonRecord,
  allowed: KeySet,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  for (const key of Object.keys(record).sort()) {
    if (!allowed.has(key))
      diagnostics.push(
        diagnostic(`${path}.${key}`, code, `unsupported key ${key}`)
      );
  }
}

function checkRequiredNonEmptyString(
  value: SchemaJsonValue | undefined,
  path: string,
  code: string,
  diagnostics: SkillsetSchemaDiagnostic[]
): void {
  if (typeof value !== "string" || value.trim().length === 0)
    diagnostics.push(
      diagnostic(path, code, `${path} must be a non-empty string`)
    );
}

function result(
  diagnostics: readonly SkillsetSchemaDiagnostic[]
): SkillsetSchemaValidationResult {
  return {
    diagnostics,
    ok: diagnostics.length === 0,
  };
}
