import { type AuthoredMarkdownSources, planSkillContent } from "./skill-content-plan";
import path from "node:path";
import { incompatibleAgentSkillsMetadataKeys } from "./agent-skills-metadata";

import type { StandardProfileId } from "@skillset/provider-evidence";
import {
  RENDERED_METADATA_SCHEMA_KEY,
  RENDERED_METADATA_SCHEMA_VERSION,
} from "@skillset/schema";

import { classifyIndividualAgentSkillPublication } from "./agent-skill-publication";
import { readRecord, readString } from "./config";
import type { LogicalRenderedFile } from "./output-plan";
import {
  formatPreprocessDependency,
  renderPromptArgumentsNotice,
} from "./preprocess";
import { textFile } from "./render-support";
import {
  rewriteResourceLinks,
} from "./resources";
import { readAllowedTools } from "./skill-policy";
import { renderValidatedMarkdown } from "./structured-output";
import type {
  BuildGraph,
  BuildScope,
  JsonRecord,
  JsonValue,
  SourcePlugin,
  SourceResource,
  SourceSkill,
  TargetName,
} from "./types";
import { skillVersion } from "./versioning";
import { SKILL_FILE } from "@skillset/provider-evidence";

export const AGENT_SKILLS_FRONTMATTER_KEYS = [
  "allowed-tools",
  "compatibility",
  "description",
  "license",
  "metadata",
  "name",
] as const;

const STANDARD_FRONTMATTER_KEYS = new Set<string>(
  AGENT_SKILLS_FRONTMATTER_KEYS
);

type SkillStandardProfile = Extract<
  StandardProfileId,
  "agent-plugins-1.0" | "agent-skills"
>;

export interface AgentSkillStandardIssue {
  readonly code: string;
  readonly message: string;
  readonly path: string;
}

export interface AgentSkillStandardProjectionIssue {
  readonly issues: readonly AgentSkillStandardIssue[];
  readonly plugin?: SourcePlugin;
  readonly skill: SourceSkill;
  readonly standardProfile: SkillStandardProfile;
}

export type AgentSkillStandardClassification =
  | { readonly frontmatter: JsonRecord; readonly status: "supported" }
  | { readonly issue: AgentSkillStandardIssue; readonly status: "unsupported" };

export interface RenderedAgentSkillStandardMarkdown {
  readonly authoredMarkdownSources: AuthoredMarkdownSources;
  readonly nestedFiles: ReadonlyMap<string, Uint8Array>;
  readonly content: string;
  readonly file: LogicalRenderedFile;
  readonly preprocessDependencies: readonly string[];
  readonly resources: readonly SourceResource[];
}

export interface AgentSkillStandardRenderOptions {
  /** Internal project-copy support fact, before resolved license enrichment. */
  readonly classification?: AgentSkillStandardClassification;
  readonly sourceFiles?: readonly string[];
  readonly draft?: boolean;
  readonly effectiveName?: string;
  readonly internal?: boolean;
}

export const DRAFT_DESCRIPTION_PREFIX = "[SKILLSET DRAFT] ";
const AGENT_SKILLS_DESCRIPTION_LIMIT = 1024;

export function draftSkillDescription(description: string): string {
  const prefixed = `${DRAFT_DESCRIPTION_PREFIX}${description}`;
  if (characterLength(prefixed) <= AGENT_SKILLS_DESCRIPTION_LIMIT) {
    return prefixed;
  }
  const available =
    AGENT_SKILLS_DESCRIPTION_LIMIT -
    characterLength(DRAFT_DESCRIPTION_PREFIX) -
    1;
  return `${DRAFT_DESCRIPTION_PREFIX}${[...description].slice(0, available).join("")}…`;
}

export function draftSkillDescriptionWasTruncated(skill: SourceSkill, target?: TargetName): boolean {
  const override = target === undefined
    ? undefined
    : readString(readRecord(skill.targets[target].options, "frontmatter") ?? {}, "description");
  return characterLength(
    `${DRAFT_DESCRIPTION_PREFIX}${override ?? resolvedSkillDescription(skill)}`
  ) > AGENT_SKILLS_DESCRIPTION_LIMIT;
}

