/* eslint-disable func-style, no-use-before-define -- Endpoint checks read in the order a person would make them. */
/* eslint-disable unicorn/import-style -- Named path helpers keep endpoint construction concise. */

import { lstat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { validateSlug } from "./path";
import { ENTRY_FILE, holdsFile, mappedFiles, type RefactorFile } from "./source-refactor-files";
import { SourceRefactorPlanError } from "./source-refactor-types";
import type { SourceRefactorKind } from "./source-refactor-types";
import {
  allSkills,
  assertNoSymlinkTraversal,
  assertSourceContained,
  display,
  existingContainedPath,
  futureContainedPath,
  pathExists,
  pluginForSkill,
} from "./source-rename-paths";
import {
  selectorForPluginSkill,
  selectorForStandaloneSkill,
} from "./source-unit-selector";
import type { BuildGraph, SourcePlugin, SourceSkill } from "./types";

const REFERENCES = "references";

/** Both ends of a fold or an extract, as absolute paths. */
export interface RefactorEndpoints {
  /** `references/<name>/` of the host, where the companions of a folded skill live. */
  readonly companionRoot: string;
  readonly files: readonly RefactorFile[];
  /** The skill that holds the playbook. */
  readonly host: SourceSkill;
  readonly hostPlugin?: SourcePlugin;
  readonly hostSelector: string;
  readonly operation: SourceRefactorKind;
  readonly playbookPath: string;
  /** The folded skill. Absent for an extract, whose skill does not exist yet. */
  readonly skill?: SourceSkill;
  readonly skillDir: string;
  readonly skillId: string;
  readonly skillPlugin?: SourcePlugin;
  readonly skillSelector: string;
}

export const skillSelector = (plugin: SourcePlugin | undefined, id: string): string =>
  plugin === undefined ? selectorForStandaloneSkill(id) : selectorForPluginSkill(plugin.id, id);

/**
 * `applied` when the source is gone and the destination is there, which is how
 * a written plan looks. A source directory that holds no file counts as gone:
 * a write moves files and removes the directories it empties, so a directory
 * that was empty before it is left behind.
 */
export async function refactorAlreadyApplied(
  rootPath: string,
  graph: BuildGraph,
  request: { readonly from: string; readonly operation: SourceRefactorKind; readonly to: string }
): Promise<boolean> {
  const fromPath = await futureContainedPath(rootPath, request.from, "from");
  const toPath = await futureContainedPath(rootPath, request.to, "to");
  if ((await holdsFile(fromPath)) || !(await pathExists(toPath))) return false;
  return request.operation === "fold"
    ? hostOfPlaybook(graph, toPath) !== undefined
    : liveSkillAt(graph, toPath) !== undefined;
}

export async function resolveRefactorEndpoints(
  rootPath: string,
  graph: BuildGraph,
  request: { readonly from: string; readonly operation: SourceRefactorKind; readonly to: string },
  generatedPaths: ReadonlySet<string>
): Promise<RefactorEndpoints> {
  const fromPath = await existingContainedPath(rootPath, request.from, "from");
  const toPath = await futureContainedPath(rootPath, request.to, "to");
  assertSourceContained(graph, fromPath, "from");
  assertSourceContained(graph, toPath, "to");
  await assertNoSymlinkTraversal(rootPath, fromPath, "from");
  await assertNoSymlinkTraversal(rootPath, toPath, "to");
  if (await pathExists(toPath)) {
    throw new SourceRefactorPlanError(`destination already exists: ${display(rootPath, toPath)}`);
  }
  return request.operation === "fold"
    ? foldEndpoints(rootPath, graph, fromPath, toPath, generatedPaths)
    : extractEndpoints(rootPath, graph, fromPath, toPath, generatedPaths);
}

async function foldEndpoints(
  rootPath: string,
  graph: BuildGraph,
  fromPath: string,
  toPath: string,
  generatedPaths: ReadonlySet<string>
): Promise<RefactorEndpoints> {
  const skill = liveSkillAt(graph, fromPath);
  if (skill === undefined) {
    throw new SourceRefactorPlanError(
      isDraftAt(graph, fromPath)
        ? `draft skill ${display(rootPath, fromPath)} must be promoted or discarded before it can be folded`
        : `fold needs the directory of a live skill; ${display(rootPath, fromPath)} is not one`
    );
  }
  const skillPlugin = pluginForSkill(graph, skill);
  assertNoPairedDraft(rootPath, graph, skillPlugin, skill.id, "folding its shipped skill");
  const host = hostOfPlaybook(graph, toPath);
  if (host === undefined) {
    throw new SourceRefactorPlanError(
      `fold needs a destination of the form <skill>/${REFERENCES}/<name>.md inside a live skill; ${display(rootPath, toPath)} is not one`
    );
  }
  if (host === skill) throw new SourceRefactorPlanError("a skill cannot be folded into itself");
  const name = playbookName(toPath);
  const companionRoot = join(dirname(toPath), name);
  const files = await mappedFiles(rootPath, fromPath, generatedPaths, (file) =>
    file === ENTRY_FILE ? toPath : join(companionRoot, file)
  );
  // Taken even by a fold with no companion: a later extract of the playbook takes every file under this directory.
  if (await pathExists(companionRoot)) {
    throw new SourceRefactorPlanError(
      `destination already exists: ${display(rootPath, companionRoot)}; an extract of ${display(rootPath, toPath)} would take its files, so choose another playbook name or move that directory first`
    );
  }
  const hostPlugin = pluginForSkill(graph, host);
  return {
    companionRoot,
    files,
    host,
    ...(hostPlugin === undefined ? {} : { hostPlugin }),
    hostSelector: skillSelector(hostPlugin, host.id),
    operation: "fold",
    playbookPath: toPath,
    skill,
    skillDir: fromPath,
    skillId: skill.id,
    ...(skillPlugin === undefined ? {} : { skillPlugin }),
    skillSelector: skillSelector(skillPlugin, skill.id),
  };
}

async function extractEndpoints(
  rootPath: string,
  graph: BuildGraph,
  fromPath: string,
  toPath: string,
  generatedPaths: ReadonlySet<string>
): Promise<RefactorEndpoints> {
  const host = hostOfPlaybook(graph, fromPath);
  if (host === undefined || !(await lstat(fromPath)).isFile()) {
    throw new SourceRefactorPlanError(
      `extract needs a playbook of the form <skill>/${REFERENCES}/<name>.md inside a live skill; ${display(rootPath, fromPath)} is not one`
    );
  }
  const collection = dirname(toPath);
  const skillPlugin = graph.plugins.find((plugin) => join(plugin.path, "skills") === collection);
  if (skillPlugin === undefined && collection !== join(graph.sourceRootPath, "skills")) {
    throw new SourceRefactorPlanError(
      `extract needs a destination directly inside a skill collection; ${display(rootPath, collection)} is not one`
    );
  }
  const skillId = basename(toPath);
  assertSlug(skillId, "extracted skill directory");
  assertNoPairedDraft(rootPath, graph, skillPlugin, skillId, "extracting a skill with its name");
  const companionRoot = join(dirname(fromPath), playbookName(fromPath));
  const companions = (await pathExists(companionRoot))
    ? await mappedFiles(rootPath, companionRoot, generatedPaths, (file) => join(toPath, file), "companion")
    : [];
  if (companions.some(({ to }) => to === join(toPath, ENTRY_FILE))) {
    throw new SourceRefactorPlanError(
      `${display(rootPath, join(companionRoot, ENTRY_FILE))} would collide with the extracted ${ENTRY_FILE}`
    );
  }
  const hostPlugin = pluginForSkill(graph, host);
  return {
    companionRoot,
    files: [{ from: fromPath, role: "entry", to: join(toPath, ENTRY_FILE) }, ...companions],
    host,
    ...(hostPlugin === undefined ? {} : { hostPlugin }),
    hostSelector: skillSelector(hostPlugin, host.id),
    operation: "extract",
    playbookPath: fromPath,
    skillDir: toPath,
    skillId,
    ...(skillPlugin === undefined ? {} : { skillPlugin }),
    skillSelector: skillSelector(skillPlugin, skillId),
  };
}

function liveSkillAt(graph: BuildGraph, path: string): SourceSkill | undefined {
  return allSkills(graph).find((skill) => dirname(skill.sourcePath) === path);
}

function isDraftAt(graph: BuildGraph, path: string): boolean {
  return discovered(graph).some((skill) => dirname(skill.sourcePath) === path && skill.status === "draft");
}

function discovered(graph: BuildGraph): readonly SourceSkill[] {
  return [
    ...(graph.discoveredSkills ?? []),
    ...graph.plugins.flatMap((plugin) => plugin.discoveredSkills ?? []),
  ];
}

function hostOfPlaybook(graph: BuildGraph, path: string): SourceSkill | undefined {
  if (!path.endsWith(".md")) return undefined;
  return allSkills(graph).find((skill) => dirname(path) === join(dirname(skill.sourcePath), REFERENCES));
}

function playbookName(path: string): string {
  const name = basename(path, ".md");
  assertSlug(name, "playbook name");
  return name;
}

function assertSlug(value: string, label: string): void {
  try {
    validateSlug(value, label);
  } catch (error) {
    throw new SourceRefactorPlanError(
      error instanceof Error ? error.message.replace(/^skillset: /u, "") : String(error)
    );
  }
}

function assertNoPairedDraft(
  rootPath: string,
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  id: string,
  action: string
): void {
  const pool = plugin === undefined ? (graph.discoveredSkills ?? []) : (plugin.discoveredSkills ?? []);
  const draft = pool.find((candidate) => candidate.draftOrigin === "_drafts" && candidate.id === id);
  if (draft !== undefined) {
    throw new SourceRefactorPlanError(
      `paired draft ${display(rootPath, dirname(draft.sourcePath))} must be promoted or discarded before ${action}`
    );
  }
}
