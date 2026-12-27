import path from "node:path";

import { transitiveReaders } from "@skillset/lint";
import { CODEX_SKILL_SIDECAR_FILE } from "@skillset/provider-evidence";
import { SOURCE_LICENSE_NONE } from "@skillset/schema";
import type {
  LintArtifact,
  LintFact,
  LintFactSet,
  LintObservation,
  LintReferenceEdge,
  LintUnitSource,
} from "@skillset/schema";

import { collectLockItems } from "./authoring";
import { readString } from "./config";
import { markdownHeadings } from "./markdown-headings";
import { compareStrings, isPathInside, logicalDiagnosticPath } from "./path";
import type { PreprocessReferenceObservation } from "./preprocess";
import { renderBuildGraph } from "./render";
import { planRuleInstructionProjections } from "./render-rules";
import { collectFiles } from "./render-support";
import { hasWildcardRuleScope } from "./rule-scope-expansion";
import {
  selectorForPluginSkill,
  selectorForProjectAgent,
  selectorForRule,
  selectorForStandaloneSkill,
  selectorForTargetNativeIsland,
} from "./source-unit-selector";
import { targetDescriptor, targetNames } from "./targets";
import { loadSkillsetTestDeclarationsFromGraph, type SkillsetTestDeclaration } from "./test-declaration";
import type { BuildGraph, JsonRecord, RenderedFile, SourcePlugin, SourceRule, SourceSkill, TargetName } from "./types";
import { readFile, realpath } from "./workspace-fs";
import { isJsonRecord, parseMarkdown, parseYamlRecord } from "./yaml";

export const WORKSPACE_UNIT = "workspace";

export interface SkillUnit {
  readonly plugin?: SourcePlugin;
  readonly skill: SourceSkill;
  readonly unit: LintUnitSource;
}

export interface RuleUnit {
  readonly rule: SourceRule;
  readonly unit: LintUnitSource;
}

interface Inventory {
  /** Units that lint rules do not measure but that read shared files. */
  readonly others: readonly { readonly sourcePath: string; readonly unit: LintUnitSource }[];
  readonly plugins: readonly { readonly plugin: SourcePlugin; readonly unit: LintUnitSource }[];
  readonly rules: readonly RuleUnit[];
  readonly skills: readonly SkillUnit[];
  readonly workspace: LintUnitSource;
}

/** A rendered file together with the units it was rendered from. */
export interface RenderedArtifact<Unit> {
  readonly artifact: LintArtifact;
  readonly body: string;
  readonly files: ReadonlySet<string>;
  /** One-based line of the rendered file where `body` starts. */
  readonly firstBodyLine: number;
  readonly frontmatter: JsonRecord;
  /** A copy of a plugin skill for this workspace's own use, outside the package. */
  readonly projectUse: boolean;
  readonly units: readonly Unit[];
}

export interface RenderedWorkspace {
  readonly files: ReadonlyMap<string, RenderedFile>;
  readonly rules: readonly RenderedArtifact<RuleUnit>[];
  readonly skills: readonly RenderedArtifact<SkillUnit>[];
}

interface RecordedReference {
  readonly owner: string;
  readonly reference: PreprocessReferenceObservation;
}

/**
 * Observe the facts lint rules read. Source facts come from the resolved graph;
 * rendered facts and references come from one ordinary render. They describe
 * what renders, which a build can still refuse by policy. A failed render makes
 * rendered facts unavailable and leaves source facts in place.
 */
export async function collectLintFacts(graph: BuildGraph): Promise<LintFactSet> {
  return (await observeWorkspace(graph)).facts;
}

/** The facts together with the one render they came from. */
export interface WorkspaceObservation {
  readonly facts: LintFactSet;
  /** The rendered files, matched to the units they come from. */
  readonly described: LintObservation<RenderedWorkspace>;
  readonly render:
    | { readonly error: unknown; readonly reason: string; readonly state: "unavailable" }
    | { readonly state: "observed"; readonly value: readonly RenderedFile[] };
}