export function agentSkillSourceUnit(
  plugin: SourcePlugin | undefined,
  skill: SourceSkill
): string {
  return plugin === undefined
    ? `skill:${skill.id}`
    : `plugin.${plugin.id}.skill:${skill.id}`;
}

export function classifyAgentSkillStandard(
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill,
  directoryName = skill.id,
  resolvedLicense?: string,
  options: AgentSkillStandardRenderOptions = {}
): AgentSkillStandardClassification {
  const name = options.effectiveName ?? resolvedSkillName(skill);
  const sourceDescription = resolvedSkillDescription(skill);
  const description = options.draft === true
    ? draftSkillDescription(sourceDescription)
    : sourceDescription;
  const label = path.relative(graph.rootPath, skill.sourcePath);
  const nameIssue = validateName(name, directoryName, label);
  if (nameIssue !== undefined) {
    return { issue: nameIssue, status: "unsupported" };
  }
  if (characterLength(description) > 1024) {
    return unsupported(
      "agent-skills-description-limit",
      `${label}.description`,
      "Agent Skills description must contain at most 1024 characters"
    );
  }

  const frontmatter: Record<string, JsonValue> = { name, description };
  if (resolvedLicense !== undefined) {
    frontmatter.license = resolvedLicense;
  }
  const compatibilityIssue = addCompatibility(frontmatter, skill, label);
  if (compatibilityIssue !== undefined) {
    return { issue: compatibilityIssue, status: "unsupported" };
  }
  const metadataIssue = addMetadata(frontmatter, graph, plugin, skill, label);
  if (metadataIssue !== undefined) {
    return { issue: metadataIssue, status: "unsupported" };
  }
  if (options.internal === true) {
    frontmatter.metadata = {
      ...(readRecord(frontmatter, "metadata") ?? {}),
      internal: true,
    };
  }

  const allowedTools = readAllowedTools(skill.frontmatter, "agents", label);
  if (allowedTools !== undefined && allowedTools !== false) {
    frontmatter["allowed-tools"] = allowedTools.join(" ");
  }
  if (
    Object.keys(frontmatter).some((key) => !STANDARD_FRONTMATTER_KEYS.has(key))
  ) {
    throw new Error(
      "skillset: internal Agent Skills frontmatter whitelist drift"
    );
  }
  return { frontmatter, status: "supported" };
}

export async function renderAgentSkillStandardMarkdown(
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill,
  targetSkillDir: string,
  resolvedLicense: string | undefined,
  standardProfile: SkillStandardProfile,
  options: AgentSkillStandardRenderOptions = {}
): Promise<RenderedAgentSkillStandardMarkdown | AgentSkillStandardIssue> {
  const classification = options.classification ?? classifyAgentSkillStandard(
    graph,
    plugin,
    skill,
    options.effectiveName ?? skill.id,
    resolvedLicense,
    options
  );
  if (classification.status === "unsupported") {
    return classification.issue;
  }

  const { authoredMarkdownSources, body: body, nestedFiles, preprocessDependencies, resources } = await planSkillContent(
    graph, plugin, skill, options.sourceFiles
  );
  // Only the Agent Skills baseline carries the replacement notice. Plugin
  // packages share one SKILL.md, and Cursor preserves the marker as written.
  const notice =
    standardProfile === "agent-skills"
      ? renderPromptArgumentsNotice(body)
      : undefined;
  const linkedBody = rewriteResourceLinks(body, resources, skill.sourcePath);
  // License resolution belongs to rendering; shared support facts contain no license.
  const { name, description, ...remainingFrontmatter } = classification.frontmatter;
  const frontmatter = options.classification === undefined
    ? classification.frontmatter
    : { name, description, ...(resolvedLicense === undefined ? {} : { license: resolvedLicense }), ...remainingFrontmatter };
  const content = renderValidatedMarkdown(
    frontmatter,
    notice === undefined ? linkedBody : `${notice}\n\n${linkedBody}`,
    `${path.relative(graph.rootPath, skill.sourcePath)} -> Agent Skills`
  );
  return {
    authoredMarkdownSources,
    content,
    file: asAgentSkillStandardFile(
      textFile(
        path.join(targetSkillDir, SKILL_FILE),
        content,
        path.relative(graph.rootPath, skill.sourcePath)
      ),
      agentSkillSourceUnit(plugin, skill),
      standardProfile
    ),
    preprocessDependencies: [...preprocessDependencies]
      .map((dependency) =>
        formatPreprocessDependency(graph.rootPath, dependency)
      )
      .sort(),
    resources,
    nestedFiles,
  };
}

