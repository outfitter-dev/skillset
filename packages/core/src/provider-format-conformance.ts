import { checkClaudeMisplacedHooks } from "./claude-hook-guard-scan";
import { checkClaudeInlineHooks } from "./claude-inline-hooks-conformance";
import { checkClaudeHookReferences } from "./claude-hook-reference-conformance";
import { checkClaudeExperimental } from "./claude-experimental-conformance";
import { checkClaudeMonitors } from "./claude-monitor-conformance";
import { checkClaudeLspServers } from "./claude-lsp-conformance";
import { CLAUDE_COMPONENT_REFERENCE_POLICY } from "@skillset/provider-evidence";
import { checkClaudeComponentReferences } from "./claude-component-reference-conformance";
import { checkClaudeDependencies } from "./claude-dependency-conformance";
import { checkClaudeMcpServers } from "./claude-mcp-conformance";
import { checkClaudeChannels, checkClaudeUserConfig } from "./claude-user-config-conformance";
import { checkClaudeCommandMap } from "./claude-command-map-conformance";
import { checkCodexLegacyInterface } from "./codex-legacy-interface-conformance";
import {
  CURSOR_MARKETPLACE_METADATA_FIELD_TYPES,
  CURSOR_VARIABLES_REQUIRED_FIELDS,
  CURSOR_VARIABLES_TYPE,
  getProviderDestinationFormatSnapshot,
  isCodexAgentsMdPath,
  isCursorSemver,
} from "@skillset/provider-evidence";

import { AGENT_PLUGIN_MANIFEST_SCHEMA } from "./agent-plugin-manifest";
import {
  agentPluginManifestFields,
  CHATGPT_INTERFACE_FIELD_TYPES,
  CHATGPT_INTERFACE_FIELDS,
  CHATGPT_MARKETPLACE_POLICY,
  CLAUDE_PLUGIN_FIELD_TYPES,
} from "./manifest-field-contracts";
import {
  checkClaudeAuthorObject,
  checkClaudeMarketplace,
  isClaudeMarketplacePath,
} from "./claude-format-conformance";
import { CLAUDE_HOOK_EVENTS, validateHookDefinition } from "./hooks";
import {
  checkFieldTypes,
  checkRequiredFields,
  checkUnknownFields,
  errorMessage,
  issue,
  jsonSchemaSummary,
  parseJsonRecord,
  parseTomlRecord,
  type ProviderFormatConformanceFile,
  type ProviderFormatConformanceIssue,
  type ProviderFormatConformanceRole,
} from "./provider-format-conformance-validation";
import { compareStrings } from "./path";
import { skillConformanceAncillaryPaths } from "./skill-conformance-ownership";
import { pluginComponentPath } from "./plugin-component-paths";
import { AGENT_SKILLS_FRONTMATTER_KEYS } from "./render-agent-skills-standard";
import type { SkillsetRenderResult } from "./render-result";
import type { JsonRecord, JsonValue, RenderedFile, TargetName } from "./types";
import { isJsonRecord, parseMarkdown } from "./yaml";
import { DEFAULT_PLUGIN_OUTPUT_ROOT, isLegacyCodexPluginManifestPath, isTargetMarketplacePath, isTargetPluginManifestPath, LEGACY_CHATGPT_BUNDLE_SEGMENT } from "./plugin-output";

const textDecoder = new TextDecoder();

export type {
  ProviderFormatConformanceFile,
  ProviderFormatConformanceIssue,
  ProviderFormatConformanceIssueCode,
} from "./provider-format-conformance-validation";

export interface ProviderFormatConformanceReport {
  readonly checkedFiles: number;
  readonly issues: readonly ProviderFormatConformanceIssue[];
  readonly ok: boolean;
}

export function checkProviderFormatConformance(
  files: readonly ProviderFormatConformanceFile[]
): ProviderFormatConformanceReport {
  const issuesByIdentity = new Map<string, ProviderFormatConformanceIssue>();
  for (const file of files) {
    for (const role of file.roles?.length ? file.roles : [file]) {
      const roleFile = {
        content: file.content,
        path: file.path,
        ...role,
        ...(file.roles === undefined ? {} : { roles: file.roles }),
      };
      for (const finding of checkProviderFormatConformanceFile(roleFile)) {
        issuesByIdentity.set(issueIdentity(finding), finding);
      }
    }
  }
  const issues = [...issuesByIdentity.values()];
  return {
    checkedFiles: new Set(files.map((file) => file.path)).size,
    issues: issues.sort(compareIssues),
    ok: issues.length === 0,
  };
}

export function formatProviderFormatConformanceReport(
  report: ProviderFormatConformanceReport
): string {
  if (report.ok) {
    return `skillset: provider format conformance passed for ${report.checkedFiles} files`;
  }
  return [
    `skillset: provider format conformance failed with ${report.issues.length} ${report.issues.length === 1 ? "issue" : "issues"}`,
    ...report.issues.map((issue) =>
      `- ${issue.outputPath} ${issue.code === "unclassified-skill" ? "compiler ownership" : issue.providerRef}: ${issue.message}`
    ),
  ].join("\n");
}

export function providerFormatConformanceFiles(
  rendered: readonly RenderedFile[],
  renderResults: readonly SkillsetRenderResult[] = []
): readonly ProviderFormatConformanceFile[] {
  const ancillaryPaths = skillConformanceAncillaryPaths(rendered);
  const renderedByPath = new Map(rendered.map((file) => [file.path, file]));
  const selected = new Map<string, ProviderFormatConformanceFile>();
  const nonSkillOutputs = new Set(renderResults
    .filter((outcome) => outcome.destination !== undefined && outcome.destination !== "skill" && !isProviderFormatConformanceOutcome(outcome))
    .flatMap((outcome) => (outcome.outputs ?? []).map((output) => output.path)));

  for (const outcome of renderResults) {
    if (outcome.outputs === undefined) continue;
    if (!isProviderFormatConformanceOutcome(outcome)) continue;
    for (const output of outcome.outputs) {
      const file = renderedByPath.get(output.path);
      if (file === undefined) continue;
      if ((outcome.featureId === "standalone-skills" || outcome.featureId === "plugin-skills") && ancillaryPaths.has(file.path)) continue;
      const sourcePath = outcome.sourcePath ?? file.sourcePath;
      const role: ProviderFormatConformanceRole = {
        ...(outcome.destination === undefined ? {} : { destination: outcome.destination }),
        featureId: outcome.featureId,
        ...(sourcePath === undefined ? {} : { sourcePath }),
        ...(outcome.standardProfile === undefined ? {} : { standardProfile: outcome.standardProfile }),
        ...(outcome.target === undefined ? {} : { target: outcome.target }),
      };
      const roles = [...(selected.get(file.path)?.roles ?? [])];
      if (!roles.some((existing) => roleIdentity(existing) === roleIdentity(role))) roles.push(role);
      roles.sort((left, right) => {
        // Retain the historical standard-first summary fields for callers.
        const standardOrder = Number(right.standardProfile !== undefined) - Number(left.standardProfile !== undefined);
        return standardOrder || compareStrings(roleIdentity(left), roleIdentity(right));
      });
      selected.set(file.path, { ...file, ...roles[0], roles });
    }
  }

  for (const file of rendered) {
    if (selected.has(file.path) || ancillaryPaths.has(file.path) || (isSkillMarkdownPath(file.path) && nonSkillOutputs.has(file.path))) continue;
    if (isProviderFormatConformanceFile(file)) selected.set(file.path, file);
  }

  return [...selected.values()].sort((left, right) => compareStrings(left.path, right.path));
}