/** `collectLintFacts` for a caller that also checks the rendered files. */
export async function observeWorkspace(graph: BuildGraph): Promise<WorkspaceObservation> {
  const inventory = listUnits(graph);
  const recorded: RecordedReference[] = [];
  let output: WorkspaceObservation["render"];
  try {
    output = observed(await renderBuildGraph({
      ...graph,
      recordReference: (owner, reference) => recorded.push({ owner, reference }),
    }));
  } catch (error) {
    output = { error, reason: errorMessage(error), state: "unavailable" };
  }
  const rendered: LintObservation<RenderedWorkspace> = output.state === "observed"
    ? observed(await describeRender(graph, inventory, output.value))
    : { reason: output.reason, state: "unavailable" };
  const references: LintFactSet["references"] = {
    edges: await referenceEdges(graph, inventory, recorded, rendered),
    ...(rendered.state === "unavailable" ? { unavailable: rendered.reason } : {}),
  };
  const facts: LintFactSet = {
    facts: [
      ...(await sourceFacts(graph, inventory)),
      ...(await activationProbeFacts(graph, inventory, rendered)),
      ...renderedFacts(graph, inventory, rendered),
      ...sharedReaderFacts(inventory, references),
    ],
    references,
    units: [
      inventory.workspace,
      ...inventory.plugins.map(({ unit }) => unit),
      ...inventory.skills.map(({ unit }) => unit),
      ...inventory.rules.map(({ unit }) => unit),
      ...inventory.others.map(({ unit }) => unit),
    ],
  };
  return { described: rendered, facts, render: output };
}

function listUnits(graph: BuildGraph): Inventory {
  const skillUnit = (skill: SourceSkill, selector: string, plugin?: SourcePlugin): SkillUnit => {
    const draft = skill.status === "draft";
    return {
      ...(plugin === undefined ? {} : { plugin }),
      skill,
      unit: {
        draft,
        id: draft ? `${selector}#draft` : selector,
        kind: "skill",
        path: logicalDiagnosticPath(graph.rootPath, skill.sourcePath),
        ...(plugin === undefined ? {} : { plugin: pluginUnitId(plugin) }),
      },
    };
  };
  const pluginSkills = graph.plugins.flatMap((plugin) =>
    (plugin.discoveredSkills ?? plugin.skills).map((skill) =>
      skillUnit(skill, selectorForPluginSkill(plugin.id, skill.id), plugin)
    )
  );
  const pluginSkillPaths = new Set(pluginSkills.map(({ skill }) => skill.sourcePath));
  const standaloneSkills = (graph.discoveredSkills ?? graph.standaloneSkills)
    .filter((skill) => !pluginSkillPaths.has(skill.sourcePath))
    .map((skill) => skillUnit(skill, selectorForStandaloneSkill(skill.id)));
  return {
    others: [
      ...graph.projectAgents.map(({ name, sourcePath }) => ({
        sourcePath,
        unit: {
          draft: false,
          id: selectorForProjectAgent(name),
          kind: "agent" as const,
          path: logicalDiagnosticPath(graph.rootPath, sourcePath),
        },
      })),
      ...graph.projectIslands.map(({ plugin, relativePath, sourcePath, target }) => ({
        sourcePath,
        unit: {
          draft: false,
          id: selectorForTargetNativeIsland(target, plugin === undefined ? "project" : `plugin:${plugin}`, relativePath),
          kind: "island" as const,
          path: logicalDiagnosticPath(graph.rootPath, sourcePath),
          ...(plugin === undefined ? {} : { plugin: `plugin:${plugin}` }),
        },
      })),
    ],
    plugins: graph.plugins.map((plugin) => ({
      plugin,
      unit: {
        draft: false,
        id: pluginUnitId(plugin),
        kind: "plugin",
        path: logicalDiagnosticPath(graph.rootPath, plugin.configPath),
      },
    })),
    rules: graph.rules.map((rule) => ({
      rule,
      unit: {
        draft: false,
        id: selectorForRule(rule.id),
        kind: "rule",
        path: logicalDiagnosticPath(graph.rootPath, rule.sourcePath),
      },
    })),
    skills: [...standaloneSkills, ...pluginSkills],
    workspace: {
      draft: false,
      id: WORKSPACE_UNIT,
      kind: "workspace",
      path: logicalDiagnosticPath(graph.rootPath, graph.rootConfigPath),
    },
  };
}