export function asAgentSkillStandardFile(
  file: Omit<LogicalRenderedFile, "outputProjection">,
  sourceUnit: string,
  standardProfile: SkillStandardProfile = "agent-skills"
): LogicalRenderedFile {
  return {
    ...file,
    outputProjection: {
      consumer: { phase: "baseline", standardProfile },
      ownership: "managed",
      sourceUnit,
    },
  };
}

export function asCodexAgentSkillDeltaFile(
  file: Omit<LogicalRenderedFile, "outputProjection">,
  sourceUnit: string
): LogicalRenderedFile {
  return {
    ...file,
    outputProjection: {
      consumer: { phase: "delta", target: "codex" },
      ownership: "managed",
      sourceUnit,
    },
  };
}

export function agentSkillStandardDirectory(
  root: ".agents/skills" | string,
  skill: SourceSkill
): string {
  return path.join(root, skill.id).replaceAll("\\", "/");
}

export function classifyAgentPluginSkillLayout(
  _graph: BuildGraph,
  _plugin: SourcePlugin,
  _skill: SourceSkill
): AgentSkillStandardIssue | undefined {
  return undefined;
}

/** Standard-scoped failures never invalidate the shared adaptive source. */
export function agentSkillStandardProjectionIssues(
  graph: BuildGraph,
  scopes?: readonly BuildScope[]
): readonly AgentSkillStandardProjectionIssue[] {
  const issues: AgentSkillStandardProjectionIssue[] = [];
  if (
    (scopes === undefined || scopes.includes("repo")) &&
    graph.standardProjections.adopted.includes("agent-skills")
  ) {
    for (const skill of graph.standaloneSkills) {
      pushStandardIssue(issues, graph, undefined, skill);
    }
  }
  if (
    (scopes === undefined || scopes.includes("plugins")) &&
    graph.standardProjections.adopted.includes("agent-plugins-1.0")
  ) {
    for (const plugin of graph.plugins) {
      for (const skill of plugin.skills) {
        const skillIssues = [
          classifyAgentPluginSkillLayout(graph, plugin, skill),
          classificationIssue(classifyAgentSkillStandard(graph, plugin, skill)),
        ].filter((item): item is AgentSkillStandardIssue => item !== undefined);
        if (skillIssues.length > 0) {
          issues.push({
            issues: skillIssues,
            plugin,
            skill,
            standardProfile: "agent-plugins-1.0",
          });
        }
      }
    }
  }
  return issues;
}

function pushStandardIssue(
  issues: AgentSkillStandardProjectionIssue[],
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill
): void {
  const standardIssue = classificationIssue(
    classifyAgentSkillStandard(graph, plugin, skill)
  );
  const publicationIssues = classifyIndividualAgentSkillPublication(
    graph,
    plugin,
    skill
  ).blockers.map((blocker) => ({
    code: `agent-skills-${blocker.code}`,
    message: blocker.message,
    path: publicationBlockerPath(graph, blocker.paths[0] ?? skill.sourcePath),
  }));
  const skillIssues = [standardIssue, ...publicationIssues].filter(
    (item): item is AgentSkillStandardIssue => item !== undefined
  );
  if (skillIssues.length === 0) return;
  issues.push({
    issues: skillIssues,
    ...(plugin === undefined ? {} : { plugin }),
    skill,
    standardProfile: "agent-skills",
  });
}