function roleIdentity(role: ProviderFormatConformanceRole): string {
  return JSON.stringify([role.standardProfile, role.target, role.featureId, role.destination, role.sourcePath]);
}

function isProviderFormatConformanceOutcome(outcome: SkillsetRenderResult): boolean {
  if (
    outcome.featureId === "plugin-skills" &&
    outcome.standardProfile !== undefined
  ) return true;
  if (outcome.standardProfile === "agent-skills") {
    return outcome.featureId === "standalone-skills" || outcome.featureId === "plugin-skills";
  }
  if (outcome.target === undefined) return false;
  if (outcome.featureId === "plugin-manifests") return true;
  if (outcome.featureId === "plugin-hooks") return true;
  if (outcome.featureId === "project-agents") return true;
  if (outcome.featureId === "standalone-skills") return true;
  if (outcome.featureId === "plugin-skills") return true;
  if (outcome.featureId === "plugin-agents" && outcome.target === "claude") return true;
  if (outcome.featureId === "plugin-agents" && outcome.target === "cursor") return true;
  if (outcome.featureId === "project-instructions" && outcome.target === "codex") return true;
  if (outcome.featureId === "project-instructions" && outcome.target === "cursor") return true;
  return false;
}

function isProviderFormatConformanceFile(file: RenderedFile): boolean {
  if (isChatGptMarketplacePath(file.path)) return true;
  if (isClaudeMarketplacePath(file.path)) return true;
  if (isCursorMarketplacePath(file.path)) return true;
  if (isTargetPluginManifestPath(file.path, "claude")) return true;
  if (isLegacyCodexPluginManifestPath(file.path)) return true;
  if (isSharedPluginRootManifestPath(file.path)) return true;
  if (isTargetPluginManifestPath(file.path, "cursor")) return true;
  if (isClaudeHookPath(file.path)) return true;
  if (isCodexHookPath(file.path)) return true;
  if (isCursorHookPath(file.path)) return true;
  if (isCodexAgentsMdPath(file.path)) return true;
  if (isSkillMarkdownPath(file.path)) return true;
  if (isClaudeSubagentPath(file.path)) return true;
  if (isCodexSubagentPath(file.path)) return true;
  if (isCursorAgentPath(file.path)) return true;
  if (isCursorRulePath(file.path)) return true;
  return false;
}

function checkProviderFormatConformanceFile(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  if (isChatGptMarketplacePath(file.path)) {
    return checkChatGptMarketplace(file);
  }
  if (isClaudeMarketplacePath(file.path)) {
    return checkClaudeMarketplace(file);
  }
  if (isCursorMarketplacePath(file.path)) {
    return checkCursorMarketplace(file);
  }
  if (isTargetPluginManifestPath(file.path, "claude")) {
    return checkClaudePluginManifest(file);
  }
  if (isLegacyCodexPluginManifestPath(file.path)) {
    return checkCodexPluginManifest(file);
  }
  if (isChatGptPluginManifest(file)) {
    return checkChatGptPluginManifest(file);
  }
  // The ChatGPT product package deliberately reuses the Agent Plugins and
  // Agent Skills fixed components. They are not Codex provider formats merely
  // because the compiler's canonical target identity is `codex`.
  if (
    isChatGptFixedComponent(file.path) &&
    file.standardProfile !== "agent-skills"
  ) {
    if (isSkillMarkdownPath(file.path) && file.target === undefined && file.standardProfile === undefined) {
      return checkSkillMarkdown(file);
    }
    return [];
  }
  if (isTargetPluginManifestPath(file.path, "cursor")) {
    return checkCursorPluginManifest(file);
  }
  if (isClaudeHookFile(file)) {
    return checkClaudeHooks(file);
  }
  if (isCodexHookFile(file)) {
    return checkCodexHooks(file);
  }
  if (isCursorHookFile(file)) {
    return checkCursorHooks(file);
  }
  if (isCodexAgentsMdPath(file.path)) {
    return checkAgentsMarkdown(file);
  }
  if (isClaudeSubagentFile(file)) {
    return checkClaudeSubagent(file);
  }
  if (isCodexSubagentFile(file)) {
    return checkCodexSubagent(file);
  }
  if (isCursorAgentFile(file)) {
    return checkCursorAgent(file);
  }
  if (isCursorRuleFile(file)) {
    return checkCursorRule(file);
  }
  if (isSkillMarkdownPath(file.path)) {
    return checkSkillMarkdown(file);
  }
  return [];
}

function isChatGptPluginManifest(
  file: ProviderFormatConformanceFile
): boolean {
  return isSharedPluginRootManifestPath(file.path) ||
    (
      file.path.endsWith("/plugin.json") &&
      file.featureId === "plugin-manifests" &&
      file.target === "codex"
    );
}

function isSharedPluginRootManifestPath(path: string): boolean {
  const parts = path.split("/");
  return parts.some(
    (segment, index) =>
      segment === "plugins" &&
      parts[index + 1] !== undefined &&
      parts[index + 2] === "plugin.json" &&
      index + 3 === parts.length
  );
}

function checkChatGptMarketplace(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const providerRef = "openai-agent-plugin-extension-overlay" as const;
  const parsed = parseJsonRecord(file, "codex", providerRef);
  if (!parsed.ok) return parsed.issues;
  const issues: ProviderFormatConformanceIssue[] = [
    ...checkRequiredFields(file, parsed.value, "codex", providerRef, [
      "name",
      "plugins",
    ]),
    ...checkFieldTypes(file, parsed.value, "codex", providerRef, {
      interface: "object",
      name: "string",
    }),
    ...checkUnknownFields(file, parsed.value, "codex", providerRef, [
      "interface",
      "name",
      "plugins",
    ]),
  ];
  if (!Array.isArray(parsed.value.plugins)) {
    issues.push(
      issue(
        file,
        "codex",
        providerRef,
        "invalid-field-type",
        "destination field plugins must be an array"
      )
    );
    return issues;
  }
  if (isJsonRecord(parsed.value.interface)) {
    issues.push(
      ...checkFieldTypes(file, parsed.value.interface, "codex", providerRef, {
        displayName: "string",
      }, "interface"),
      ...checkUnknownFields(
        file,
        parsed.value.interface,
        "codex",
        providerRef,
        ["displayName"],
        "interface"
      )
    );
  }
  for (const [index, plugin] of parsed.value.plugins.entries()) {
    if (!isJsonRecord(plugin)) {
      issues.push(
        issue(
          file,
          "codex",
          providerRef,
          "invalid-field-type",
          `destination field plugins[${index}] must be an object`
        )
      );
      continue;
    }
    const prefix = `plugins[${index}]`;
    issues.push(
      ...checkRequiredFields(file, plugin, "codex", providerRef, [
        "name",
        "source",
        "policy",
        "category",
      ], prefix),
      ...checkFieldTypes(file, plugin, "codex", providerRef, {
        author: "object",
        category: "string",
        description: "string",
        homepage: "string",
        interface: "object",
        keywords: "string-array",
        name: "string",
        policy: "object",
        source: "object",
        version: "string",
      }, prefix),
      ...checkUnknownFields(file, plugin, "codex", providerRef, [
        "author",
        "category",
        "description",
        "homepage",
        "interface",
        "keywords",
        "name",
        "policy",
        "source",
        "version",
      ], prefix)
    );
    if (isJsonRecord(plugin.source)) {
      issues.push(...checkChatGptMarketplaceSource(file, plugin.source, prefix));
    }
    if (isJsonRecord(plugin.policy)) {
      issues.push(...checkChatGptMarketplacePolicy(file, plugin.policy, prefix));
    }
    if (isJsonRecord(plugin.interface)) {
      issues.push(...checkChatGptMarketplaceInterface(file, plugin.interface, prefix));
    }
  }
  return issues;
}

