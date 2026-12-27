/* eslint-disable func-style, no-await-in-loop, no-use-before-define -- Each hold is found in a stable order so the plan is deterministic. */
/* eslint-disable unicorn/import-style -- Named path helpers keep hold messages concise. */

import { readFile } from "node:fs/promises";
import { dirname, relative } from "node:path";

import { readAppliedChangeRecords } from "./change-history";
import { compareStrings } from "./path";
import { rewritePreprocessReferences } from "./preprocess";
import { planPendingChangeRewrites } from "./source-move-pending";
import { rewriteSourceMoveConfig } from "./source-move-rewrite";
import type { RefactorEndpoints } from "./source-refactor-endpoints";
import { skillSelector } from "./source-refactor-endpoints";
import { SourceRefactorPlanError } from "./source-refactor-types";
import type { SourceRefactorRefusal } from "./source-refactor-types";
import {
  display,
  pluginForPath,
  sourceMarkdownDocuments,
  sourceYamlDocuments,
  toPosix,
} from "./source-rename-paths";
import { updateMarkdownDocument, updateYamlDocument } from "./source-rename-rewrite";
import type { BuildGraph, JsonRecord } from "./types";

/** A skill id no workspace can hold, used to ask the rename machinery whether a document names a skill. */
const PROBE = "skillset-refactor-probe";

export interface RefactorRewrites {
  readonly refusals: readonly SourceRefactorRefusal[];
  readonly tasks: readonly string[];
  /** Replacement content by absolute destination path, for documents other than the entry. */
  readonly updates: ReadonlyMap<string, string>;
}

/**
 * Run the rename machinery over every source document with the plan's path
 * mapping. It rewrites marked references and structured fields. What it only
 * warns about becomes a task. For a fold it also runs once more with a probe
 * identity: a document the probe changes names the folded skill by identity,
 * which no reference can answer, so the plan is refused.
 */
export async function planRefactorRewrites(
  rootPath: string,
  graph: BuildGraph,
  endpoints: RefactorEndpoints
): Promise<RefactorRewrites> {
  const moved = new Map(endpoints.files.map(({ from, to }) => [from, to]));
  const renamedPath = (path: string): string => moved.get(path) ?? path;
  const fromPath = endpoints.operation === "fold" ? endpoints.skillDir : endpoints.playbookPath;
  const entry = endpoints.files.find(({ role }) => role === "entry")?.from;
  const hookIdentityRenames = new Map<string, string>();
  const warnings = new Set<string>();
  const refusals: SourceRefactorRefusal[] = [];
  const updates = new Map<string, string>();
  const folded = endpoints.skill;
  const shared = { fromPath, graph, hookIdentityRenames, renamedPath };

  for (const documentPath of await sourceMarkdownDocuments(graph)) {
    const source = await readFile(documentPath, "utf8");
    if (documentPath === entry) continue;
    const updated = await updateMarkdownDocument({ ...shared, documentPath, source, warnings });
    if (updated !== source) updates.set(renamedPath(documentPath), updated);
    if (folded === undefined) continue;
    const probed = await updateMarkdownDocument({
      ...shared,
      documentPath,
      identityRename: {
        from: folded.id,
        ...(endpoints.skillPlugin === undefined ? {} : { fromPluginId: endpoints.skillPlugin.id, toPluginId: endpoints.skillPlugin.id }),
        sourcePath: folded.sourcePath,
        to: PROBE,
      },
      source,
      warnings: new Set(),
    });
    if (probed !== updated) {
      refusals.push({
        code: "agent-reference",
        message: `${display(rootPath, documentPath)} lists ${endpoints.skillSelector} as a skill; a reference cannot be listed, so remove or repoint the entry first`,
      });
    }
  }

  for (const documentPath of sourceYamlDocuments(graph)) {
    const source = await readFile(documentPath, "utf8");
    const updated = updateYamlDocument({ ...shared, documentPath, source, warnings });
    if (updated !== source) updates.set(documentPath, updated);
    if (folded !== undefined && namesSelector(graph, endpoints, documentPath, updated)) {
      refusals.push({
        code: "config-reference",
        message: `${display(rootPath, documentPath)} names ${endpoints.skillSelector}; remove the entry first, because a reference has no selector`,
      });
    }
  }

  if (folded !== undefined) refusals.push(...(await pendingChangeRefusals(rootPath, graph, endpoints)));
  return {
    refusals,
    tasks: [...warnings].toSorted(compareStrings).map((warning) => `${warning}; plain prose is never rewritten`),
    updates,
  };
}

function namesSelector(graph: BuildGraph, endpoints: RefactorEndpoints, documentPath: string, source: string): boolean {
  try {
    const probed = rewriteSourceMoveConfig(source, documentPath, {
      fromSelector: endpoints.skillSelector,
      ...(endpoints.skillPlugin === undefined ? {} : { internalUsePluginId: endpoints.skillPlugin.id }),
      leaf: endpoints.skillId,
      ...(documentPath === graph.rootConfigPath
        ? { rootContract: "workspace-config" as const }
        : documentPath === graph.rootManifestPath
          ? { rootContract: "root-source-manifest" as const }
          : {}),
      sourcePluginDocument: documentPath === endpoints.skillPlugin?.configPath,
      toSelector: skillSelector(endpoints.skillPlugin, PROBE),
    });
    return probed.removedInternalUse || probed.content !== source;
  } catch {
    // The rewrite reached a field that names the selector and could not accept the probe there.
    return true;
  }
}

