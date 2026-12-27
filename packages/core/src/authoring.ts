import { quoteShellArgument } from "./shell-argument";
import { createProjectCopyPlan, projectUseStatusEntries } from "./project-copy-plan";
import { readFile } from "./workspace-fs";
import { join, resolve, relative } from "node:path";

import {
  getSkillsetFeature,
  listSkillsetFeatures,
  type SkillsetFeatureEntry,
  type SkillsetTargetSupport,
} from "./feature-registry";
import { parseGeneratedLock } from "./generated-lock";
import { SkillsetRenderResultError, type SkillsetRenderResult } from "./render-result";
import { collectRenderResults } from "./render-result-collector";
import { exists } from "./render-support";
import {
  SkillsetFeatureDiagnosticError,
  skillsetDiagnostic,
  type SkillsetDiagnostic,
} from "./operation-result";

import {
  diffSkillsetResult,
  includesProjectScope,
  renderPolicyBlockingResults,
  ISOLATED_OUT_ROOT,
  scopedOutputRoots,
  scopedRenderedFiles,
  type SkillsetDiff,
} from "./build";
import { inspectSkillset } from "./lint";
import type { InternalUseDecision } from "./internal-use";
import {
  createOperationalPathContext,
  logicalOperationalPath,
  resolveOperationalPath,
} from "./operational-cache";
import {
  independentlyObservedOutputBaseline,
  readManagedOutputState,
} from "./output-safety";
import { classifySkillsetOutputFailure, classifySkillsetOutputState, type SkillsetOutputStateEvidence } from "./output-state";
import { WorkspaceReadBoundaryError } from "./workspace-read-boundary";
import { compareStrings, resolveInside } from "./path";
import {
  type ProjectUseStatusEntry,
} from "./project-use";
import { renderBuildGraph } from "./render";
import { claudeMarketplaceSourcePlugins } from "./render-marketplaces";
import { loadBuildGraph } from "./resolver";
import { authoredFieldsForEdit, type AuthoredField, type ReverseFieldShape } from "./reverse-field-map";
import { trimBlankEdges } from "./instruction-sections";
import { proposeRuleBodies, proposeSkillBody, resolveRuleContributors } from "./rule-source-suggestion";
import { updateMarkdownSourceDocument, withLineEndings } from "./source-document";
import { readEffectiveToolsPolicy } from "./skill-policy";
import { targetNames, targetRecord } from "./targets";
import {
  standardProfileStatuses,
  type StandardProfileStatus,
} from "./standard-profile-status";
import { planToolsRealization, type ToolsRealizationPlanEntry } from "./tools-realization";
import type { BuildGraph, GeneratedEntry, JsonRecord, LintIssue, ProjectAgentSkillProvenance, SkillsetOptions, SourceSkill, TargetName } from "./types";
import { applyWorkspaceTransaction, type WorkspaceTransactionOptions } from "./workspace-transaction";
import { prepareRepositoryMutationPath } from "./repository-mutation";
import { unifiedDiff } from "./unified-diff";
import { isJsonRecord, parseMarkdown } from "./yaml";
import { SKILL_FILE } from "@skillset/provider-evidence";

const textDecoder = new TextDecoder();

export type ExplainKind =
  | "source-skill"
  | "source-rule"
  | "source-island"
  | "source-project-agent"
  | "source-plugin"
  /** A shared file that units read. Only `explainWithLint` tells it from an unknown path. */
  | "source-shared"
  | "generated"
  | "unknown";

export interface ExplainResult {
  /** Policy-blocking render results that share a source unit with this path. */
  readonly blockingRenderResults: readonly SkillsetRenderResult[];
  readonly entries: readonly GeneratedEntry[];
  readonly features: readonly FeatureCapability[];
  readonly kind: ExplainKind;
  readonly renderResults: readonly SkillsetRenderResult[];
  readonly notes: readonly string[];
  readonly path: string;
  readonly sourceSkill?: SourceSkillInspection;
  readonly standardProfiles: readonly StandardProfileStatus[];
  /** Targets enabled in `compile.targets`; feature support is reported for these. */
  readonly targets: readonly TargetName[];
  readonly toolsRealization: readonly ExplainToolsRealization[];
  /** Planned output paths for this explanation that are not on disk. */
  readonly unwrittenOutputs: readonly string[];
}

type ExplainMatch = Omit<ExplainResult, "blockingRenderResults" | "targets" | "unwrittenOutputs">;

export interface SourceSkillInspection {
  readonly container: "workspace" | string;
  readonly draftOrigin?: "_drafts" | "config" | "status";
  readonly groupPath: readonly string[];
  readonly id: string;
  readonly internalUse?: {
    readonly rule: string;
    readonly selected: boolean;
  };
  readonly sourcePath: string;
  readonly status: "draft" | "live";
}

/**
 * Per-target tools realization plan for a skill that authors portable `tools`
 * policy: each entry names the intent key or native rule, its deciding layer
 * (macro / base / provider override / native overlay), realization tier,
 * emitted field or rule, and residual-risk diagnostics.
 */
export interface ExplainToolsRealization {
  readonly entries: readonly ToolsRealizationPlanEntry[];
  readonly macro?: "readonly";
  readonly sourcePath: string;
  readonly target: TargetName;
}

export interface FeatureSupportCapability {
  readonly note?: string;
  readonly reason?: string;
  readonly status: string;
}

export interface FeatureCapability {
  readonly docs: readonly string[];
  readonly id: string;
  readonly status: string;
  readonly targetSupport: Readonly<Record<TargetName, FeatureSupportCapability>>;
  readonly title: string;
}

export interface FeatureCapabilitySummary {
  readonly byFeatureStatus: Readonly<Record<string, number>>;
  readonly byTargetSupport: Readonly<Record<TargetName, Readonly<Record<string, number>>>>;
  readonly featureIds: readonly string[];
  readonly total: number;
}

export type SourceSuggestionStatus = "refused" | "suggestible" | "written";

export interface SourceSuggestionReport {
  /** Authored fields to edit when generated frontmatter was changed instead. */
  readonly authoredFields?: readonly AuthoredField[];
  readonly entries: readonly GeneratedEntry[];
  readonly generatedPath: string;
  readonly lockPath?: string;
  readonly message: string;
  readonly nextSteps: readonly string[];
  /** Unified diff of the authored files that output resolution writes. */
  readonly patch?: string;
  readonly sourcePath?: string;
  /** Every authored file in the patch, when one generated file leads back to several. */
  readonly sourcePaths?: readonly string[];
  readonly status: SourceSuggestionStatus;
  readonly wouldWrite: boolean;
  readonly wrote: boolean;
}

export interface SourceSuggestionOptions extends SkillsetOptions {
  /** Internal receipt for callers that must roll back this exact write. */
  readonly onSourceWrite?: (write: SourceSuggestionWriteReceipt) => void;
  readonly ownershipEntries?: readonly GeneratedEntry[];
  /** @internal Deterministic transaction seams for containment tests. */
  readonly transactionOptions?: WorkspaceTransactionOptions;
  readonly write?: boolean;
}

export interface SourceSuggestionWriteReceipt {
  readonly generated: { readonly content: string; readonly path: string };
  readonly sources: readonly {
    readonly after: string;
    readonly before: string;
    readonly path: string;
  }[];
}

/**
 * Explain a source or generated path: how it lowers, the lock provenance that
 * tracks it (source path, output path, hashes, target state, version), and a few
 * derived notes. Read-only — never writes generated outputs.
 */
export async function explainPath(
  rootPath: string,
  inputPath: string,
  options: SkillsetOptions = {}
): Promise<ExplainResult> {
  return explainGraphPath(await loadBuildGraph(rootPath, options), rootPath, inputPath, options);
}