function checkChatGptMarketplaceSource(
  file: ProviderFormatConformanceFile,
  source: JsonRecord,
  prefix: string
): readonly ProviderFormatConformanceIssue[] {
  const providerRef = "openai-agent-plugin-extension-overlay" as const;
  const kind = source.source;
  const allowed =
    kind === "local"
      ? ["path", "source"]
      : kind === "url"
        ? ["path", "ref", "sha", "source", "url"]
        : kind === "git-subdir"
          ? ["path", "ref", "sha", "source", "url"]
          : kind === "npm"
            ? ["package", "registry", "source", "version"]
            : ["source"];
  const required =
    kind === "local"
      ? ["source", "path"]
      : kind === "url"
        ? ["source", "url"]
        : kind === "git-subdir"
          ? ["source", "url", "path"]
          : kind === "npm"
            ? ["source", "package"]
            : ["source"];
  const issues = [
    ...checkRequiredFields(file, source, "codex", providerRef, required, `${prefix}.source`),
    ...checkUnknownFields(file, source, "codex", providerRef, allowed, `${prefix}.source`),
  ];
  if (!["local", "url", "git-subdir", "npm"].includes(String(kind))) {
    issues.push(issue(file, "codex", providerRef, "invalid-shape", `${prefix}.source.source must be local, url, git-subdir, or npm`));
  }
  for (const key of allowed.filter((field) => field !== "source")) {
    if (source[key] !== undefined && typeof source[key] !== "string") {
      issues.push(issue(file, "codex", providerRef, "invalid-field-type", `destination field ${prefix}.source.${key} must be a string`));
    }
  }
  if (
    (kind === "git-subdir" || kind === "url") &&
    typeof source.path === "string" &&
    (
      !source.path.startsWith("./") ||
      source.path === "./" ||
      source.path.slice(2).split("/").some((segment) =>
        segment === "" || segment === "." || segment === ".."
      )
    )
  ) {
    issues.push(
      issue(
        file,
        "codex",
        providerRef,
        "invalid-shape",
        `${prefix}.source.path must be ./-prefixed and repository-root-relative`
      )
    );
  }
  return issues;
}

function checkChatGptMarketplacePolicy(
  file: ProviderFormatConformanceFile,
  policy: JsonRecord,
  prefix: string
): readonly ProviderFormatConformanceIssue[] {
  const providerRef = "openai-agent-plugin-extension-overlay" as const;
  const issues = [
    ...checkRequiredFields(file, policy, "codex", providerRef, ["installation", "authentication"], `${prefix}.policy`),
    ...checkFieldTypes(file, policy, "codex", providerRef, {
      authentication: "string",
      installation: "string",
      products: "string-array",
    }, `${prefix}.policy`),
    ...checkUnknownFields(file, policy, "codex", providerRef, ["authentication", "installation", "products"], `${prefix}.policy`),
  ];
  if (typeof policy.installation === "string" && !includesString(CHATGPT_MARKETPLACE_POLICY.installation, policy.installation)) {
    issues.push(issue(file, "codex", providerRef, "invalid-shape", `${prefix}.policy.installation has an unsupported value`));
  }
  if (typeof policy.authentication === "string" && !includesString(CHATGPT_MARKETPLACE_POLICY.authentication, policy.authentication)) {
    issues.push(issue(file, "codex", providerRef, "invalid-shape", `${prefix}.policy.authentication has an unsupported value`));
  }
  if (Array.isArray(policy.products) && policy.products.some((product) => !includesString(CHATGPT_MARKETPLACE_POLICY.products, String(product)))) {
    issues.push(issue(file, "codex", providerRef, "invalid-shape", `${prefix}.policy.products contains an unsupported product`));
  }
  return issues;
}

function checkChatGptMarketplaceInterface(
  file: ProviderFormatConformanceFile,
  value: JsonRecord,
  prefix: string
): readonly ProviderFormatConformanceIssue[] {
  const providerRef = "openai-agent-plugin-extension-overlay" as const;
  return [
    ...checkFieldTypes(file, value, "codex", providerRef, CHATGPT_INTERFACE_FIELD_TYPES, `${prefix}.interface`),
    ...checkUnknownFields(file, value, "codex", providerRef, CHATGPT_INTERFACE_FIELDS, `${prefix}.interface`),
  ];
}