async function sourceFacts(graph: BuildGraph, { plugins, rules, skills, workspace }: Inventory): Promise<LintFact[]> {
  const live = skills.filter(({ unit }) => !unit.draft);
  const from = ({ id, path: source }: LintUnitSource) =>
    ({ owners: [id], phase: "source", sources: [source] }) as const;
  // A heading's line is its line in the authored file, which only the file itself gives.
  const authored = new Map(await Promise.all(skills.map(async ({ skill }) =>
    [skill, await readFile(skill.sourcePath, "utf8")] as const
  )));
  return [
    { ...from(workspace), id: "workspace/pluginCount", observation: observed(plugins.length) },
    { ...from(workspace), id: "workspace/skillCount", observation: observed(live.length) },
    ...plugins.map(({ unit }): LintFact => ({
      ...from(unit),
      id: "plugin/skillCount",
      observation: observed(live.filter((skill) => skill.unit.plugin === unit.id).length),
    })),
    ...skills.flatMap(({ skill, unit }): LintFact[] => {
      const evals = skill.evalDeclaration;
      const lines = skill.bodySourceLines;
      const headings = markdownHeadings(skill.body, lines === undefined ? firstBodyLine(authored.get(skill) ?? skill.body, skill.body) : 1);
      return [
        ...textFacts(from(unit), skill.frontmatter, skill.body, declaredLicense(skill)),
        {
          ...from(unit),
          id: "skill/headings",
          // Where migration anchors were removed, the body's lines map to authored ones.
          observation: observed(lines === undefined ? headings : headings.map((heading) => ({ ...heading, line: lines[heading.line - 1] ?? heading.line }))),
        },
        {
          ...from(unit),
          id: "eval/caseCount",
          observation: evals === undefined
            ? absent("the skill declares no evals")
            : observed(evals.cases.length),
          sources: evals === undefined
            ? []
            : [logicalDiagnosticPath(graph.rootPath, path.join(path.dirname(skill.sourcePath), evals.relativePath))],
        },
      ];
    }),
    ...rules.flatMap(({ rule, unit }): LintFact[] => [
      { ...from(unit), id: "rules/bodyCharacters", observation: observed(countCharacters(rule.body)) },
      { ...from(unit), id: "rules/bodyLines", observation: observed(countLines(rule.body)) },
      {
        ...from(unit),
        id: "rules/scope",
        observation: rule.scopeDir === ""
          ? absent("the rule covers the whole workspace")
          : observed(rule.scopeDir),
      },
      {
        ...from(unit),
        id: "rules/expandedScopeCount",
        observation: hasWildcardRuleScope(rule)
          ? observed(rule.expandedScopes?.length ?? 0)
          : absent("the rule has no wildcard scope"),
      },
    ]),
  ];
}

/** The license a skill's own frontmatter declares, under `skillset` or beside it. An inherited one is not its own. */
function declaredLicense({ frontmatter, metadata }: SourceSkill): string | undefined {
  const setting = readString(metadata, "license");
  return setting === SOURCE_LICENSE_NONE ? undefined : setting ?? readString(frontmatter, "license");
}

/** Description, license and body facts read the same way from source and rendered text. */
function textFacts(
  shared: Pick<LintFact, "artifact" | "owners" | "sources"> & { readonly phase: "rendered" | "source" },
  frontmatter: JsonRecord,
  body: string,
  license: string | undefined
): LintFact[] {
  const text = readString(frontmatter, "description");
  const missing = absent("the skill has no description");
  return [
    { ...shared, id: "skill/description", observation: text === undefined ? missing : observed(text) },
    {
      ...shared,
      id: "skill/descriptionCharacters",
      observation: text === undefined ? missing : observed(countCharacters(text)),
    },
    { ...shared, id: "skill/license", observation: license === undefined ? absent("the skill declares no license") : observed(license) },
    { ...shared, id: "skill/bodyCharacters", observation: observed(countCharacters(body)) },
    { ...shared, id: "skill/bodyLines", observation: observed(countLines(body)) },
  ];
}