function publicationBlockerPath(graph: BuildGraph, value: string): string {
  return path.isAbsolute(value) ? path.relative(graph.rootPath, value) : value;
}

function classificationIssue(
  classification: AgentSkillStandardClassification
): AgentSkillStandardIssue | undefined {
  return classification.status === "unsupported"
    ? classification.issue
    : undefined;
}

function resolvedSkillName(skill: SourceSkill): string {
  return (
    readString(skill.metadata, "name") ??
    readString(skill.metadata, "id") ??
    readString(skill.frontmatter, "name") ??
    skill.id
  );
}

function resolvedSkillDescription(skill: SourceSkill): string {
  return (
    readString(skill.frontmatter, "description") ??
    readString(skill.metadata, "description") ??
    readString(skill.frontmatter, "summary") ??
    readString(skill.metadata, "summary") ??
    readString(skill.frontmatter, "title") ??
    readString(skill.metadata, "title") ??
    skill.id
  );
}

function addCompatibility(
  frontmatter: Record<string, JsonValue>,
  skill: SourceSkill,
  label: string
): AgentSkillStandardIssue | undefined {
  const compatibility = skill.frontmatter.compatibility;
  if (compatibility === undefined) {
    return undefined;
  }
  if (
    typeof compatibility !== "string" ||
    characterLength(compatibility) < 1 ||
    characterLength(compatibility) > 500
  ) {
    return issue(
      "agent-skills-compatibility-limit",
      `${label}.compatibility`,
      "Agent Skills compatibility must contain 1 to 500 characters"
    );
  }
  frontmatter.compatibility = compatibility;
  return undefined;
}

function addMetadata(
  frontmatter: Record<string, JsonValue>,
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill,
  label: string
): AgentSkillStandardIssue | undefined {
  const metadata = standardMetadata(graph, plugin, skill);
  const key = incompatibleAgentSkillsMetadataKeys(metadata)[0];
  if (key !== undefined) {
    return issue(
      "agent-skills-metadata-string",
      `${label}.metadata.${key}`,
      `Agent Skills metadata value ${key} must be a string`
    );
  }
  if (Object.keys(metadata).length > 0) {
    frontmatter.metadata = metadata;
  }
  return undefined;
}

function standardMetadata(
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill
): JsonRecord {
  const source = readRecord(skill.frontmatter, "metadata") ?? {};
  if (!graph.root.compile.skillset.metadata) {
    return source;
  }
  return {
    ...source,
    version: skillVersion(graph, plugin, skill),
    [RENDERED_METADATA_SCHEMA_KEY]: RENDERED_METADATA_SCHEMA_VERSION,
  };
}

function validateName(
  name: string,
  directoryName: string,
  label: string
): AgentSkillStandardIssue | undefined {
  if (characterLength(name) < 1 || characterLength(name) > 64) {
    return issue(
      "agent-skills-name-limit",
      `${label}.name`,
      "Agent Skills name must contain 1 to 64 characters"
    );
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) {
    return issue(
      "agent-skills-name-shape",
      `${label}.name`,
      "Agent Skills name must use lowercase letters, digits, and single hyphens"
    );
  }
  if (name !== directoryName) {
    return issue(
      "agent-skills-name-directory",
      `${label}.name`,
      `Agent Skills name ${name} must match directory ${directoryName}`
    );
  }
  return undefined;
}

function characterLength(value: string): number {
  return [...value].length;
}

function unsupported(
  code: string,
  issuePath: string,
  message: string
): AgentSkillStandardClassification {
  return { issue: issue(code, issuePath, message), status: "unsupported" };
}

function issue(
  code: string,
  issuePath: string,
  message: string
): AgentSkillStandardIssue {
  return { code, message, path: issuePath };
}