function checkClaudePluginManifest(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const parsed = parseJsonRecord(file, "claude", "claude-plugin-manifest-schema");
  if (!parsed.ok) return parsed.issues;

  const issues: ProviderFormatConformanceIssue[] = [];
  const schema = jsonSchemaSummary("claude-plugin-manifest-schema");
  const format = pluginManifestFormat("claude-plugin");
  const allowedFields = new Set([
    ...(schema.properties ?? []),
    ...format.requiredFields,
    ...format.optionalFields,
    "experimental",
    ...Object.keys(CLAUDE_COMPONENT_REFERENCE_POLICY),
  ]);
  issues.push(...checkRequiredFields(file, parsed.value, "claude", "claude-plugin", format.requiredFields));
  issues.push(...checkFieldTypes(file, parsed.value, "claude", "claude-plugin-manifest-schema", CLAUDE_PLUGIN_FIELD_TYPES));
  issues.push(
    ...checkUnknownFields(
      file,
      parsed.value,
      "claude",
      "claude-plugin-manifest-schema",
      [...allowedFields]
    )
  );
  if (isJsonRecord(parsed.value.author)) {
    issues.push(
      ...checkClaudeAuthorObject(
        file,
        parsed.value.author,
        "claude-plugin-manifest-schema",
        "author"
      )
    );
  }
  issues.push(...checkClaudeMisplacedHooks(file, parsed.value));
  issues.push(...checkClaudeHookReferences(file, parsed.value.hooks, "hooks", "claude-plugin-manifest-schema"));
  issues.push(...checkClaudeInlineHooks(file, parsed.value.hooks, "hooks", "claude-plugin-manifest-schema"));
  issues.push(...checkClaudeComponentReferences(file, parsed.value, "", "claude-plugin-manifest-schema"));
  if (isJsonRecord(parsed.value.commands)) {
    issues.push(...checkClaudeCommandMap(file, parsed.value.commands, "commands", "claude-plugin-manifest-schema"));
  }
  if (isJsonRecord(parsed.value.userConfig)) {
    issues.push(...checkClaudeUserConfig(file, parsed.value.userConfig, "userConfig", "claude-plugin-manifest-schema", "identifier"));
  }
  if (Array.isArray(parsed.value.channels)) {
    issues.push(...checkClaudeChannels(file, parsed.value.channels, "channels", "claude-plugin-manifest-schema"));
  }
  issues.push(...checkClaudeMonitors(file, parsed.value.monitors, "monitors", "claude-plugin-manifest-schema"));
  issues.push(...checkClaudeLspServers(file, parsed.value.lspServers, "lspServers", "claude-plugin-manifest-schema"));
  issues.push(...checkClaudeMcpServers(file, parsed.value.mcpServers, "mcpServers", "claude-plugin-manifest-schema"));
  if (Array.isArray(parsed.value.dependencies)) {
    issues.push(...checkClaudeDependencies(file, parsed.value.dependencies, "dependencies", "claude-plugin-manifest-schema"));
  }
  if (isJsonRecord(parsed.value.experimental)) {
    issues.push(...checkClaudeExperimental(file, parsed.value.experimental, "experimental", "claude-plugin-manifest-schema"));
  }
  return issues;
}

function checkCodexPluginManifest(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  // Runtime ingestion is intentionally broader than the plugin-creator handoff
  // preflight. Keep the generic destination contract sourced from the runtime
  // loader; the self-hosted artifact exercises the stricter preflight separately.
  const parsed = parseJsonRecord(file, "codex", "codex-plugin-manifest-overlay");
  if (!parsed.ok) return parsed.issues;

  const issues: ProviderFormatConformanceIssue[] = [];
  const format = pluginManifestFormat("codex-plugin");
  const allowedFields = new Set([...format.requiredFields, ...format.optionalFields]);
  issues.push(...checkRequiredFields(file, parsed.value, "codex", "codex-plugin-manifest-overlay", format.requiredFields));
  issues.push(...checkFieldTypes(file, parsed.value, "codex", "codex-plugin-manifest-overlay", {
    apps: "string",
    author: "object",
    description: "string",
    homepage: "string",
    hooks: "string",
    keywords: "string-array",
    license: "string",
    mcpServers: "string",
    name: "string",
    repository: "string",
    skills: "string",
    version: "string",
  }));
  issues.push(...checkUnknownFields(file, parsed.value, "codex", "codex-plugin-manifest-overlay", [...allowedFields]));
  if (isJsonRecord(parsed.value.author)) {
    issues.push(
      ...checkAuthorObject(file, parsed.value.author, "codex", "codex-plugin-manifest-overlay", "author", ["email", "name", "url"])
    );
  }
  issues.push(...checkCodexLegacyInterface(file, parsed.value.interface));
  return issues;
}

function checkChatGptPluginManifest(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const providerRef = "openai-agent-plugin-extension-overlay" as const;
  const parsed = parseJsonRecord(file, "codex", providerRef);
  if (!parsed.ok) return parsed.issues;
  const issues: ProviderFormatConformanceIssue[] = [];
  const agentPluginFields = agentPluginManifestFields();
  // ChatGPT bundles always carry the com.openai extension the portable schema leaves optional.
  issues.push(...checkRequiredFields(file, parsed.value, "codex", providerRef, [...agentPluginFields.required, "extensions"]));
  issues.push(...checkFieldTypes(file, parsed.value, "codex", providerRef, {
    $schema: "string",
    author: "object",
    description: "string",
    extensions: "object",
    homepage: "string",
    keywords: "string-array",
    license: "string",
    name: "string",
    repository: "string",
    version: "string",
  }));
  issues.push(...checkUnknownFields(file, parsed.value, "codex", providerRef, agentPluginFields.allowed));
  if (isJsonRecord(parsed.value.author)) {
    // The portable standard leaves every author member optional, including name.
    issues.push(...checkFieldTypes(file, parsed.value.author, "codex", providerRef,
      Object.fromEntries(agentPluginFields.authorFields.map((field) => [field, "string" as const])), "author"));
    issues.push(...checkUnknownFields(file, parsed.value.author, "codex", providerRef,
      agentPluginFields.authorFields, "author"));
  }
  if (
    typeof parsed.value.$schema === "string" &&
    parsed.value.$schema !== AGENT_PLUGIN_MANIFEST_SCHEMA
  ) {
    issues.push(
      issue(
        file,
        "codex",
        providerRef,
        "invalid-shape",
        `destination field $schema must equal ${AGENT_PLUGIN_MANIFEST_SCHEMA}`
      )
    );
  }
  if (isJsonRecord(parsed.value.extensions)) {
    issues.push(...checkRequiredFields(file, parsed.value.extensions, "codex", providerRef, ["com.openai"], "extensions"));
    issues.push(...checkUnknownFields(file, parsed.value.extensions, "codex", providerRef, ["com.openai"], "extensions"));
    const openAi = parsed.value.extensions["com.openai"];
    if (!isJsonRecord(openAi)) {
      issues.push(
        issue(file, "codex", providerRef, "invalid-field-type", "destination field extensions.com.openai must be an object")
      );
    } else {
      issues.push(...checkRequiredFields(file, openAi, "codex", providerRef, ["interface"], "extensions.com.openai"));
      issues.push(...checkUnknownFields(
        file,
        openAi,
        "codex",
        providerRef,
        ["interface", "apps", "hooks"],
        "extensions.com.openai"
      ));
      issues.push(...checkFieldTypes(file, openAi, "codex", providerRef, {
        apps: "string",
        hooks: "string",
        interface: "object",
      }, "extensions.com.openai"));
      const appsPath = pluginComponentPath("codex", "apps");
      const hooksPath = pluginComponentPath("codex", "hooks");
      if (openAi.apps !== undefined && openAi.apps !== appsPath) {
        issues.push(issue(file, "codex", providerRef, "invalid-shape", `destination field extensions.com.openai.apps must use ${appsPath}`));
      }
      if (openAi.hooks !== undefined && openAi.hooks !== hooksPath) {
        issues.push(issue(file, "codex", providerRef, "invalid-shape", `destination field extensions.com.openai.hooks must use ${hooksPath}`));
      }
      if (isJsonRecord(openAi.interface)) {
        issues.push(...checkUnknownFields(
          file,
          openAi.interface,
          "codex",
          providerRef,
          CHATGPT_INTERFACE_FIELDS,
          "extensions.com.openai.interface"
        ));
        issues.push(...checkFieldTypes(file, openAi.interface, "codex", providerRef, CHATGPT_INTERFACE_FIELD_TYPES, "extensions.com.openai.interface"));
        for (const [key, value] of Object.entries(openAi.interface)) {
          if (typeof value === "string" && value.trim() === "") {
            issues.push(issue(file, "codex", providerRef, "invalid-shape", `destination field extensions.com.openai.interface.${key} must be non-empty`));
          }
          if (
            (key === "capabilities" || key === "defaultPrompt" || key === "screenshots") &&
            Array.isArray(value) &&
            (value.length === 0 || value.some((item) => typeof item !== "string" || item.trim() === ""))
          ) {
            issues.push(issue(file, "codex", providerRef, "invalid-shape", `destination field extensions.com.openai.interface.${key} must be a non-empty string array`));
          }
        }
        const prompts = openAi.interface.defaultPrompt;
        if (
          Array.isArray(prompts) &&
          (prompts.length > 3 || prompts.some((prompt) => typeof prompt === "string" && prompt.length > 128))
        ) {
          issues.push(issue(file, "codex", providerRef, "invalid-shape", "destination field extensions.com.openai.interface.defaultPrompt permits at most three 128-character prompts"));
        }
      }
    }
  }
  return issues;
}