async function activationProbeFacts(
  graph: BuildGraph,
  { skills }: Inventory,
  rendered: LintObservation<RenderedWorkspace>
): Promise<LintFact[]> {
  let declarations: LintObservation<readonly SkillsetTestDeclaration[]>;
  try {
    const loaded = await loadSkillsetTestDeclarationsFromGraph(graph);
    declarations = loaded.length === 0
      ? absent("the workspace declares no tests")
      : observed(loaded);
  } catch (error) {
    declarations = { reason: errorMessage(error), state: "unavailable" };
  }
  return skills.map((entry): LintFact => {
    const shared = { id: "eval/activationProbeCount", owners: [entry.unit.id], phase: "source" } as const;
    if (entry.unit.draft) return { ...shared, observation: absent("activation probes do not reach drafts"), sources: [] };
    if (declarations.state !== "observed") return { ...shared, observation: declarations, sources: [] };
    const named = declarations.value
      .filter((declaration) => selectsSkill(declaration, entry))
      .flatMap(({ activationProbes, sourceFile }) =>
        activationProbes
          .filter(({ expect }) => expect.kind === "skill" && expect.name === entry.skill.id)
          .map(({ targets }) => ({ sourceFile, targets }))
      );
    // Which skill a named probe reaches depends on where each one renders.
    if (named.length > 0 && rendered.state !== "observed") return { ...shared, observation: rendered, sources: [] };
    const emitted = rendered.state === "observed" ? emittedTargets(rendered.value, entry) : new Set<TargetName>();
    const probes = named.filter(({ targets }) => targets.some((target) => emitted.has(target)));
    return {
      ...shared,
      observation: observed(probes.length),
      sources: [...new Set(probes.map(({ sourceFile }) => sourceFile))].sort(compareStrings),
    };
  });
}

/** Targets whose lock record says they read a rendered copy of the skill. */
function emittedTargets({ skills }: RenderedWorkspace, entry: SkillUnit): ReadonlySet<TargetName> {
  return new Set(
    skills
      .filter(({ units }) => units.includes(entry))
      .flatMap(({ artifact }) => artifact.consumers)
      .flatMap((consumer) => consumer.phase === "delta" ? [consumer.target] : [])
  );
}

/** Probes name a skill by its id alone, so the test's source selection decides whose it is. */
function selectsSkill({ selection }: SkillsetTestDeclaration, { plugin, skill }: SkillUnit): boolean {
  if (!selection.filterSource) return true;
  return plugin === undefined
    ? selection.primarySkills.includes(skill.id)
    : selection.plugins.includes(plugin.id) ||
        selection.pluginSkills.some(({ pluginId, skillId }) => pluginId === plugin.id && skillId === skill.id);
}

async function describeRender(
  graph: BuildGraph,
  inventory: Inventory,
  rendered: readonly RenderedFile[]
): Promise<RenderedWorkspace> {
  const files = new Map(rendered.map((file) => [file.path, file]));
  const skillsByPath = new Map(inventory.skills.map((entry) => [entry.unit.path, entry]));
  const rulesByPath = new Map(inventory.rules.map((entry) => [entry.unit.path, entry]));
  // One AGENTS.md can hold several rules, and its lock item names only one source.
  const composed = new Map(
    (await planRuleInstructionProjections(graph)).map(({ destination, rules }) => [
      destination,
      rules.map((rule) => logicalDiagnosticPath(graph.rootPath, rule.sourcePath)),
    ])
  );
  const skills: RenderedArtifact<SkillUnit>[] = [];
  const rules: RenderedArtifact<RuleUnit>[] = [];
  // A skill can ship another workspace's lock as an example; only this render's locks describe it.
  const items = collectLockItems(rendered);
  for (const { entry, outputPath, sourcePath } of items) {
    const isSkill = entry.kind === "plugin-skill" || entry.kind === "standalone-skill";
    if (!isSkill && entry.kind !== "rule") continue;
    // A Codex sidecar can have its own lock item; its file belongs to the skill beside it.
    if (isSkill && path.posix.basename(outputPath) !== "SKILL.md") continue;
    const file = files.get(outputPath);
    if (file === undefined) throw new Error(`skillset: rendered ${outputPath} is recorded but was not produced`);
    const content = new TextDecoder().decode(file.content);
    const { body, frontmatter } = parseMarkdown(content, outputPath);
    const directory = path.posix.dirname(outputPath);
    const shared = {
      body,
      firstBodyLine: firstBodyLine(content, body),
      files: new Set(
        items
          .filter((item) => item.sourcePath === sourcePath)
          .flatMap((item) => item.entry.files ?? [])
          .filter((item) => isPathInside(directory, item))
      ),
      frontmatter,
      projectUse: entry.role === "project-use",
    };
    const artifact = (targets: readonly TargetName[]): LintArtifact => ({
      consumers: entry.consumers ?? targets.map((target) => ({ phase: "delta", target })),
      path: outputPath,
    });
    if (isSkill) {
      const owner = skillsByPath.get(sourcePath);
      if (owner === undefined) throw new Error(`skillset: rendered ${outputPath} has no source skill ${sourcePath}`);
      skills.push({
        ...shared,
        artifact: artifact(targetNames().filter((target) => graph.root.outputs.skills[target] === entry.outputRoot)),
        units: [owner],
      });
    } else {
      const sources = composed.get(outputPath) ?? [sourcePath];
      rules.push({
        ...shared,
        artifact: artifact(targetNames().filter((target) =>
          // A target's own lock names it; the root lock is shared, so its rules are told apart by directory.
          entry.target === "workspace" ? isPathInside(ruleRoot(graph, target), outputPath) : target === entry.target
        )),
        units: [...new Set(sources)].flatMap((source) => rulesByPath.get(source) ?? []),
      });
    }
  }
  return { files, rules, skills };
}