/** `explainPath` for a caller that already holds the graph. */
export async function explainGraphPath(
  graph: BuildGraph,
  rootPath: string,
  inputPath: string,
  options: SkillsetOptions = {}
): Promise<ExplainResult> {
  const projectCopies = createProjectCopyPlan(graph);
  const allRendered = await renderBuildGraph(graph, undefined, options.scopes, projectCopies);
  const renderResults = collectRenderResults(graph, allRendered, {
    projectCopies,
    claudeMarketplacePlugins: await claudeMarketplaceSourcePlugins(graph),
    includedPaths: new Set(
      scopedRenderedFiles(graph, allRendered, options.scopes).map((file) => file.path)
    ),
    scopes: options.scopes,
  });
  const match = explainMatch(graph, allRendered, renderResults, rootPath, inputPath, options);
  const blocking = renderPolicyBlockingResults(
    scopedRenderedFiles(graph, allRendered, options.scopes),
    renderResults,
    graph.root.compile.unsupportedDestination
  );
  return withOutputState(graph, match, blocking);
}

/** What the graph alone says about a source file, for a workspace that cannot render. */
export function explainUnrenderedSource(
  graph: BuildGraph,
  rootPath: string,
  inputPath: string,
  reason: string
): ExplainResult {
  const target = normalizeRepoPath(rootPath, inputPath);
  const sourceSkill = sourceSkillForPath(graph, target);
  return {
    blockingRenderResults: [],
    entries: [],
    features: [],
    kind: explainSourceKind(graph, target),
    notes: [...sourceNotes(graph, target), `Its outputs are unknown, because the render failed: ${reason}`],
    path: target,
    renderResults: [],
    ...(sourceSkill === undefined ? {} : { sourceSkill }),
    standardProfiles: standardProfileStatuses(graph.standardProjections),
    targets: targetNames().filter((name) => graph.root.targets[name].enabled),
    toolsRealization: [],
    unwrittenOutputs: [],
  };
}

function explainMatch(
  graph: BuildGraph,
  allRendered: Awaited<ReturnType<typeof renderBuildGraph>>,
  renderResults: readonly SkillsetRenderResult[],
  rootPath: string,
  inputPath: string,
  options: SkillsetOptions
): ExplainMatch {
  const standardProfiles = standardProfileStatuses(
    graph.standardProjections,
    options.scopes
  );
  const rendered = scopedRenderedFiles(graph, allRendered, options.scopes);
  const target = normalizeRepoPath(rootPath, inputPath);
  const items = collectLockItems(rendered);

  const asSource = items.filter((item) => item.sourcePath === target);
  if (asSource.length > 0) {
    const matchedRenderResults = explainRenderResults(target, asSource, renderResults);
    const sourceSkill = sourceSkillForPath(graph, target);
    return {
      path: target,
      standardProfiles,
      kind: explainSourceKind(graph, target),
      entries: asSource.map((item) => item.entry),
      features: featureCapabilitiesForPath(graph, target, asSource, matchedRenderResults),
      renderResults: matchedRenderResults,
      notes: sourceNotes(graph, target),
      ...(sourceSkill === undefined ? {} : { sourceSkill }),
      toolsRealization: toolsRealizationForPath(graph, target, asSource),
    };
  }

  const asGenerated = items.filter(
    (item) =>
      item.outputPath === target ||
      item.files.some((file) => joinOutputRoot(item.outputRoot, file) === target)
  );
  if (asGenerated.length > 0) {
    const relatedRenderResults = explainRenderResults(target, asGenerated, renderResults, {
      includeSourcePaths: false,
    });
    // Prefer the writers of this exact path over results for sibling bundle files.
    const writers = relatedRenderResults.filter((outcome) =>
      outcome.outputs?.some((output) => output.path === target) === true
    );
    const matchedRenderResults = writers.length > 0 ? writers : relatedRenderResults;
    const bundleMember = asGenerated.every((item) => item.outputPath !== target);
    const renderedSourcePath = rendered.find((file) => file.path === target)?.sourcePath;
    return {
      path: target,
      standardProfiles,
      kind: "generated",
      entries: asGenerated.map((item) => item.entry),
      features: featureCapabilitiesForPath(graph, target, asGenerated, matchedRenderResults),
      renderResults: matchedRenderResults,
      notes: [
        `Generated output; rebuild with skillset build, verify with skillset check --only outputs.`,
        ...(bundleMember
          ? [
              `Bundle file listed by the entries above${renderedSourcePath === undefined ? "" : `; rendered from ${normalizeRepoPath(rootPath, renderedSourcePath)}`}.`,
            ]
          : []),
        ...asGenerated.flatMap((item) => providerFrontmatterNotes(graph, item.sourcePath)),
      ],
      toolsRealization: toolsRealizationForPath(graph, target, asGenerated),
    };
  }

  // Source path that did not match a lock item exactly (e.g. a directory or an
  // instruction whose lock lives at the workspace root) — fall back to prefix.
  const prefixMatch = items.filter((item) => item.sourcePath.startsWith(`${target}/`));
  if (prefixMatch.length > 0) {
    const matchedRenderResults = explainRenderResults(target, prefixMatch, renderResults);
    return {
      path: target,
      standardProfiles,
      kind: "source-plugin",
      entries: prefixMatch.map((item) => item.entry),
      features: featureCapabilitiesForPath(graph, target, prefixMatch, matchedRenderResults),
      renderResults: matchedRenderResults,
      notes: [`Matched ${prefixMatch.length} generated entries under this source path.`],
      toolsRealization: toolsRealizationForPath(graph, target, prefixMatch),
    };
  }

  const sourceOnlyOutcomes = explainRenderResults(target, [], renderResults);
  const sourceSkill = sourceSkillForPath(graph, target);
  if (sourceOnlyOutcomes.length > 0 || sourceSkill !== undefined) {
    return {
      path: target,
      standardProfiles,
      kind: explainSourceKind(graph, target),
      entries: [],
      features: featureCapabilitiesForPath(graph, target, [], sourceOnlyOutcomes),
      renderResults: sourceOnlyOutcomes,
      notes:
        sourceSkill === undefined
          ? [`Matched ${sourceOnlyOutcomes.length} render result(s) under this source path.`]
          : sourceNotes(graph, target),
      ...(sourceSkill === undefined ? {} : { sourceSkill }),
      toolsRealization: toolsRealizationForPath(graph, target, []),
    };
  }

  return {
    path: target,
    standardProfiles,
    kind: "unknown",
    entries: [],
    features: [],
    renderResults: [],
    notes: [
      `No lock entry references ${target}. Pass a source path under ${graph.sourceRoot}/ or a generated output path.`,
    ],
    toolsRealization: [],
  };
}

/**
 * Add on-disk and policy facts: explain derives entries from the planned
 * render, so a planned entry is not evidence that its output was written.
 */