function checkCursorPluginManifest(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const parsed = parseJsonRecord(file, "cursor", "cursor-plugin");
  if (!parsed.ok) return parsed.issues;

  const issues: ProviderFormatConformanceIssue[] = [];
  const format = pluginManifestFormat("cursor-plugin");
  const allowedFields = new Set([...format.requiredFields, ...format.optionalFields]);
  issues.push(...checkRequiredFields(file, parsed.value, "cursor", "cursor-plugin", format.requiredFields));
  issues.push(...checkFieldTypes(file, parsed.value, "cursor", "cursor-plugin", {
    agents: "string",
    author: "object",
    category: "string",
    commands: "string",
    description: "string",
    displayName: "string",
    hooks: "string",
    homepage: "string",
    keywords: "string-array",
    license: "string",
    logo: "string",
    mcpServers: "string",
    name: "string",
    publisher: "string",
    repository: "string",
    rules: "string",
    skills: "string",
    tags: "string-array",
    version: "string",
  }));
  issues.push(
    ...checkCursorMinClientVersions(file, parsed.value.minClientVersions, "cursor-plugin", "minClientVersions")
  );
  issues.push(...checkCursorVariables(file, parsed.value.variables, "cursor-plugin", "variables"));
  issues.push(...checkUnknownFields(file, parsed.value, "cursor", "cursor-plugin", [...allowedFields]));
  if (isJsonRecord(parsed.value.author)) {
    issues.push(
      ...checkAuthorObject(file, parsed.value.author, "cursor", "cursor-plugin", "author", ["email", "name"])
    );
  }
  return issues;
}

/**
 * The pinned Cursor plugin and marketplace schemas type `minClientVersions` as
 * an object with `minProperties: 1` whose every member is a `semver` string.
 * Checking objectness alone would report conformance for an artifact Cursor
 * rejects, so validate the members against the pinned contract.
 */
function checkCursorMinClientVersions(
  file: ProviderFormatConformanceFile,
  value: JsonValue | undefined,
  providerRef: NonNullable<ProviderFormatConformanceIssue["providerRef"]>,
  prefix: string
): readonly ProviderFormatConformanceIssue[] {
  if (value === undefined) return [];
  if (!isJsonRecord(value)) {
    return [issue(file, "cursor", providerRef, "invalid-field-type", `destination field ${prefix} must be an object`)];
  }
  const clients = Object.keys(value).sort(compareStrings);
  if (clients.length === 0) {
    return [issue(file, "cursor", providerRef, "invalid-shape", `destination field ${prefix} must declare at least one client version`)];
  }
  return clients
    .filter((client) => !isCursorSemver(value[client]))
    .map((client) =>
      issue(
        file,
        "cursor",
        providerRef,
        "invalid-field-type",
        `destination field ${prefix}.${client} must be a semantic version string such as "3.13.0"`
      )
    );
}

/**
 * The pinned Cursor plugin schema types `variables` as a nested JSON Schema:
 * `type` is required and pinned to the `object` const, `properties` is an
 * object, and `required` is a unique string array. Checking objectness alone
 * would report conformance for an artifact Cursor rejects, so validate the
 * declared members against the pinned contract. Additional keys stay allowed
 * because the pinned definition does not close them.
 */
function checkCursorVariables(
  file: ProviderFormatConformanceFile,
  value: JsonValue | undefined,
  providerRef: NonNullable<ProviderFormatConformanceIssue["providerRef"]>,
  prefix: string
): readonly ProviderFormatConformanceIssue[] {
  if (value === undefined) return [];
  if (!isJsonRecord(value)) {
    return [issue(file, "cursor", providerRef, "invalid-field-type", `destination field ${prefix} must be an object`)];
  }
  const issues: ProviderFormatConformanceIssue[] = [
    ...checkRequiredFields(file, value, "cursor", providerRef, CURSOR_VARIABLES_REQUIRED_FIELDS, prefix),
  ];
  if (value.type !== undefined && value.type !== CURSOR_VARIABLES_TYPE) {
    issues.push(
      issue(
        file,
        "cursor",
        providerRef,
        "invalid-field-type",
        `destination field ${prefix}.type must be the string "${CURSOR_VARIABLES_TYPE}"`
      )
    );
  }
  issues.push(
    ...checkFieldTypes(file, value, "cursor", providerRef, { properties: "object", required: "string-array" }, prefix)
  );
  const required = value.required;
  if (
    Array.isArray(required) &&
    required.every((entry) => typeof entry === "string") &&
    new Set(required).size !== required.length
  ) {
    issues.push(
      issue(file, "cursor", providerRef, "invalid-shape", `destination field ${prefix}.required must not repeat a variable name`)
    );
  }
  return issues;
}