function renderedFacts(
  graph: BuildGraph,
  { plugins, rules, skills, workspace }: Inventory,
  rendered: LintObservation<RenderedWorkspace>
): LintFact[] {
  const measure = (read: (value: RenderedWorkspace) => number): LintObservation<number> =>
    rendered.state === "observed" ? observed(read(rendered.value)) : rendered;
  const missing = (reason: string): LintObservation<never> =>
    rendered.state === "observed" ? absent(reason) : rendered;
  const output = rendered.state === "observed" ? rendered.value : { files: new Map(), rules: [], skills: [] };
  const from = ({ id, path: source }: LintUnitSource) =>
    ({ owners: [id], phase: "rendered", sources: [source] }) as const;
  const fromArtifact = <Unit extends { readonly unit: LintUnitSource }>({ artifact, units }: RenderedArtifact<Unit>) => ({
    artifact,
    owners: units.map(({ unit }) => unit.id),
    phase: "rendered" as const,
    sources: units.map(({ unit }) => unit.path),
  });
  const withoutArtifact = <Unit extends { readonly unit: LintUnitSource }>(
    units: readonly Unit[],
    artifacts: readonly RenderedArtifact<Unit>[]
  ) => {
    const emitted = new Set(artifacts.flatMap((artifact) => artifact.units));
    return units.filter((unit) => !emitted.has(unit));
  };
  return [
    { ...from(workspace), id: "workspace/fileCount", observation: measure(({ files }) => files.size) },
    ...plugins.flatMap(({ plugin, unit }) =>
      targetNames()
        .filter((target) => plugin.targets[target].enabled)
        .map((target): LintFact => ({
          ...from(unit),
          id: "plugin/discoveryCharacters",
          observation: measure((value) => discoveryCharacters(value, unit.id, target)),
          target,
        }))
    ),
    ...output.skills.flatMap((item): LintFact[] => [
      ...textFacts(fromArtifact(item), item.frontmatter, item.body, readString(item.frontmatter, "license")),
      { ...fromArtifact(item), id: "skill/fileCount", observation: observed(item.files.size) },
      { ...fromArtifact(item), id: "skill/headings", observation: observed(markdownHeadings(item.body, item.firstBodyLine)) },
      ...discoveryTargets(item).map((target): LintFact => ({
        ...fromArtifact(item),
        id: "skill/discoveryCharacters",
        observation: isExplicitOnly(item, output.files, target)
          ? absent("only a person can invoke the skill")
          : observed(descriptionCharacters(item)),
        target,
      })),
    ]),
    ...withoutArtifact(skills, output.skills).flatMap(({ unit }): LintFact[] => {
      const observation = missing("no enabled destination renders the skill");
      return [
        { ...from(unit), id: "skill/description", observation },
        { ...from(unit), id: "skill/descriptionCharacters", observation },
        { ...from(unit), id: "skill/bodyCharacters", observation },
        { ...from(unit), id: "skill/bodyLines", observation },
        { ...from(unit), id: "skill/discoveryCharacters", observation },
        { ...from(unit), id: "skill/fileCount", observation },
        { ...from(unit), id: "skill/headings", observation },
        { ...from(unit), id: "skill/license", observation },
      ];
    }),
    ...output.rules.flatMap((item): LintFact[] => [
      { ...fromArtifact(item), id: "rules/bodyCharacters", observation: observed(countCharacters(item.body)) },
      { ...fromArtifact(item), id: "rules/bodyLines", observation: observed(countLines(item.body)) },
    ]),
    ...withoutArtifact(rules, output.rules).flatMap(({ unit }): LintFact[] => {
      const observation = missing("no enabled destination renders the rule");
      return [
        { ...from(unit), id: "rules/bodyCharacters", observation },
        { ...from(unit), id: "rules/bodyLines", observation },
      ];
    }),
  ];
}