async function pendingChangeRefusals(
  rootPath: string,
  graph: BuildGraph,
  endpoints: RefactorEndpoints
): Promise<readonly SourceRefactorRefusal[]> {
  const rewritten = new Map<string, string>();
  const notices = new Set<string>();
  try {
    await planPendingChangeRewrites(
      {
        fromSelector: endpoints.skillSelector,
        planError: (message, options) => new SourceRefactorPlanError(message, options),
        rootPath,
        sourceDir: graph.sourceDir,
        toSelector: skillSelector(endpoints.skillPlugin, PROBE),
      },
      rewritten,
      notices
    );
  } catch (error) {
    return [{ code: "pending-change", message: error instanceof Error ? error.message : String(error) }];
  }
  if (rewritten.size === 0 && notices.size === 0) return [];
  const named = [...rewritten.keys()].map((path) => display(rootPath, path)).toSorted(compareStrings);
  return [{
    code: "pending-change",
    message: `pending change entries name ${endpoints.skillSelector}${named.length === 0 ? "" : ` (${named.join(", ")})`}; release or remove them first, because the fold leaves no unit for them to describe`,
  }];
}

/** Holds a folded skill carries that a reference file cannot. */
export async function foldedSkillRefusals(
  rootPath: string,
  graph: BuildGraph,
  endpoints: RefactorEndpoints
): Promise<readonly SourceRefactorRefusal[]> {
  const { host, skill } = endpoints;
  if (skill === undefined) return [];
  const refusals: SourceRefactorRefusal[] = [];
  if (skill.adaptiveHooks.length > 0 || skill.hookAttachments.length > 0) {
    refusals.push({ code: "hooks", message: `${endpoints.skillSelector} carries hooks; a reference cannot, so move or remove them first` });
  }
  const held = new Set(host.resources.map(({ from }) => from));
  const missing = skill.resources.map(({ from }) => from).filter((from) => !held.has(from)).toSorted(compareStrings);
  if (missing.length > 0) {
    refusals.push({
      code: "resources",
      message: `${endpoints.skillSelector} declares resources that ${endpoints.hostSelector} does not (${missing.join(", ")}); declare them on the destination first`,
    });
  }
  if (skill.evalDeclaration !== undefined) {
    refusals.push({
      code: "evaluations",
      message: `${endpoints.skillSelector} owns ${skill.evalDeclaration.cases.length} evaluation case(s) in ${skill.evalDeclaration.relativePath}; move them to the destination's evals or retire them first`,
    });
  }
  const live = await liveReferenceCount(graph, skill.sourcePath, skill.frontmatter, skill.body);
  if (live > 0) {
    refusals.push({
      code: "live-reference",
      message: `${display(rootPath, skill.sourcePath)} has ${live} live reference token(s); a playbook is not known to expand them the same way, so inline or remove them first`,
    });
  }
  return refusals;
}

async function liveReferenceCount(graph: BuildGraph, sourcePath: string, frontmatter: JsonRecord, body: string): Promise<number> {
  const plugin = pluginForPath(graph, sourcePath);
  let count = 0;
  await rewritePreprocessReferences(
    body,
    { frontmatter, ...(plugin === undefined ? {} : { pluginPath: plugin.path }), rootPath: graph.rootPath, sourcePath, sourceRoot: graph.sourceRoot },
    (reference) => {
      count += 1;
      return reference.token;
    }
  );
  return count;
}

/** Tasks that follow from the files themselves. */
export function refactorFileTasks(rootPath: string, endpoints: RefactorEndpoints, playbook: string): readonly string[] {
  const tasks: string[] = [];
  const base = endpoints.operation === "fold" ? endpoints.skillDir : dirname(endpoints.playbookPath);
  for (const { from, role, to } of endpoints.files) {
    if (role !== "companion") continue;
    const mention = toPosix(relative(base, from));
    if (playbook.includes(mention)) {
      tasks.push(`the moved text mentions ${mention}, which the plan moves to ${display(rootPath, to)}; update the mention by hand`);
    }
  }
  if (endpoints.operation === "fold" && endpoints.skill !== undefined) {
    const dropped = Object.keys(endpoints.skill.frontmatter).filter((key) => key !== "name" && key !== "description").toSorted(compareStrings);
    if (dropped.length > 0) {
      tasks.push(`frontmatter of ${endpoints.skillSelector} has no place in a reference file and is dropped: ${dropped.join(", ")}`);
    }
  }
  return tasks;
}

/** The selector's release history, when the ledger keeps one. */
export async function retainedHistoryPath(rootPath: string, graph: BuildGraph, selector: string): Promise<string | undefined> {
  const records = await readAppliedChangeRecords(rootPath, { sourceDir: graph.sourceDir });
  return records.find((record) => record.scopes.includes(selector))?.path;
}