function checkCursorMarketplace(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const parsed = parseJsonRecord(file, "cursor", "cursor-marketplace-schema");
  if (!parsed.ok) return parsed.issues;
  const issues: ProviderFormatConformanceIssue[] = [
    ...checkRequiredFields(file, parsed.value, "cursor", "cursor-marketplace-schema", ["name", "plugins"]),
    ...checkFieldTypes(file, parsed.value, "cursor", "cursor-marketplace-schema", {
      name: "string",
      metadata: "object",
      owner: "object",
      plugins: "array",
    }),
    ...checkUnknownFields(file, parsed.value, "cursor", "cursor-marketplace-schema", ["metadata", "name", "owner", "plugins"]),
  ];
  if (isJsonRecord(parsed.value.metadata)) {
    issues.push(...checkFieldTypes(file, parsed.value.metadata, "cursor", "cursor-marketplace-schema",
      CURSOR_MARKETPLACE_METADATA_FIELD_TYPES, "metadata"));
  }
  if (isJsonRecord(parsed.value.owner)) {
    issues.push(
      ...checkAuthorObject(file, parsed.value.owner, "cursor", "cursor-marketplace-schema", "owner", ["email", "name"])
    );
  }
  if (Array.isArray(parsed.value.plugins)) {
    for (const [index, plugin] of parsed.value.plugins.entries()) {
      const prefix = `plugins[${index}]`;
      if (!isJsonRecord(plugin)) {
        issues.push(issue(file, "cursor", "cursor-marketplace-schema", "invalid-shape", `destination field ${prefix} must be an object`));
        continue;
      }
      for (const field of ["name", "source"] as const) {
        if (plugin[field] === undefined) {
          issues.push(issue(file, "cursor", "cursor-marketplace-schema", "missing-required-field", `missing required destination field ${prefix}.${field}`));
        }
      }
      for (const field of ["description", "name", "source"] as const) {
        if (plugin[field] !== undefined && typeof plugin[field] !== "string") {
          issues.push(issue(file, "cursor", "cursor-marketplace-schema", "invalid-field-type", `destination field ${prefix}.${field} must be a string`));
        }
      }
      issues.push(
        ...checkCursorMinClientVersions(
          file,
          plugin.minClientVersions,
          "cursor-marketplace-schema",
          `${prefix}.minClientVersions`
        )
      );
      issues.push(
        ...checkUnknownFields(file, plugin, "cursor", "cursor-marketplace-schema", ["description", "minClientVersions", "name", "source"], prefix)
      );
    }
  }
  return issues;
}

function checkClaudeHooks(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const parsed = parseJsonRecord(file, "claude", "claude-hooks");
  if (!parsed.ok) return parsed.issues;

  const format = claudeHooksFormat();
  const allowedRootFields = [
    ...format.rootFields,
    ...CLAUDE_HOOK_EVENTS,
  ];
  const issues: ProviderFormatConformanceIssue[] = [
    ...checkFieldTypes(file, parsed.value, "claude", "claude-hooks", {
      description: "string",
      hooks: "object",
    }),
    ...checkUnknownFields(file, parsed.value, "claude", "claude-hooks", allowedRootFields),
  ];
  if (parsed.value.hooks !== undefined && !isJsonRecord(parsed.value.hooks)) {
    issues.push(issue(file, "claude", "claude-hooks", "invalid-shape", "hooks must be an object when present"));
  }
  try {
    validateHookDefinition(parsed.value, { sourcePath: file.path, target: "claude" });
  } catch (error) {
    issues.push(issue(file, "claude", "claude-hooks", "invalid-shape", errorMessage(error)));
  }
  return issues;
}

function checkCodexHooks(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const parsed = parseJsonRecord(file, "codex", "codex-hooks-schema");
  if (!parsed.ok) return parsed.issues;

  const issues: ProviderFormatConformanceIssue[] = [];
  const schema = jsonSchemaSummary("codex-hooks-schema");
  issues.push(...checkRequiredFields(file, parsed.value, "codex", "codex-hooks-schema", schema.required ?? []));
  issues.push(...checkFieldTypes(file, parsed.value, "codex", "codex-hooks-schema", { hooks: "object" }));
  issues.push(...checkUnknownFields(file, parsed.value, "codex", "codex-hooks-schema", schema.properties ?? []));
  try {
    validateHookDefinition(parsed.value, { sourcePath: file.path, target: "codex" });
  } catch (error) {
    issues.push(issue(file, "codex", "codex-hooks-schema", "invalid-shape", errorMessage(error)));
  }
  return issues;
}

function checkCursorHooks(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const parsed = parseJsonRecord(file, "cursor", "cursor-hooks");
  if (!parsed.ok) return parsed.issues;

  const format = cursorHooksFormat();
  const issues: ProviderFormatConformanceIssue[] = [
    ...checkFieldTypes(file, parsed.value, "cursor", "cursor-hooks", { hooks: "object" }),
    ...checkUnknownFields(file, parsed.value, "cursor", "cursor-hooks", format.rootFields),
  ];
  try {
    validateHookDefinition(parsed.value, { sourcePath: file.path, target: "cursor" });
  } catch (error) {
    issues.push(issue(file, "cursor", "cursor-hooks", "invalid-shape", errorMessage(error)));
  }
  return issues;
}

function checkAgentsMarkdown(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const text = textDecoder.decode(file.content);
  if (!text.includes("Generated by")) {
    return [
      issue(
        file,
        "codex",
        "codex-agents-md-overlay",
        "invalid-shape",
        "generated AGENTS.md must include the generated-by header required by the Codex AGENTS.md overlay check"
      ),
    ];
  }
  return [];
}

function checkClaudeSubagent(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const text = textDecoder.decode(file.content);
  let frontmatter: JsonRecord;
  try {
    frontmatter = parseMarkdown(text, file.path).frontmatter;
  } catch (error) {
    return [issue(file, "claude", "claude-subagent-frontmatter-overlay", "invalid-markdown", errorMessage(error))];
  }

  const format = claudeSubagentFormat();
  return [
    ...checkRequiredFields(file, frontmatter, "claude", "claude-subagent-frontmatter-overlay", format.requiredFields),
    ...checkUnknownFields(file, frontmatter, "claude", "claude-subagent-frontmatter-overlay", [
      ...format.requiredFields,
      ...format.optionalFields,
      "metadata",
      "skills",
    ]),
  ];
}

function checkCodexSubagent(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const parsed = parseTomlRecord(file, "codex", "codex-subagent-toml-overlay");
  if (!parsed.ok) return parsed.issues;

  const format = codexSubagentFormat();
  const allowedFields = [...format.requiredFields, ...format.optionalFields, "metadata"];
  return [
    ...checkRequiredFields(file, parsed.value, "codex", "codex-subagent-toml-overlay", format.requiredFields),
    ...checkUnknownFields(file, parsed.value, "codex", "codex-subagent-toml-overlay", allowedFields),
  ];
}

function checkCursorAgent(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const text = textDecoder.decode(file.content);
  let frontmatter: JsonRecord;
  try {
    frontmatter = parseMarkdown(text, file.path).frontmatter;
  } catch (error) {
    return [issue(file, "cursor", "cursor-agent", "invalid-markdown", errorMessage(error))];
  }

  const format = cursorAgentFormat();
  return [
    ...checkRequiredFields(file, frontmatter, "cursor", "cursor-agent", format.requiredFields),
    ...checkUnknownFields(file, frontmatter, "cursor", "cursor-agent", [
      ...format.requiredFields,
      ...format.optionalFields,
      "metadata",
    ]),
  ];
}

function checkCursorRule(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const text = textDecoder.decode(file.content);
  let frontmatter: JsonRecord;
  try {
    frontmatter = parseMarkdown(text, file.path).frontmatter;
  } catch (error) {
    return [issue(file, "cursor", "cursor-rules", "invalid-markdown", errorMessage(error))];
  }

  const format = cursorRuleFormat();
  return [
    ...checkRequiredFields(file, frontmatter, "cursor", "cursor-rules", format.requiredFields),
    ...checkUnknownFields(file, frontmatter, "cursor", "cursor-rules", [
      ...format.requiredFields,
      ...format.optionalFields,
      "metadata",
    ]),
  ];
}