/** How many live units read each referenced file. The edges stop where a failed render stopped, so they prove no count. */
function sharedReaderFacts({ skills, workspace }: Inventory, references: LintFactSet["references"]): LintFact[] {
  const shared = { id: "workspace/sharedReaderCount", owners: [workspace.id], phase: "rendered" } as const;
  if (references.unavailable !== undefined) {
    return [{ ...shared, observation: { reason: references.unavailable, state: "unavailable" }, sources: [] }];
  }
  const drafts = new Set(skills.flatMap(({ unit }) => unit.draft ? [unit.id] : []));
  const edges = references.edges.filter(({ owner }) => !drafts.has(owner));
  const files = [...new Set(edges.flatMap(({ to }) => "path" in to ? [to.path] : []))].sort(compareStrings);
  if (files.length === 0) return [{ ...shared, observation: absent("no live unit references a file"), sources: [] }];
  return files.map((file): LintFact => {
    const readers = transitiveReaders({ edges }, file);
    return { ...shared, observation: readers.state === "observed" ? observed(readers.value.length) : readers, sources: [file] };
  });
}

/** Targets that list a live skill's package or standalone file, not a copy for this workspace. */
function discoveryTargets({ artifact, projectUse, units }: RenderedArtifact<SkillUnit>): readonly TargetName[] {
  if (projectUse || units.every(({ unit }) => unit.draft)) return [];
  return artifact.consumers.flatMap((consumer) => consumer.phase === "delta" ? [consumer.target] : []);
}

function descriptionCharacters({ frontmatter }: RenderedArtifact<SkillUnit>): number {
  return countCharacters(readString(frontmatter, "description") ?? "");
}

/** Descriptions `target` loads up front; skills only a person can invoke cost nothing. */
function discoveryCharacters({ files, skills }: RenderedWorkspace, plugin: string, target: TargetName): number {
  return skills
    .filter((item) =>
      item.units.some(({ unit }) => unit.plugin === plugin) &&
      discoveryTargets(item).includes(target) &&
      !isExplicitOnly(item, files, target)
    )
    .reduce((total, item) => total + descriptionCharacters(item), 0);
}

/** Whether only a person can invoke the skill on a target. */
export function isExplicitOnly(
  { artifact, frontmatter }: RenderedArtifact<SkillUnit>,
  files: ReadonlyMap<string, RenderedFile>,
  target: TargetName
): boolean {
  switch (target) {
    case "claude":
    case "cursor":
      return frontmatter["disable-model-invocation"] === true;
    case "codex": {
      const sidecar = files.get(path.posix.join(path.posix.dirname(artifact.path), CODEX_SKILL_SIDECAR_FILE));
      if (sidecar === undefined) return false;
      const { policy } = parseYamlRecord(new TextDecoder().decode(sidecar.content), sidecar.path);
      return isJsonRecord(policy) && policy.allow_implicit_invocation === false;
    }
  }
}