async function withOutputState(
  graph: BuildGraph,
  match: ExplainMatch,
  blocking: readonly SkillsetRenderResult[]
): Promise<ExplainResult> {
  const targets = targetNames().filter((target) => graph.root.targets[target].enabled);
  if (match.kind === "unknown") {
    return { ...match, blockingRenderResults: [], targets, unwrittenOutputs: [] };
  }
  const plannedPaths = [
    ...new Set([
      ...(match.kind === "generated" ? [match.path] : []),
      ...match.entries.map((entry) => entry.outputPath),
    ]),
  ].filter((path) => path !== "");
  const unwrittenOutputs: string[] = [];
  for (const path of plannedPaths) {
    if (!(await exists(resolveInside(graph.rootPath, path)))) unwrittenOutputs.push(path);
  }
  const sourceUnits = new Set(match.renderResults.map((outcome) => outcome.sourceUnit));
  const blockingRenderResults = blocking.filter((outcome) => sourceUnits.has(outcome.sourceUnit));
  const notes = [...match.notes];
  if (blocking.length > 0) {
    notes.push(
      `Output derivation is blocked by ${blocking.length} render result${blocking.length === 1 ? "" : "s"}; skillset build writes nothing until ${blocking.length === 1 ? "it is" : "they are"} resolved.`
    );
  }
  if (unwrittenOutputs.length > 0) {
    notes.push(`Not written: ${unwrittenOutputs.join(", ")} (planned output; run skillset build to write ${unwrittenOutputs.length === 1 ? "it" : "them"}).`);
  }
  return { ...match, blockingRenderResults, notes, targets, unwrittenOutputs };
}

/**
 * Tools realization plans for skills matched by an explain query: the exact
 * path, any lock-item source paths, or skills under a directory prefix.
 */
function toolsRealizationForPath(
  graph: BuildGraph,
  target: string,
  items: readonly LockItemMatch[]
): readonly ExplainToolsRealization[] {
  const sourcePaths = new Set<string>([target, ...items.map((item) => item.sourcePath)]);
  const skills = discoveredSkills(graph).filter((skill) => {
    const sourcePath = relative(graph.rootPath, skill.sourcePath).replaceAll("\\", "/");
    return sourcePaths.has(sourcePath) || sourcePath.startsWith(`${target}/`);
  });

  const results: ExplainToolsRealization[] = [];
  for (const skill of skills) {
    const sourcePath = relative(graph.rootPath, skill.sourcePath).replaceAll("\\", "/");
    for (const targetName of targetNames()) {
      if (!skill.targets[targetName].enabled) continue;
      const policy = readEffectiveToolsPolicy(
        skill.frontmatter,
        skill.targets[targetName].options,
        targetName,
        sourcePath
      );
      if (!policy.hasSource) continue;
      const plan = planToolsRealization(policy);
      results.push({
        entries: plan.entries,
        ...(plan.macro === undefined ? {} : { macro: plan.macro }),
        sourcePath,
        target: targetName,
      });
    }
  }
  return results.sort((left, right) =>
    compareStrings(`${left.sourcePath}\0${left.target}`, `${right.sourcePath}\0${right.target}`)
  );
}