function checkSkillMarkdown(
  file: ProviderFormatConformanceFile
): readonly ProviderFormatConformanceIssue[] {
  const inferredTarget = file.target ?? skillTarget(file.path);
  if (inferredTarget === undefined && file.standardProfile === undefined) {
    return [{
      code: "unclassified-skill",
      message: "cannot classify skill output; supply the skill's resolved provider or standard role",
      outputPath: file.path,
      ...(file.sourcePath === undefined ? {} : { sourcePath: file.sourcePath }),
    }];
  }
  // Standard-only findings are attributed to the standard by issue(), never to this fallback.
  const target = inferredTarget ?? "claude";
  const providerRef =
    target === "codex" ? "codex-skill" : target === "cursor" ? "cursor-skill" : "claude-skill-frontmatter-overlay";
  const issueRef =
    file.standardProfile === "agent-skills" || file.featureId === "plugin-skills"
      ? "agent-skills-reference"
      : providerRef;
  const text = textDecoder.decode(file.content);
  let frontmatter: JsonRecord;
  try {
    frontmatter = parseMarkdown(text, file.path).frontmatter;
  } catch (error) {
    return [issue(file, target, issueRef, "invalid-markdown", errorMessage(error))];
  }

  if (
    file.standardProfile === "agent-skills" ||
    file.featureId === "plugin-skills"
  ) {
    // Shared plugin skills deliberately preserve compatible provider-only keys.
    // Their recognition is unverified; a closed key list here would contradict
    // the compiler's supported package projection. Standalone skills remain strict.
    return [
      ...checkRequiredFields(file, frontmatter, target, issueRef, [
        "name",
        "description",
      ]),
      ...(file.featureId === "plugin-skills" ? [] : checkUnknownFields(
        file, frontmatter, target, issueRef, AGENT_SKILLS_FRONTMATTER_KEYS
      )),
    ];
  }

  const sharedStandardKeys = coalescedAgentSkillsKeys(file);
  if (target === "claude") {
    const format = skillFrontmatterFormat("claude-skill");
    return checkUnknownFields(file, frontmatter, "claude", providerRef, [
      ...(format.optionalFields ?? []),
      ...(format.recommendedFields ?? []),
      "metadata",
      "references",
      ...sharedStandardKeys,
    ]);
  }

  const format = skillFrontmatterFormat(target === "cursor" ? "cursor-skill" : "codex-skill");
  return [
    ...checkRequiredFields(file, frontmatter, target, providerRef, format.requiredFields ?? []),
    ...checkUnknownFields(file, frontmatter, target, providerRef, [
      ...(format.requiredFields ?? []),
      ...(format.optionalFields ?? []),
      "metadata",
      "references",
      ...sharedStandardKeys,
    ]),
  ];
}

/**
 * A provider role on bytes that are also the Agent Skills baseline must accept
 * the baseline's supported fields: the provider renderer keeps them verbatim.
 * The standard role still validates those same bytes strictly on its own.
 */
function coalescedAgentSkillsKeys(file: ProviderFormatConformanceFile): readonly string[] {
  return file.standardProfile === undefined &&
    file.roles?.some((role) => role.standardProfile === "agent-skills") === true
    ? AGENT_SKILLS_FRONTMATTER_KEYS
    : [];
}

function checkAuthorObject(
  file: ProviderFormatConformanceFile,
  author: JsonRecord,
  target: TargetName,
  providerRef: NonNullable<ProviderFormatConformanceIssue["providerRef"]>,
  prefix: string,
  allowedFields: readonly string[]
): readonly ProviderFormatConformanceIssue[] {
  const issues: ProviderFormatConformanceIssue[] = [];
  if (author.name === undefined) {
    issues.push(
      issue(
        file,
        target,
        providerRef,
        "missing-required-field",
        `missing required destination field ${prefix}.name`
      )
    );
  }
  for (const key of allowedFields) {
    const value = author[key];
    if (value === undefined || typeof value === "string") continue;
    issues.push(
      issue(
        file,
        target,
        providerRef,
        "invalid-field-type",
        `destination field ${prefix}.${key} must be a string`
      )
    );
  }
  issues.push(
    ...checkUnknownFields(
      file,
      author,
      target,
      providerRef,
      allowedFields,
      prefix
    )
  );
  return issues;
}

function isCursorMarketplacePath(path: string): boolean {
  return isTargetMarketplacePath(path, "cursor");
}

function isChatGptMarketplacePath(path: string): boolean {
  return isTargetMarketplacePath(path, "codex");
}

function pluginManifestFormat(id: "claude-plugin" | "codex-plugin" | "cursor-plugin"): {
  readonly interfaceFields: readonly string[];
  readonly optionalFields: readonly string[];
  readonly requiredFields: readonly string[];
} {
  const snapshot = getProviderDestinationFormatSnapshot(id);
  const manifest = isJsonRecord(snapshot?.format) && isJsonRecord(snapshot.format.manifest)
    ? snapshot.format.manifest
    : {};
  return {
    interfaceFields: readStringArray(manifest, "interfaceFields"),
    optionalFields: readStringArray(manifest, "optionalFields"),
    requiredFields: readStringArray(manifest, "requiredFields"),
  };
}

function claudeHooksFormat(): {
  readonly rootFields: readonly string[];
} {
  const snapshot = getProviderDestinationFormatSnapshot("claude-hooks");
  const format = isJsonRecord(snapshot?.format) ? snapshot.format : {};
  return {
    rootFields: readStringArray(format, "rootFields"),
  };
}

function cursorHooksFormat(): {
  readonly rootFields: readonly string[];
} {
  const snapshot = getProviderDestinationFormatSnapshot("cursor-hooks");
  const format = isJsonRecord(snapshot?.format) ? snapshot.format : {};
  return {
    rootFields: readStringArray(format, "rootFields"),
  };
}

function claudeSubagentFormat(): {
  readonly optionalFields: readonly string[];
  readonly requiredFields: readonly string[];
} {
  const snapshot = getProviderDestinationFormatSnapshot("claude-subagent");
  const frontmatter = isJsonRecord(snapshot?.format) && isJsonRecord(snapshot.format.frontmatter)
    ? snapshot.format.frontmatter
    : {};
  return {
    optionalFields: readStringArray(frontmatter, "optionalFields"),
    requiredFields: readStringArray(frontmatter, "requiredFields"),
  };
}

function skillFrontmatterFormat(id: "claude-skill" | "codex-skill" | "cursor-skill"): {
  readonly optionalFields?: readonly string[];
  readonly recommendedFields?: readonly string[];
  readonly requiredFields?: readonly string[];
} {
  const snapshot = getProviderDestinationFormatSnapshot(id);
  const frontmatter = isJsonRecord(snapshot?.format) && isJsonRecord(snapshot.format.frontmatter)
    ? snapshot.format.frontmatter
    : {};
  return {
    optionalFields: readStringArray(frontmatter, "optionalFields"),
    recommendedFields: readStringArray(frontmatter, "recommendedFields"),
    requiredFields: readStringArray(frontmatter, "requiredFields"),
  };
}