async function referenceEdges(
  graph: BuildGraph,
  { others, plugins, rules, skills }: Inventory,
  recorded: readonly RecordedReference[],
  rendered: LintObservation<RenderedWorkspace>
): Promise<LintReferenceEdge[]> {
  const rootPath = await realpath(graph.rootPath);
  const owners = new Map<string, { readonly home?: string; readonly unit: LintUnitSource }>([
    ...skills.map(({ skill, unit }) => [skill.sourcePath, { home: path.dirname(skill.sourcePath), unit }] as const),
    ...plugins.map(({ plugin, unit }) => [plugin.configPath, { home: plugin.path, unit }] as const),
    ...rules.map(({ rule, unit }) => [rule.sourcePath, { unit }] as const),
    ...others.map(({ sourcePath, unit }) => [sourcePath, { unit }] as const),
  ]);
  const texts = new Map<string, Promise<string>>();
  const readText = (file: string) => {
    const text = texts.get(file) ?? readFile(file, "utf8").then(maskEscapedTokens);
    texts.set(file, text);
    return text;
  };
  const edges = new Map<string, LintReferenceEdge>();
  // Several destinations can render one source; each reference is still one edge.
  const add = (edge: LintReferenceEdge) => edges.set(JSON.stringify(edge), edge);

  for (const { owner, reference } of recorded) {
    const entry = owners.get(owner);
    if (entry === undefined) throw new Error(`skillset: recorded a reference for unknown source ${owner}`);
    const { home, unit } = entry;
    const files = await Promise.all(reference.chain.map((file) => realpath(file)));
    const holder = files.at(-1) ?? owner;
    const chain = files.map((file) => logicalDiagnosticPath(rootPath, file));
    // Files beside SKILL.md belong to the skill, and package files to the
    // plugin. A shared or declared file does not, though the compiler starts a
    // new path there.
    if (home !== undefined && !ownsFile(await realpath(home), files[0] ?? owner, unit.kind)) chain.unshift(unit.path);
    const position = tokenPosition(await readText(holder), reference);
    const inlined = reference.kind === "inline" && "path" in reference.to
      ? await readText(reference.to.path)
      : undefined;
    add({
      chain,
      ...(inlined === undefined ? {} : { characters: countCharacters(inlined), lines: countLines(inlined) }),
      kind: reference.kind,
      owner: unit.id,
      ...(position === undefined ? {} : { position }),
      specifier: reference.specifier,
      to: "path" in reference.to ? { path: logicalDiagnosticPath(rootPath, reference.to.path) } : reference.to,
    });
  }

  // Declarations count only for skills that render; one nothing renders reads nothing.
  const renderedSkills = rendered.state === "observed" ? rendered.value.skills : [];
  for (const { skill, unit } of new Set(renderedSkills.flatMap(({ units }) => units))) {
    for (const resource of skill.resources) {
      const files = resource.kind === "file" ? [resource.sourcePath] : await collectFiles(resource.sourcePath);
      for (const file of files) {
        add({
          chain: [unit.path],
          kind: "resource",
          owner: unit.id,
          specifier: resource.from,
          to: { path: logicalDiagnosticPath(rootPath, await realpath(file)) },
        });
      }
    }
  }
  return [...edges].sort(([left], [right]) => compareStrings(left, right)).map(([, edge]) => edge);
}

function ownsFile(home: string, file: string, kind: LintUnitSource["kind"]): boolean {
  return isPathInside(home, file) && !(kind === "plugin" && isPathInside(path.join(home, "shared"), file));
}

/** Hide `{{{…}}}` escapes, which show a token without using it, and read line ends as the compiler does. */
function maskEscapedTokens(text: string): string {
  return text
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(/\{\{\{[^{}]+\}\}\}/gu, (token) => token.replaceAll(/[^\n]/gu, " "));
}

function tokenPosition(
  text: string,
  { isFragment, token, tokensAfter }: PreprocessReferenceObservation
): LintReferenceEdge["position"] {
  // Text after a fragment, such as an agent prompt or a hook command, can repeat its token.
  if (isFragment && text.indexOf(token) !== text.lastIndexOf(token)) return undefined;
  let offset = text.lastIndexOf(token);
  for (let skipped = 0; skipped < tokensAfter && offset >= 0; skipped += 1) {
    offset = offset === 0 ? -1 : text.lastIndexOf(token, offset - 1);
  }
  if (offset < 0) return undefined;
  const before = text.slice(0, offset).split("\n");
  return { column: countCharacters(before.at(-1) ?? "") + 1, line: before.length };
}

/** How every character count of a lint fact is made: by code point. */
export function countCharacters(text: string): number {
  return [...text].length;
}

/** The body ends its file, so the lines before it are the difference in length. */
function firstBodyLine(content: string, body: string): number {
  const lines = (text: string) => text.split(/\r\n|\n|\r/u).length;
  return lines(content) - lines(body) + 1;
}

/** How every line count of a lint fact is made. A trailing newline does not start another line. */
export function countLines(text: string): number {
  if (text === "") return 0;
  return text.replace(/\n$/u, "").split("\n").length;
}

function ruleRoot(graph: BuildGraph, target: TargetName): string {
  const projectRoot = readString(graph.root.targets[target].options, "projectRoot") ?? targetDescriptor(target).projectRoot;
  return path.posix.join(projectRoot, "rules");
}

function pluginUnitId(plugin: SourcePlugin): string {
  return `plugin:${plugin.id}`;
}

function observed<Value>(value: Value): { readonly state: "observed"; readonly value: Value } {
  return { state: "observed", value };
}

function absent(reason: string): { readonly reason: string; readonly state: "absent" } {
  return { reason, state: "absent" };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