export async function listGeneratedEntries(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<readonly GeneratedEntry[]> {
  const graph = await loadBuildGraph(rootPath, options);
  const rendered = scopedRenderedFiles(graph, await renderBuildGraph(graph, undefined, options.scopes), options.scopes);
  return collectLockItems(rendered).map((item) => item.entry);
}

export async function listSourceSkills(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<readonly SourceSkillInspection[]> {
  return sourceSkillInventory(await loadBuildGraph(rootPath, options));
}

export async function suggestSource(
  rootPath: string,
  inputPath: string,
  options: SourceSuggestionOptions = {}
): Promise<SourceSuggestionReport> {
  const write = options.write === true;
  const explanation = (options.ownershipEntries?.length ?? 0) > 0
    ? {
        entries: options.ownershipEntries ?? [],
        kind: "generated" as const,
        path: normalizeRepoPath(rootPath, inputPath),
      }
    : await explainPath(rootPath, inputPath, options);
  const generatedPath = explanation.path;
  if (explanation.kind !== "generated" || explanation.entries.length === 0) {
    return refusedSourceSuggestion(generatedPath, explanation.entries, "No Skillset lock entry owns this generated path.", [
      "Run `skillset explain <path>` to inspect path provenance.",
      "Update the adaptive source directly if this file is not Skillset-managed.",
    ]);
  }

  const uniqueSourcePaths = new Set(explanation.entries.map((entry) => entry.sourcePath));
  if (uniqueSourcePaths.size !== 1) {
    return refusedSourceSuggestion(generatedPath, explanation.entries, "Generated path has multiple source owners.", [
      "Update the owning source files manually, then run `skillset build --yes`.",
    ]);
  }
  const [lockSourcePath] = [...uniqueSourcePaths];
  if (lockSourcePath === undefined) {
    return refusedSourceSuggestion(generatedPath, explanation.entries, "Generated path is missing source ownership.", [
      "Run `skillset explain <path>` to inspect the stale or corrupt lock entry.",
    ]);
  }

  if (generatedPath.endsWith("/CHANGELOG.md") || generatedPath === "CHANGELOG.md") {
    return refusedSourceSuggestion(generatedPath, explanation.entries, "Generated changelogs are managed projections, not source edit surfaces.", [
      "Use `skillset change reason <@ref>` before release.",
      "Use `skillset change amend <@ref>` for applied-history wording after release.",
      "Use `skillset release amend <@ref>` for release-event metadata.",
    ], lockSourcePath);
  }

  const blockingDependency = explanation.entries.find((entry) =>
    (entry.dependencies?.length ?? 0) > 0 || (entry.preprocessDependencies?.length ?? 0) > 0
  );
  if (blockingDependency !== undefined) {
    return refusedSourceSuggestion(generatedPath, explanation.entries, "Generated path includes dependencies or partials that are not safe to reverse-patch.", [
      "Update the source file, resources, or partials manually, then run `skillset build --yes`.",
    ], lockSourcePath);
  }

  const primaryEntry = explanation.entries[0];
  const shape = reverseShape(primaryEntry?.kind, generatedPath);
  if (shape === undefined) {
    return refusedSourceSuggestion(generatedPath, explanation.entries, "Only body edits to generated skill and rule Markdown can move back to source.", [
      "Update the adaptive source manually, then run `skillset build --yes`.",
    ], lockSourcePath);
  }

  const graph = await loadBuildGraph(rootPath, options);
  const contributors = shape === "skill"
    ? undefined
    : await resolveRuleContributors(graph, generatedPath, normalizeRepoPath(rootPath, lockSourcePath));
  if (contributors?.length === 0) {
    return refusedSourceSuggestion(generatedPath, explanation.entries, `No current rule under ${lockSourcePath} writes this file.`, [
      "Run `skillset build --yes` to refresh generated output from source.",
    ], lockSourcePath);
  }
  // A file built from several rules has no single authored owner; its section
  // tags name one for each part.
  const singleSource = contributors === undefined || contributors.length === 1;
  const sourcePath = singleSource ? contributors?.[0]?.sourcePath ?? lockSourcePath : lockSourcePath;
  if (singleSource && !sourcePath.endsWith(".md")) {
    return refusedSourceSuggestion(generatedPath, explanation.entries, "Only Markdown source files accept edits from generated output.", [
      "Update the adaptive source manually, then run `skillset build --yes`.",
    ], sourcePath);
  }

  const generatedAbsolute = resolve(rootPath, generatedPath);
  const singleDocument = singleSource ? await readSourceDocument(rootPath, sourcePath) : undefined;
  const preparedGenerated = await prepareRepositoryMutationPath(rootPath, generatedAbsolute, {
    createParents: false,
  });
  const generatedSource = await readFile(preparedGenerated.path, "utf8");
  const rendered = scopedRenderedFiles(
    graph,
    await renderBuildGraph(graph, undefined, options.scopes),
    options.scopes
  );
  const expectedGenerated = rendered.find((file) => file.path === generatedPath);
  if (expectedGenerated === undefined) {
    return refusedSourceSuggestion(generatedPath, explanation.entries, "The managed path is absent from the current rendered output.", [
      "Update the adaptive source manually, then run `skillset build --yes`.",
    ], sourcePath);
  }
  const expectedSourcePath = expectedGenerated.sourcePath === undefined
    ? undefined
    : normalizeRepoPath(rootPath, expectedGenerated.sourcePath);
  if (expectedSourcePath === undefined || expectedSourcePath !== normalizeRepoPath(rootPath, lockSourcePath)) {
    return refusedSourceSuggestion(
      generatedPath,
      explanation.entries,
      "Current rendered ownership differs from the selected lock ownership; output resolution was refused.",
      ["Re-run `skillset reconcile` from current repository state, or restore the generated output from source."],
      sourcePath
    );
  }
  // The edit was made against the last build. Once a fresh render differs from
  // that build, the output also differs wherever the source moved on, and
  // carrying those lines back would undo the newer source.
  const managed = await readManagedOutputState(
    rootPath,
    scopedOutputRoots(graph, options.scopes),
    includesProjectScope(options.scopes),
    (path) => path,
    undefined,
    undefined,
    undefined,
    {
      activeRenderedPaths: new Set(rendered.map((file) => file.path)),
      renderedByPath: new Map(rendered.map((file) => [file.path, file])),
    }
  );
  if (!managed.renderUnchangedPaths.has(generatedPath)) {
    if (!managed.editedPaths.has(generatedPath)) {
      return refusedSourceSuggestion(
        generatedPath,
        explanation.entries,
        "The source has changed since this output was built, and the output has no edit to move back.",
        ["Run `skillset build --yes` to build the output from current source."],
        sourcePath
      );
    }
    return refusedSourceSuggestion(
      generatedPath,
      explanation.entries,
      managed.renderDriftPaths.has(generatedPath)
        ? "The source has changed since this output was built, so moving the output back would undo the newer source."
        : "The lock does not show whether the source has changed since this output was built, so moving the output back could undo newer source.",
      [
        `Make the edit in \`${sourcePath}\` by hand if you want to keep it.`,
        `Then run \`skillset reconcile ${quoteShellArgument(generatedPath)} --use source --yes\` to build the output from current source.`,
      ],
      sourcePath
    );
  }
  const expectedGeneratedSource = textDecoder.decode(expectedGenerated.content);
  const expectedParts = parseMarkdown(expectedGeneratedSource, `${generatedPath} expected render`);
  if (
    normalizedMarkdownFrontmatterBlock(generatedSource) !==
      normalizedMarkdownFrontmatterBlock(expectedGeneratedSource)
  ) {
    const authoredFields = singleDocument === undefined ? [] : authoredFieldsForEdit({
      edited: readableFrontmatter(generatedSource, generatedPath) ?? expectedParts.frontmatter,
      expected: expectedParts.frontmatter,
      shape,
      sourceFrontmatter: readableFrontmatter(singleDocument.content, sourcePath) ?? {},
      sourcePath,
    });
    const named = authoredFields.map((field) => `\`${field.key}:\``).join(" and ");
    const refusal = refusedSourceSuggestion(
      generatedPath,
      explanation.entries,
      `Generated frontmatter differs from the expected rendered frontmatter; output resolution accepts body edits only.${
        named.length === 0 ? "" : ` Edit ${named} in \`${sourcePath}\` instead.`
      }`,
      [
        named.length === 0
          ? "Move intentional metadata changes to adaptive or provider-specific source."
          : `Edit ${named} in \`${sourcePath}\`, then rebuild.`,
        `Run \`skillset reconcile ${quoteShellArgument(generatedPath)} --use source --yes\` to restore the generated output.`,
      ],
      sourcePath
    );
    return authoredFields.length === 0 ? refusal : { ...refusal, authoredFields };
  }
  // Native root guidance is literal Markdown, even where it looks like frontmatter.
  const literalPath = graph.nativeRootRuleSource === undefined
    ? undefined
    : contributors?.find(({ rule }) => rule.rootFrontPage)?.sourcePath;
  const documents = new Map<string, SourceDocument>();
  if (singleDocument !== undefined) documents.set(sourcePath, singleDocument);
  const readBody = async (path: string): Promise<string> => {
    const document = documents.get(path) ?? await readSourceDocument(rootPath, path);
    documents.set(path, document);
    return path === literalPath ? document.content : parseMarkdown(document.content, path).body;
  };
  let edits: readonly { readonly body: string; readonly sourcePath: string }[];
  if (contributors === undefined) {
    const sourceAbsolute = resolve(rootPath, sourcePath);
    const annotatedSkill = (graph.discoveredSkills ?? []).find((skill) => skill.sourcePath === sourceAbsolute);
    if (annotatedSkill?.semanticSourceContent !== undefined) {
      return refusedSourceSuggestion(generatedPath, explanation.entries,
        "Source contains migration anchors; replacing its body from generated output would discard review locators.",
        ["Edit the authored source and its migration records together, then rebuild the generated output."], sourcePath);
    }
    const proposal = await proposeSkillBody({
      edited: parseMarkdown(generatedSource, generatedPath).body,
      expected: expectedParts.body,
      render: (body) => renderSkillWithBody(graph, sourceAbsolute, body, generatedPath, options),
      sourceBody: await readBody(sourcePath),
    });
    if ("refusal" in proposal) {
      const { message, nextSteps } = proposal.refusal;
      return refusedSourceSuggestion(generatedPath, explanation.entries, message, nextSteps, sourcePath);
    }
    edits = [{ body: proposal.body, sourcePath }];
  } else {
    const proposal = await proposeRuleBodies({
      contributors,
      edited: generatedSource,
      expected: expectedGeneratedSource,
      generatedPath,
      graph,
      readSourceBody: (contributor) => readBody(contributor.sourcePath),
    });
    if ("refusal" in proposal) {
      const { authoredFields, message, nextSteps } = proposal.refusal;
      return {
        ...refusedSourceSuggestion(generatedPath, explanation.entries, message, nextSteps, sourcePath),
        ...(authoredFields === undefined ? {} : { authoredFields }),
      };
    }
    edits = proposal.edits;
  }
  const writes: { after: string; before: string; path: string; sourcePath: string }[] = [];
  for (const edit of edits) {
    const document = documents.get(edit.sourcePath);
    if (document === undefined) continue;
    const after = edit.sourcePath === literalPath
      ? replaceLiteralSource(document.content, edit.body)
      : replaceSourceBody(document.content, edit.sourcePath, edit.body);
    if (after === undefined) {
      return refusedSourceSuggestion(
        generatedPath,
        explanation.entries,
        `The edited body would be read as frontmatter in \`${edit.sourcePath}\`, because it starts with a \`---\` line.`,
        ["Start the body with other text, or make that change in the authored source."],
        sourcePath
      );
    }
    if (after === document.content) continue;
    writes.push({ after, before: document.content, path: document.path, sourcePath: edit.sourcePath });
  }
  const lockPath = lockPathForEntry(primaryEntry);
  if (writes.length === 0) {
    return {
      entries: explanation.entries,
      generatedPath,
      ...(lockPath === undefined ? {} : { lockPath }),
      message: "Generated body matches the source body; no source edit is needed.",
      nextSteps: ["Run `skillset diff` or `skillset check --only outputs` to inspect any remaining generated drift."],
      sourcePath,
      status: "suggestible",
      wouldWrite: false,
      wrote: false,
    };
  }

  if (write) {
    await applyWorkspaceTransaction(rootPath, {
      readOnlyInputs: [{ content: generatedSource, path: preparedGenerated.path }],
      writes: writes.map(({ after, before, path }) => ({ content: after, expectedContent: before, path })),
    }, options.transactionOptions);
    options.onSourceWrite?.({
      generated: { content: generatedSource, path: preparedGenerated.path },
      sources: writes.map(({ after, before, path }) => ({ after, before, path })),
    });
  }
  const [firstWrite] = writes;
  const several = writes.length > 1;
  return {
    entries: explanation.entries,
    generatedPath,
    ...(lockPath === undefined ? {} : { lockPath }),
    message: write
      ? `Updated the source Markdown ${several ? `bodies of ${writes.length} rules` : "body"} from the generated edit.`
      : several
      ? `Generated Markdown bodies can be moved back to ${writes.length} source files.`
      : "Generated Markdown body can be moved back to the source file.",
    nextSteps: write
      ? ["Run `skillset build --yes` to refresh generated output.", "Run `skillset change add` or `skillset change check` if the source edit needs change coverage."]
      : [`Review the body change, then run \`skillset reconcile ${quoteShellArgument(generatedPath)} --use output --yes\`.`],
    patch: writes.map(({ after, before, sourcePath: path }) => unifiedDiff(path, before, after)).join(""),
    sourcePath: several || firstWrite === undefined ? sourcePath : firstWrite.sourcePath,
    ...(several ? { sourcePaths: writes.map((source) => source.sourcePath) } : {}),
    status: write ? "written" : "suggestible",
    wouldWrite: true,
    wrote: write,
  };
}