function codexSubagentFormat(): {
  readonly optionalFields: readonly string[];
  readonly requiredFields: readonly string[];
} {
  const snapshot = getProviderDestinationFormatSnapshot("codex-subagent");
  const format = isJsonRecord(snapshot?.format) ? snapshot.format : {};
  return {
    optionalFields: readStringArray(format, "optionalFields"),
    requiredFields: readStringArray(format, "requiredFields"),
  };
}

function cursorAgentFormat(): {
  readonly optionalFields: readonly string[];
  readonly requiredFields: readonly string[];
} {
  const snapshot = getProviderDestinationFormatSnapshot("cursor-agent");
  const frontmatter = isJsonRecord(snapshot?.format) && isJsonRecord(snapshot.format.frontmatter)
    ? snapshot.format.frontmatter
    : {};
  return {
    optionalFields: readStringArray(frontmatter, "optionalFields"),
    requiredFields: readStringArray(frontmatter, "requiredFields"),
  };
}

function cursorRuleFormat(): {
  readonly optionalFields: readonly string[];
  readonly requiredFields: readonly string[];
} {
  const snapshot = getProviderDestinationFormatSnapshot("cursor-rules");
  const frontmatter = isJsonRecord(snapshot?.format) && isJsonRecord(snapshot.format.frontmatter)
    ? snapshot.format.frontmatter
    : {};
  return {
    optionalFields: readStringArray(frontmatter, "optionalFields"),
    requiredFields: readStringArray(frontmatter, "requiredFields"),
  };
}

function readStringArray(record: JsonRecord, key: string): readonly string[] {
  const value = record[key];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function isClaudeHookPath(path: string): boolean {
  return hasPluginTargetSegment(path, "claude") && path.endsWith("/hooks/hooks.json");
}

function isClaudeHookFile(file: ProviderFormatConformanceFile): boolean {
  return file.destination === "hooks" && file.target !== undefined
    ? file.target === "claude"
    : isClaudeHookPath(file.path);
}

function isCodexHookPath(path: string): boolean {
  return hasPluginTargetSegment(path, "codex") && path.endsWith("/hooks/hooks.json");
}

function isChatGptFixedComponent(path: string): boolean {
  return hasChatGptPluginSegment(path) && (
    path.endsWith("/mcp.json") ||
    path.endsWith("/hooks/hooks.json") ||
    path.endsWith("/SKILL.md")
  );
}

function hasChatGptPluginSegment(path: string): boolean {
  const parts = path.split("/");
  return parts.some(
    (segment, index) =>
      segment === DEFAULT_PLUGIN_OUTPUT_ROOT && parts[index + 2] === LEGACY_CHATGPT_BUNDLE_SEGMENT
  );
}

function isCodexHookFile(file: ProviderFormatConformanceFile): boolean {
  return file.destination === "hooks" && file.target !== undefined
    ? file.target === "codex"
    : isCodexHookPath(file.path);
}

function isCursorHookPath(path: string): boolean {
  return hasPluginTargetSegment(path, "cursor") && path.endsWith("/hooks/hooks.json");
}

function isCursorHookFile(file: ProviderFormatConformanceFile): boolean {
  return file.destination === "hooks" && file.target !== undefined
    ? file.target === "cursor"
    : isCursorHookPath(file.path);
}

function isClaudeSubagentPath(path: string): boolean {
  return path.endsWith(".md") && (
    hasSegmentSequence(path, ".claude", "agents") ||
    (hasPluginTargetSegment(path, "claude") && hasSegment(path, "agents"))
  );
}

function isClaudeSubagentFile(file: ProviderFormatConformanceFile): boolean {
  return (
    file.target === "claude" &&
    (file.destination === "agent" || file.destination === "agents")
  ) || isClaudeSubagentPath(file.path);
}

function isCodexSubagentPath(path: string): boolean {
  return path.endsWith(".toml") && hasSegmentSequence(path, ".codex", "agents");
}

function isCodexSubagentFile(file: ProviderFormatConformanceFile): boolean {
  return (file.target === "codex" && file.destination === "agent") || isCodexSubagentPath(file.path);
}

function isCursorAgentPath(path: string): boolean {
  return path.endsWith(".md") && (
    hasSegmentSequence(path, ".cursor", "agents") ||
    (hasPluginTargetSegment(path, "cursor") && hasSegment(path, "agents"))
  );
}

function isCursorAgentFile(file: ProviderFormatConformanceFile): boolean {
  return (
    file.target === "cursor" &&
    (file.destination === "agent" || file.destination === "agents")
  ) || isCursorAgentPath(file.path);
}

function isCursorRulePath(path: string): boolean {
  return path.endsWith(".mdc") && (
    hasSegmentSequence(path, ".cursor", "rules") ||
    (hasPluginTargetSegment(path, "cursor") && hasSegment(path, "rules"))
  );
}

function isCursorRuleFile(file: ProviderFormatConformanceFile): boolean {
  return (file.target === "cursor" && file.destination === "rule") || isCursorRulePath(file.path);
}

function isSkillMarkdownPath(path: string): boolean {
  return path === "SKILL.md" || path.endsWith("/SKILL.md");
}

function skillTarget(path: string): TargetName | undefined {
  if (!path.endsWith("/SKILL.md")) return undefined;
  if (hasSegmentSequence(path, ".agents", "skills") || hasPluginTargetSegment(path, "codex")) return "codex";
  if (hasSegmentSequence(path, ".claude", "skills") || hasPluginTargetSegment(path, "claude")) return "claude";
  if (hasSegmentSequence(path, ".cursor", "skills") || hasPluginTargetSegment(path, "cursor")) return "cursor";
  return undefined;
}

function hasPluginTargetSegment(path: string, target: TargetName): boolean {
  const parts = path.split("/");
  for (let index = 0; index < parts.length - 2; index += 1) {
    if (parts[index] === DEFAULT_PLUGIN_OUTPUT_ROOT && parts[index + 2] === target) return true;
  }
  return false;
}

function hasSegment(path: string, segment: string): boolean {
  return path.split("/").includes(segment);
}

function hasSegmentSequence(path: string, ...sequence: readonly string[]): boolean {
  const segments = path.split("/");
  return segments.some((segment, index) =>
    segment === sequence[0] &&
    sequence.every((candidate, offset) => segments[index + offset] === candidate)
  );
}

function issueIdentity(finding: ProviderFormatConformanceIssue): string {
  return JSON.stringify([
    finding.outputPath, finding.providerRef, finding.code, finding.message,
    finding.standardProfile, finding.target, finding.sourcePath,
  ]);
}

function compareIssues(
  left: ProviderFormatConformanceIssue,
  right: ProviderFormatConformanceIssue
): number {
  return compareStrings(issueIdentity(left), issueIdentity(right));
}

function includesString(values: readonly string[], value: string): boolean {
  return values.includes(value);
}
