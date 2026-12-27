/* eslint-disable func-style, no-await-in-loop, no-use-before-define -- Each hold is found in a stable order so the plan is deterministic. */

import { compareStrings } from "./path";
import { rewritePreprocessReferences } from "./preprocess";
import type { RefactorEndpoints } from "./source-refactor-endpoints";
import { skillOnlySyntax, unsettledSyntax, type RefactorEntry } from "./source-refactor-entry";
import type { RenderedOutput } from "./source-refactor-outputs";
import type { SourceRefactorRefusal } from "./source-refactor-types";
import { display, pluginForPath } from "./source-rename-paths";
import type { BuildGraph, JsonRecord, SourceResource } from "./types";
import { parseMarkdown } from "./yaml";

/** A resource is the same only when it reads the same file and lands at the same place. */
const resourceKey = ({ kind, sourcePath, targetPath }: SourceResource): string => `${kind}\0${sourcePath}\0${targetPath}`;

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
  const held = new Set(host.resources.map(resourceKey));
  const missing = skill.resources
    .filter((resource) => !held.has(resourceKey(resource)))
    .map(({ from, sourcePath, targetPath }) => `${from} (${display(rootPath, sourcePath)}) to ${targetPath}`)
    .toSorted(compareStrings);
  if (missing.length > 0) {
    refusals.push({
      code: "resources",
      message: `${endpoints.skillSelector} declares resources that ${endpoints.hostSelector} does not declare from the same file to the same place: ${missing.join(", ")}; declare each on the destination first`,
    });
  }
  if (skill.evalDeclaration !== undefined) {
    refusals.push({
      code: "evaluations",
      message: `${endpoints.skillSelector} owns ${skill.evalDeclaration.cases.length} evaluation case(s) in ${skill.evalDeclaration.relativePath}; move them to the destination's evals or retire them first`,
    });
  }
  const live = (await liveReferences(graph, skill.sourcePath, skill.frontmatter, skill.body)).length;
  if (live > 0) {
    refusals.push({
      code: "live-reference",
      message: `${display(rootPath, skill.sourcePath)} has ${live} live reference token(s); a playbook is not known to expand them the same way, so inline or remove them first`,
    });
  }
  return refusals;
}

async function liveReferences(graph: BuildGraph, sourcePath: string, frontmatter: JsonRecord, body: string): Promise<readonly string[]> {
  const plugin = pluginForPath(graph, sourcePath);
  const specifiers: string[] = [];
  await rewritePreprocessReferences(
    body,
    { frontmatter, ...(plugin === undefined ? {} : { pluginPath: plugin.path }), rootPath: graph.rootPath, sourcePath, sourceRoot: graph.sourceRoot },
    (reference) => {
      specifiers.push(reference.specifier);
      return reference.token;
    }
  );
  return specifiers;
}

/**
 * `plugin:` names a file of the plugin that holds the document. A document
 * that moves to another plugin, or out of every plugin, would read a different
 * file under the same name, or none.
 */
export async function pluginReferenceRefusals(
  rootPath: string,
  graph: BuildGraph,
  endpoints: RefactorEndpoints,
  documents: readonly { readonly from: string; readonly frontmatter?: JsonRecord; readonly text: string }[]
): Promise<readonly SourceRefactorRefusal[]> {
  const [old, home] = endpoints.operation === "fold" ? [endpoints.skillPlugin, endpoints.hostPlugin] : [endpoints.hostPlugin, endpoints.skillPlugin];
  if (old === undefined || old === home) return [];
  const refusals: SourceRefactorRefusal[] = [];
  for (const { from, frontmatter: given, text } of documents) {
    const { body, frontmatter } = given === undefined ? safeMarkdown(text, from) : { body: text, frontmatter: given };
    const scoped = [...new Set((await liveReferences(graph, from, frontmatter, body)).filter((specifier) => specifier.startsWith("plugin:")))].toSorted(compareStrings);
    if (scoped.length === 0) continue;
    refusals.push({
      code: "plugin-reference",
      message: `${display(rootPath, from)} names ${scoped.join(", ")}, which is read from plugin ${old.id} today and would be read from ${home === undefined ? "no plugin" : `plugin ${home.id}`} after the move; inline the text or use a shared: file first`,
    });
  }
  return refusals;
}

export function safeMarkdown(text: string, path: string): { readonly body: string; readonly frontmatter: JsonRecord } {
  try {
    return parseMarkdown(text, path);
  } catch {
    return { body: text, frontmatter: {} };
  }
}