interface SourceDocument {
  readonly content: string;
  /** Contained absolute path a write goes to. */
  readonly path: string;
}

async function readSourceDocument(rootPath: string, sourcePath: string): Promise<SourceDocument> {
  const { path } = await prepareRepositoryMutationPath(rootPath, resolve(rootPath, sourcePath), {
    createParents: false,
  });
  return { content: await readFile(path, "utf8"), path };
}

/** The generated files whose lock entry can lead back to one authored Markdown file. */
function reverseShape(kind: string | undefined, generatedPath: string): ReverseFieldShape | undefined {
  if (kind === "standalone-skill" || kind === "plugin-skill") {
    return generatedPath.endsWith(".md") ? "skill" : undefined;
  }
  if (kind !== "rule") return undefined;
  if (generatedPath.endsWith(".mdc")) return "cursor-rule";
  return generatedPath.endsWith(".md") ? "claude-rule" : undefined;
}

/** Frontmatter of a file someone may have edited; `undefined` when it does not parse. */
function readableFrontmatter(source: string, label: string): JsonRecord | undefined {
  try {
    return parseMarkdown(source, label).frontmatter;
  } catch {
    return undefined;
  }
}

function normalizedMarkdownFrontmatterBlock(source: string): string {
  const normalized = source.replaceAll(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (lines[0] !== "---") return "";
  const closingIndex = lines.findIndex((line, index) => index > 0 && line === "---");
  return lines.slice(0, closingIndex + 1).join("\n");
}

export function listFeatureCapabilities(featureId?: string): readonly FeatureCapability[] {
  const features = featureId === undefined
    ? listSkillsetFeatures()
    : [getSkillsetFeature(featureId)].filter((feature): feature is SkillsetFeatureEntry => feature !== undefined);
  return features.map(featureCapability);
}

export function summarizeFeatureCapabilities(
  features: readonly FeatureCapability[] = listFeatureCapabilities()
): FeatureCapabilitySummary {
  return {
    byFeatureStatus: countBy(features.map((feature) => feature.status)),
    byTargetSupport: targetRecord((target) =>
      countBy(features.map((feature) => feature.targetSupport[target].status))
    ),
    featureIds: features.map((feature) => feature.id).sort(compareStrings),
    total: features.length,
  };
}

export interface DoctorReport {
  readonly buildDiagnostics: readonly SkillsetDiagnostic[];
  readonly buildError?: string;
  readonly drift: SkillsetDiff;
  readonly featureCapabilities: FeatureCapabilitySummary;
  readonly lintIssues: readonly LintIssue[];
  readonly renderResults: readonly SkillsetRenderResult[];
  readonly notableRenderResults: readonly SkillsetRenderResult[];
  readonly ok: boolean;
  readonly outputState: SkillsetOutputStateEvidence;
  readonly pluginPlan?: NonNullable<BuildGraph["pluginPlan"]>;
  readonly projectUse: readonly ProjectUseStatusEntry[];
  readonly standardProfiles: readonly StandardProfileStatus[];
  readonly warnings: readonly string[];
}

/**
 * Aggregate local health checks: lint diagnostics (resources, scripts, hooks,
 * tool policy), generated-output drift, and source warnings. Read-only and
 * local: it never installs, trusts, publishes, or mutates user-level config.
 *
 * A hard render failure (e.g. an undeclared resource link) is surfaced as a
 * `buildError` finding rather than crashing the report, so doctor can still
 * report the lint issues it already collected.
 */
export async function doctorSkillset(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<DoctorReport> {
  return (await observeDoctorSkillset(rootPath, options)).report;
}

/** Internal evidence for command completion policy; never serialize failure. */
export interface DoctorObservation {
  readonly report: DoctorReport;
  /** Present only after graph discovery; excludes standalone draft skills. */
  readonly hasActiveSource?: boolean;
  readonly failure?: {
    readonly phase: "graph" | "output";
    readonly error: unknown;
  };
}

/** Retain caught failures without changing the established doctor report. */
export async function observeDoctorSkillset(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<DoctorObservation> {
  let graph: BuildGraph;
  try {
    graph = await loadBuildGraph(rootPath, options);
  } catch (error) {
    const buildDiagnostics = diagnosticsFromError(error);
    const renderResults = renderResultsFromError(error);
    let hasBaseline = false;
    try {
      hasBaseline = await independentlyObservedOutputBaseline(
        rootPath,
        options
      );
    } catch (baselineError) {
      // Boundary violations stay command failures. Any other recovery read
      // failure leaves the original graph diagnostic as the report's cause;
      // the retained graph failure still makes status exit nonzero.
      if (baselineError instanceof WorkspaceReadBoundaryError) {
        throw baselineError;
      }
    }
    const report: DoctorReport = {
      buildError: errorMessage(error),
      buildDiagnostics,
      drift: { added: [], changed: [], missing: [], removed: [] },
      featureCapabilities: summarizeFeatureCapabilities(),
      lintIssues: [],
      renderResults,
      notableRenderResults: notableRenderResults(renderResults),
      ok: false,
      outputState: classifySkillsetOutputFailure(error, hasBaseline),
      projectUse: [],
      standardProfiles: standardProfileStatuses(
        {
          adopted: [],
          adoptionReceiptHashes: {},
        },
        options.scopes
      ),
      warnings: [],
    };
    return { report, failure: { phase: "graph", error } };
  }
  const lint = await inspectSkillset(graph);

  let drift: SkillsetDiff = { added: [], changed: [], missing: [], removed: [] };
  let buildDiagnostics: readonly SkillsetDiagnostic[] = [];
  let buildError: string | undefined;
  let failure: DoctorObservation["failure"];
  let renderResults: readonly SkillsetRenderResult[] = [];
  const outPath =
    options.isolated === true
      ? (path: string) => join(ISOLATED_OUT_ROOT, path)
      : (path: string) => path;
  const pathContext = createOperationalPathContext(rootPath, {
    ...(graph.root.workspace.cacheKey === undefined
      ? {}
      : { workspaceCacheKey: graph.root.workspace.cacheKey }),
    ...(options.xdg?.env === undefined ? {} : { env: options.xdg.env }),
    ...(options.xdg?.homeDir === undefined
      ? {}
      : { homeDir: options.xdg.homeDir }),
  });
  let outputState = classifySkillsetOutputState({
    blockers: [{ code: "build-error" }],
    hasBaseline: false,
  });
  try {
    const managed = await readManagedOutputState(
      rootPath,
      scopedOutputRoots(graph, options.scopes),
      includesProjectScope(options.scopes),
      outPath,
      (path) => resolveOperationalPath(pathContext, path),
      (path) => logicalOperationalPath(pathContext, path)
    );
    outputState = classifySkillsetOutputState({
      blockers: [{ code: "build-error" }],
      hasBaseline: managed.hasBaseline,
    });
    const diff = await diffSkillsetResult(rootPath, options);
    drift = diff.data;
    outputState = diff.outputState;
    renderResults = diff.renderResults;
  } catch (error) {
    failure = { phase: "output", error };
    buildDiagnostics = diagnosticsFromError(error);
    buildError = errorMessage(error);
    renderResults = renderResultsFromError(error);
    const hasBaseline =
      outputState.hasBaseline ||
      (await independentlyObservedOutputBaseline(rootPath, options));
    outputState = classifySkillsetOutputFailure(error, hasBaseline);
  }

  const hasDrift =
    drift.added.length > 0 || drift.changed.length > 0 || drift.missing.length > 0 || drift.removed.length > 0;
  const notable = notableRenderResults(renderResults);

  const report: DoctorReport = {
    ...(buildError === undefined ? {} : { buildError }),
    buildDiagnostics,
    drift,
    featureCapabilities: summarizeFeatureCapabilities(),
    lintIssues: lint.issues,
    renderResults,
    notableRenderResults: notable,
    ok: lint.issues.length === 0 && !hasDrift && buildError === undefined,
    outputState,
    ...(graph.pluginPlan === undefined ? {} : { pluginPlan: graph.pluginPlan }),
    projectUse: projectUseStatusEntries(graph),
    standardProfiles: standardProfileStatuses(
      graph.standardProjections,
      options.scopes
    ),
    warnings: graph.warnings,
  };
  const hasActiveSource = graph.standaloneSkills.length > 0 || graph.plugins.length > 0 ||
    graph.rules.length > 0 || graph.projectAgents.length > 0 || graph.projectIslands.length > 0 ||
    Object.keys(graph.root.marketplaces).length > 0;
  return { report, hasActiveSource, ...(failure === undefined ? {} : { failure }) };
}

interface LockItemMatch {
  readonly entry: GeneratedEntry;
  readonly files: readonly string[];
  readonly outputPath: string;
  readonly outputRoot: string;
  readonly sourcePath: string;
}

function explainRenderResults(
  target: string,
  items: readonly LockItemMatch[],
  outcomes: readonly SkillsetRenderResult[],
  options: { readonly includeSourcePaths?: boolean } = {}
): readonly SkillsetRenderResult[] {
  const includeSourcePaths = options.includeSourcePaths !== false;
  const itemSourcePaths = new Set(items.map((item) => item.sourcePath));
  const itemOutputPaths = new Set(items.flatMap((item) => [
    item.outputPath,
    ...item.files.map((file) => joinOutputRoot(item.outputRoot, file)),
  ]));
  const seen = new Set<string>();
  const matched: SkillsetRenderResult[] = [];
  for (const outcome of outcomes) {
    const sourcePath = outcome.sourcePath;
    const outputPaths = outcome.outputs?.map((output) => output.path) ?? [];
    const matchesSource = includeSourcePaths &&
      (
        sourcePath === target ||
        (sourcePath !== undefined && sourcePath.startsWith(`${target}/`)) ||
        (sourcePath !== undefined && target.startsWith(`${sourcePath}/`)) ||
        itemSourcePaths.has(sourcePath ?? "")
      );
    if (
      !matchesSource &&
      !outputPaths.includes(target) &&
      !outputPaths.some((path) => itemOutputPaths.has(path))
    ) {
      continue;
    }
    const key = `${outcome.sourceUnit}\0${outcome.standardProfile ?? ""}\0${outcome.target ?? ""}\0${outcome.featureId}\0${outcome.status}\0${sourcePath ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(outcome);
  }
  return matched;
}

function notableRenderResults(
  outcomes: readonly SkillsetRenderResult[]
): readonly SkillsetRenderResult[] {
  return outcomes
    .filter((outcome) =>
      outcome.status === "degraded" ||
      outcome.status === "externally_managed" ||
      outcome.status === "failed" ||
      outcome.status === "intentionally_skipped" ||
      outcome.status === "lossy" ||
      outcome.status === "unsupported"
    )
    .sort((left, right) =>
      compareStrings(
        `${renderResultIdentity(left)}\0${left.sourceUnit}\0${left.featureId}\0${left.status}`,
        `${renderResultIdentity(right)}\0${right.sourceUnit}\0${right.featureId}\0${right.status}`
      )
    );
}

function renderResultIdentity(outcome: SkillsetRenderResult): string {
  if (outcome.standardProfile !== undefined) {
    return `standard:${outcome.standardProfile}`;
  }
  return outcome.target === undefined
    ? "workspace"
    : `target:${outcome.target}`;
}

function renderResultsFromError(error: unknown): readonly SkillsetRenderResult[] {
  return error instanceof SkillsetRenderResultError ? error.renderResults : [];
}

function diagnosticsFromError(error: unknown): readonly SkillsetDiagnostic[] {
  if (!(error instanceof SkillsetFeatureDiagnosticError)) return [];
  return [
    skillsetDiagnostic({
      code: error.code,
      featureId: error.featureId,
      message: error.message,
      ...(error.path === undefined ? {} : { path: error.path }),
      severity: "error",
    }),
  ];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function collectLockItems(rendered: Awaited<ReturnType<typeof renderBuildGraph>>): readonly LockItemMatch[] {
  const matches: LockItemMatch[] = [];
  for (const file of rendered) {
    if (file.isGeneratedLock !== true) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(textDecoder.decode(file.content)) as unknown;
    } catch {
      continue;
    }
    if (!isJsonRecord(parsed)) continue;
    const lock = parseGeneratedLock(parsed, `generated lock ${file.path}`);
    const outputRoot = lock.outputRoot;
    const target = lock.target;
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    for (const [index, item] of lock.items.entries()) {
      const rawItem = rawItems[index];
      const rawRecord = isJsonRecord(rawItem) ? rawItem : {};
      const sourcePath = item.sourcePath ?? "";
      const outputPath = item.outputPath ?? "";
      const resolvedOutputPath =
        outputPath === "" ? "" : joinOutputRoot(outputRoot, outputPath);
      const files = item.files;
      const fileModes = readGeneratedFileModes(item.fileModes, files, outputRoot);
      const skillReferences = Array.isArray(rawRecord.skillReferences)
        ? rawRecord.skillReferences.flatMap<ProjectAgentSkillProvenance>((value) => {
            const ownership = isJsonRecord(value) ? value.ownership : undefined;
            if (
              !isJsonRecord(value) ||
              typeof value.authored !== "string" ||
              (ownership !== "managed" && ownership !== "provider-native") ||
              typeof value.rendered !== "string"
            ) {
              return [];
            }
            return [{ authored: value.authored, ownership, rendered: value.rendered }];
          })
        : undefined;
      const transforms = Array.isArray(item.transforms)
        ? item.transforms.flatMap((value) =>
            isJsonRecord(value) && typeof value.intent === "string" && typeof value.count === "number"
              ? [{ count: value.count, intent: value.intent }]
              : []
          )
        : undefined;
      matches.push({
        sourcePath,
        outputPath: resolvedOutputPath,
        outputRoot,
        files,
        entry: {
          outputRoot,
          target,
          sourcePath,
          outputPath: resolvedOutputPath,
          ...(item.consumers.length === 0 ? {} : { consumers: item.consumers }),
          ...(item.dependencies === undefined ? {} : { dependencies: item.dependencies }),
          ...(item.draftOrigin === undefined ? {} : { draftOrigin: item.draftOrigin }),
          ...(item.draftPolicy === undefined ? {} : { draftPolicy: item.draftPolicy }),
          ...(item.effectiveName === undefined ? {} : { effectiveName: item.effectiveName }),
          ...(item.feature === undefined ? {} : { feature: item.feature }),
          ...(fileModes === undefined ? {} : { fileModes }),
          ...(files.length === 0 ? {} : { files: files.map((file) => joinOutputRoot(outputRoot, file)) }),
          ...(item.kind === undefined ? {} : { kind: item.kind }),
          ...(item.origin === undefined ? {} : { origin: item.origin }),
          ...(item.outputHash === undefined ? {} : { outputHash: item.outputHash }),
          ...(item.ownedEntries === undefined ? {} : { ownedEntries: item.ownedEntries }),
          ...(item.owner === undefined ? {} : { owner: item.owner }),
          ...(item.role === undefined ? {} : { role: item.role }),
          ...(item.preprocessDependencies === undefined ? {} : { preprocessDependencies: item.preprocessDependencies }),
          ...(item.renderInputsHash === undefined ? {} : { renderInputsHash: item.renderInputsHash }),
          ...(skillReferences === undefined || skillReferences.length === 0
            ? {}
            : { skillReferences }),
          ...(item.sourceHash === undefined ? {} : { sourceHash: item.sourceHash }),
          ...(item.sourceOrigin === undefined ? {} : { sourceOrigin: item.sourceOrigin }),
          ...(item.sourcePointer === undefined ? {} : { sourcePointer: item.sourcePointer }),
          ...(item.sourceUnit === undefined ? {} : { sourceUnit: item.sourceUnit }),
          ...(item.selectionRule === undefined ? {} : { selectionRule: item.selectionRule }),
          ...(item.shippedSibling === undefined
            ? {}
            : { shippedSibling: item.shippedSibling }),
          ...(transforms === undefined || transforms.length === 0 ? {} : { transforms }),
          ...(item.version === undefined ? {} : { version: item.version }),
          ...(item.targetState === undefined ? {} : { targetState: item.targetState }),
          ...(item.validation === undefined ? {} : { validation: item.validation }),
        },
      });
    }
  }
  return matches;
}

function readGeneratedFileModes(
  value: unknown,
  _files: readonly string[],
  outputRoot: string
): Readonly<Record<string, "0644" | "0755">> | undefined {
  if (!isJsonRecord(value)) return undefined;
  const modes: Record<string, "0644" | "0755"> = {};
  for (const [file, mode] of Object.entries(value)) {
    if (mode !== "0644" && mode !== "0755") return undefined;
    modes[joinOutputRoot(outputRoot, file)] = mode;
  }
  return modes;
}

function joinOutputRoot(outputRoot: string, file: string): string {
  if (outputRoot === "." || outputRoot === "") return file;
  return `${outputRoot}/${file}`;
}

function lockPathForEntry(entry: GeneratedEntry | undefined): string | undefined {
  if (entry === undefined) return undefined;
  return joinOutputRoot(entry.outputRoot, "skillset.lock");
}

/** One generated skill's body, rendered as if its source had `body`. */
async function renderSkillWithBody(
  graph: BuildGraph,
  sourcePath: string,
  body: string,
  generatedPath: string,
  options: SkillsetOptions
): Promise<string | undefined> {
  const withBody = <Skill extends SourceSkill>(skill: Skill): Skill =>
    skill.sourcePath === sourcePath ? { ...skill, body } : skill;
  const edited: BuildGraph = {
    ...graph,
    plugins: graph.plugins.map((plugin) => ({ ...plugin, skills: plugin.skills.map(withBody) })),
    standaloneSkills: graph.standaloneSkills.map(withBody),
  };
  const rendered = scopedRenderedFiles(edited, await renderBuildGraph(edited, undefined, options.scopes), options.scopes);
  const file = rendered.find((candidate) => candidate.path === generatedPath);
  return file === undefined ? undefined : parseMarkdown(textDecoder.decode(file.content), generatedPath).body;
}

function replaceLiteralSource(source: string, body: string): string {
  return withLineEndings(`${trimBlankEdges(body)}\n`, source);
}

/** Replace an authored body, or `undefined` when the file would no longer read back as that body. */
function replaceSourceBody(source: string, sourcePath: string, body: string): string | undefined {
  const next = updateMarkdownSourceDocument(source, sourcePath, (current) => ({ ...current, body }));
  if (next === source) return next;
  const before = parseMarkdown(source, sourcePath);
  let after: ReturnType<typeof parseMarkdown>;
  try {
    after = parseMarkdown(next, sourcePath);
  } catch {
    return undefined;
  }
  return JSON.stringify(after.frontmatter) === JSON.stringify(before.frontmatter) &&
    trimBlankEdges(after.body) === trimBlankEdges(body)
    ? next
    : undefined;
}

function refusedSourceSuggestion(
  generatedPath: string,
  entries: readonly GeneratedEntry[],
  message: string,
  nextSteps: readonly string[],
  sourcePath?: string
): SourceSuggestionReport {
  const lockPath = lockPathForEntry(entries[0]);
  return {
    entries,
    generatedPath,
    ...(lockPath === undefined ? {} : { lockPath }),
    message,
    nextSteps,
    ...(sourcePath === undefined ? {} : { sourcePath }),
    status: "refused",
    wouldWrite: false,
    wrote: false,
  };
}

function explainSourceKind(graph: BuildGraph, target: string): ExplainKind {
  if (graph.rules.some((rule) => relative(graph.rootPath, rule.sourcePath) === target)) {
    return "source-rule";
  }
  if (graph.projectIslands.some((island) => relative(graph.rootPath, island.sourcePath) === target)) {
    return "source-island";
  }
  if (graph.projectAgents.some((agent) => relative(graph.rootPath, agent.sourcePath) === target)) {
    return "source-project-agent";
  }
  if (target.endsWith("/SKILL.md") || target.endsWith(SKILL_FILE)) return "source-skill";
  return "source-plugin";
}

function sourceNotes(graph: BuildGraph, target: string): readonly string[] {
  const agent = graph.projectAgents.find((candidate) => relative(graph.rootPath, candidate.sourcePath) === target);
  if (agent !== undefined) {
    const targets = targetNames()
      .filter((name) => agent.targets[name].enabled)
      .join(", ");
    return [`Project-scoped portable agent. Enabled targets: ${targets.length > 0 ? targets : "none"}.`];
  }

  const island = graph.projectIslands.find((candidate) => relative(graph.rootPath, candidate.sourcePath) === target);
  if (island !== undefined) {
    return [
      `Provider source for ${island.target}${island.plugin === undefined ? "" : ` plugin ${island.plugin}`}.`,
    ];
  }

  const skill = discoveredSkills(graph).find(
    (candidate) => normalizeSourcePath(graph, candidate.sourcePath) === target
  );
  if (skill === undefined) return [];

  const targets = targetNames()
    .filter((name) => skill.targets[name].enabled)
    .join(", ");
  const notes = [
    `Status: ${skill.status ?? "live"}${skill.draftOrigin === undefined ? "" : ` (${skill.draftOrigin})`}.`,
  ];
  const pluginId = graph.plugins.find((plugin) =>
    (plugin.discoveredSkills ?? plugin.skills).some(
      (candidate) => candidate.sourcePath === skill.sourcePath
    )
  )?.id;
  if (pluginId !== undefined) {
    notes.push(...providerFrontmatterNotes(graph, target));
    const decision = graph.pluginPlan?.internalUse.decisions.find(
      (candidate) =>
        candidate.pluginId === pluginId &&
        candidate.skillId === skill.id &&
        candidate.status === (skill.status ?? "live")
    );
    if (decision !== undefined) {
      const internalUse = effectiveInternalUseDecision(graph, decision);
      notes.push(
        `Internal use: ${internalUse.selected ? "selected" : "excluded"} by ${internalUse.rule}.`
      );
    }
  }
  if ((skill.groupPath?.length ?? 0) > 0) {
    notes.push(`Group: ${skill.groupPath?.join("/")}.`);
  }
  notes.push(`Enabled targets: ${targets.length > 0 ? targets : "none"}.`);
  if (skill.resources.length > 0) {
    notes.push(`Declared resources: ${skill.resources.map((resource) => resource.from).join(", ")}.`);
  }
  return notes;
}

function providerFrontmatterNotes(graph: BuildGraph, sourcePath: string): readonly string[] {
  const skill = graph.plugins.flatMap((plugin) => plugin.discoveredSkills ?? plugin.skills).find(
    (candidate) => normalizeSourcePath(graph, candidate.sourcePath) === sourcePath
  );
  if (skill === undefined) return [];
  const providers = targetNames().filter((name) =>
    skill.targets[name].enabled &&
    isJsonRecord(skill.targets[name].options.frontmatter) &&
    Object.keys(skill.targets[name].options.frontmatter).length > 0
  );
  return providers.length === 0 ? [] : [
    `Provider-only frontmatter (${providers.join(", ")}) is preserved when compatible, but recognition of additional keys by each consumer is unverified.`,
  ];
}

function featureCapabilitiesForPath(
  graph: BuildGraph,
  target: string,
  items: readonly LockItemMatch[],
  outcomes: readonly SkillsetRenderResult[]
): readonly FeatureCapability[] {
  const featureIds = new Set<string>();
  for (const item of items) {
    if (item.entry.feature !== undefined) featureIds.add(item.entry.feature);
  }
  for (const outcome of outcomes) {
    featureIds.add(outcome.featureId);
  }
  for (const featureId of inferredFeatureIdsForSourcePath(graph, target)) {
    featureIds.add(featureId);
  }
  return [...featureIds]
    .map((featureId) => getSkillsetFeature(featureId))
    .filter((feature): feature is SkillsetFeatureEntry => feature !== undefined)
    .map(featureCapability)
    .sort((left, right) => compareStrings(left.id, right.id));
}

function inferredFeatureIdsForSourcePath(graph: BuildGraph, target: string): readonly string[] {
  const featureIds: string[] = [];
  if (graph.rules.some((rule) => relative(graph.rootPath, rule.sourcePath) === target)) {
    featureIds.push("project-instructions");
  }
  if (graph.projectAgents.some((agent) => relative(graph.rootPath, agent.sourcePath) === target)) {
    featureIds.push("project-agents");
  }
  if (graph.projectIslands.some((island) => pathMatchesSource(graph, target, island.sourcePath))) {
    featureIds.push("target-native-islands");
  }

  for (const skill of discoveredStandaloneSkills(graph)) {
    if (!pathMatchesSource(graph, target, skill.sourcePath)) continue;
    featureIds.push("standalone-skills");
    if (skill.resources.length > 0) featureIds.push("resources");
  }

  for (const plugin of graph.plugins) {
    if (pathMatchesSource(graph, target, plugin.configPath)) {
      featureIds.push("plugin-manifests");
    }
    for (const skill of plugin.discoveredSkills ?? plugin.skills) {
      if (!pathMatchesSource(graph, target, skill.sourcePath)) continue;
      featureIds.push("plugin-skills");
      if (skill.resources.length > 0) featureIds.push("resources");
    }
  }

  return featureIds;
}

function sourceSkillForPath(
  graph: BuildGraph,
  target: string
): SourceSkillInspection | undefined {
  return sourceSkillInventory(graph).find((skill) => skill.sourcePath === target);
}

function sourceSkillInventory(graph: BuildGraph): readonly SourceSkillInspection[] {
  const pluginBySourcePath = new Map<string, string>();
  for (const plugin of graph.plugins) {
    for (const skill of plugin.discoveredSkills ?? plugin.skills) {
      pluginBySourcePath.set(skill.sourcePath, plugin.id);
    }
  }
  return discoveredSkills(graph)
    .map((skill) => {
      const container = pluginBySourcePath.get(skill.sourcePath) ?? "workspace";
      const decision =
        container === "workspace"
          ? undefined
          : graph.pluginPlan?.internalUse.decisions.find(
              (candidate) =>
                candidate.pluginId === container &&
                candidate.skillId === skill.id &&
                candidate.status === (skill.status ?? "live")
            );
      return {
        container,
        ...(skill.draftOrigin === undefined
          ? {}
          : { draftOrigin: skill.draftOrigin }),
        groupPath: skill.groupPath ?? [],
        id: skill.id,
        ...(decision === undefined
          ? {}
          : {
              internalUse: effectiveInternalUseDecision(graph, decision),
            }),
        sourcePath: normalizeSourcePath(graph, skill.sourcePath),
        status: skill.status ?? "live",
      };
    })
    .sort((left, right) => compareStrings(left.sourcePath, right.sourcePath));
}

function effectiveInternalUseDecision(
  graph: BuildGraph,
  decision: InternalUseDecision
): NonNullable<SourceSkillInspection["internalUse"]> {
  if (decision.status === "live" && decision.selected) {
    const emitted = graph.pluginPlan?.internalUse.skills.some(
      (skill) => skill.pluginId === decision.pluginId && skill.skillId === decision.skillId
    );
    const draftPolicy = graph.root.plugins.internalUse.drafts[decision.pluginId];
    if (!emitted && (draftPolicy === "only" || draftPolicy === "override")) {
      return {
        rule: `plugins.internal_use.drafts.${decision.pluginId}: ${draftPolicy}`,
        selected: false,
      };
    }
  }
  return { rule: decision.rule, selected: decision.selected };
}

function discoveredSkills(graph: BuildGraph): readonly SourceSkill[] {
  return graph.discoveredSkills ?? [
    ...graph.plugins.flatMap((plugin) => plugin.skills),
    ...graph.standaloneSkills,
  ];
}

function discoveredStandaloneSkills(graph: BuildGraph): readonly SourceSkill[] {
  const pluginPaths = new Set(
    graph.plugins.flatMap((plugin) =>
      (plugin.discoveredSkills ?? plugin.skills).map((skill) => skill.sourcePath)
    )
  );
  return discoveredSkills(graph).filter((skill) => !pluginPaths.has(skill.sourcePath));
}

function normalizeSourcePath(graph: BuildGraph, sourcePath: string): string {
  return relative(graph.rootPath, sourcePath).replaceAll("\\", "/");
}

function pathMatchesSource(graph: BuildGraph, target: string, sourcePath: string): boolean {
  const relativePath = relative(graph.rootPath, sourcePath).replaceAll("\\", "/");
  return target === relativePath || target.startsWith(`${relativePath}/`);
}

function featureCapability(feature: SkillsetFeatureEntry): FeatureCapability {
  return {
    docs: feature.docs,
    id: feature.id,
    status: feature.status,
    targetSupport: targetRecord((target) => supportCapability(feature.targetSupport[target])),
    title: feature.title,
  };
}

function supportCapability(support: SkillsetTargetSupport): FeatureSupportCapability {
  return {
    ...(support.note === undefined ? {} : { note: support.note }),
    ...(support.reason === undefined ? {} : { reason: support.reason }),
    status: support.status,
  };
}

function countBy(values: readonly string[]): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const value of [...values].sort(compareStrings)) {
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

function normalizeRepoPath(rootPath: string, inputPath: string): string {
  const absolute = resolve(rootPath, inputPath);
  return relative(rootPath, absolute).replaceAll("\\", "/");
}