/** Placeholders and commands a target fills in or runs only where the text is a skill's own entry. */
export function skillSyntaxRefusals(rootPath: string, endpoints: RefactorEndpoints, entry: RefactorEntry): readonly SourceRefactorRefusal[] {
  const found = skillOnlySyntax(entry);
  if (found.length === 0) return [];
  const shown = display(rootPath, endpoints.files.find(({ role }) => role === "entry")?.from ?? endpoints.playbookPath);
  const listed = found.map(({ line, text }) => `${text} on line ${line}`).join(", ");
  return [{
    code: "skill-syntax",
    message: endpoints.operation === "fold"
      ? `${shown} has ${listed}; Claude fills these in or runs them only in a skill's own SKILL.md, so in a reference file they would stay as written. Reword those steps so they need no placeholder and no command first`
      : `${shown} has ${listed}; in a reference file these are plain text, and Claude would fill them in or run them once the file is a SKILL.md. Reword them first`,
  }];
}

/** Text nothing establishes a reading for, listed for a person to judge. */
export function skillSyntaxTasks(rootPath: string, endpoints: RefactorEndpoints, entry: RefactorEntry): readonly string[] {
  const shown = display(rootPath, endpoints.files.find(({ role }) => role === "entry")?.from ?? endpoints.playbookPath);
  const home = endpoints.operation === "fold" ? "a reference file, where Claude fills nothing in" : "a SKILL.md, where Claude fills in a positional argument";
  return unsettledSyntax(entry).map(({ kind, line, text }) => kind === "positional"
    ? `${shown} has ${text} on line ${line}, which is a positional argument or an amount of money; check that the step reads the same in ${home}`
    : `${shown} has ${text} on line ${line}, inside another code block; the Markdown parser reads it as that block's text, so the plan does not refuse it. Check that Claude does not run it ${endpoints.operation === "fold" ? "today" : "once the file is a SKILL.md"}`
  );
}

const lineCount = (text: string): number => text.split(/\r\n|\r|\n/u).length - 1;

/**
 * The same two scans on the entry as each target renders it, before the
 * change and after. A partial or a variable is expanded there, so a command or
 * a placeholder it brings in is found although the authored text does not
 * show it. What the authored text shows is reported from the source and is
 * left out here, and a render after the change adds only what no render
 * before it showed. A line is a line of the rendered file.
 */
export function renderedSyntax(
  rootPath: string,
  endpoints: RefactorEndpoints,
  entry: RefactorEntry,
  sides: { readonly after: readonly RenderedOutput[]; readonly before: readonly RenderedOutput[] }
): { readonly refusals: readonly SourceRefactorRefusal[]; readonly tasks: readonly string[] } {
  const shown = display(rootPath, endpoints.files.find(({ role }) => role === "entry")?.from ?? endpoints.playbookPath);
  const known = new Set([...skillOnlySyntax(entry), ...unsettledSyntax(entry)].map(({ text }) => text));
  const refused = new Map<string, string[]>();
  const tasks: string[] = [];
  const scan = (outputs: readonly RenderedOutput[]): readonly string[] => outputs.flatMap(({ head, label, path, text }) => {
    if (text === undefined) return [];
    const rendered = { firstLine: lineCount(head) + 1, frontmatter: entry.frontmatter, playbook: text };
    const run = skillOnlySyntax(rendered).filter((one) => !known.has(one.text));
    const unsettled = unsettledSyntax(rendered).filter((one) => !known.has(one.text));
    const found = run.map((one) => `${one.text} on line ${one.line}`).join(", ");
    if (found !== "") refused.set(found, [...(refused.get(found) ?? []), `${path} (${label})`]);
    for (const one of unsettled) {
      tasks.push(`${path} (${label}), rendered from ${shown}, has ${one.text} on line ${one.line}, which the authored text does not show; check that the step reads the same once the file ${endpoints.operation === "fold" ? "is a reference file" : "is a SKILL.md"}`);
    }
    return [...run, ...unsettled].map((one) => one.text);
  });
  // What the renders before the change showed is known by the time the renders after it are read.
  for (const text of scan(sides.before)) known.add(text);
  scan(sides.after);
  return {
    refusals: [...refused].map(([found, files]) => ({
      code: "skill-syntax" as const,
      message: `${files.join(", ")}, rendered from ${shown}, ${files.length === 1 ? "has" : "have"} ${found}, which the authored text does not show: a partial or a variable brings it in. ${endpoints.operation === "fold"
        ? "Claude fills these in or runs them only in a skill's own SKILL.md, so in a reference file they would stay as written"
        : "In a reference file these are plain text, and Claude would fill them in or run them once the file is a SKILL.md"}. Reword the included text so it needs no placeholder and no command first`,
    })),
    tasks,
  };
}
