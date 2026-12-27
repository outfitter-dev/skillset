/* eslint-disable func-style, no-await-in-loop -- Documents are read in a stable order so the plan is deterministic. */
/* eslint-disable unicorn/import-style -- Named path helpers keep document paths concise. */

import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { compareStrings } from "./path";
import { stringifyYamlSourceDocument } from "./source-document";
import { pluginReferenceRefusals } from "./source-refactor-carried";
import type { RefactorEndpoints } from "./source-refactor-endpoints";
import { inputOf, readSourceText, type RefactorEntry, type SourceText } from "./source-refactor-entry";
import { planRefactorRewrites } from "./source-refactor-holds";
import { planRefactorLinks, type RefactorLinkDocument } from "./source-refactor-links";
import { droppedTasks, mentionTasks, modeTasks } from "./source-refactor-mentions";
import { locationVariableRefusals } from "./source-refactor-preprocess";
import type { SourceRefactorInput, SourceRefactorLinkRewrite, SourceRefactorRefusal } from "./source-refactor-types";
import { display } from "./source-rename-paths";
import type { SourceMutationOperation } from "./source-rename-types";
import { hashSkillDirectory } from "./source-tree-identity";
import type { BuildGraph } from "./types";

export interface RefactorDocuments {
  readonly inputs: readonly SourceRefactorInput[];
  readonly linkRewrites: readonly SourceRefactorLinkRewrite[];
  readonly operations: readonly SourceMutationOperation[];
  readonly readOnlyInputs: readonly { readonly content: string; readonly path: string }[];
  readonly refusals: readonly SourceRefactorRefusal[];
  readonly sourceTreeIdentities: readonly { readonly hash: string; readonly path: string }[];
  readonly tasks: readonly string[];
}

const isText = ({ text, valid }: SourceText): boolean => valid && !text.includes("\0");

/** Every file under `directory`, sorted. */
async function filesUnder(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).toSorted(compareStrings);
}

/**
 * Everything the plan does to file contents: the moves, the entry as it will
 * be written, the documents the rename machinery and the link rewrite change,
 * and what each of them leaves to a person. A file the plan moves is bound to
 * its identity, and a file it rewrites in place to the bytes that were read,
 * so the write refuses a file that changed after the plan was made.
 */
export async function planRefactorDocuments(
  rootPath: string,
  graph: BuildGraph,
  endpoints: RefactorEndpoints,
  entry: RefactorEntry,
  description: string | undefined
): Promise<RefactorDocuments> {
  const sources = new Map<string, Promise<SourceText>>();
  const read = (path: string): Promise<SourceText> => {
    const known = sources.get(path) ?? readSourceText(path);
    sources.set(path, known);
    return known;
  };
  const entryFile = endpoints.files.find(({ role }) => role === "entry") ?? { from: endpoints.playbookPath, role: "entry" as const, to: endpoints.playbookPath };
  sources.set(entryFile.from, Promise.resolve(entry.source));
  const rewrites = await planRefactorRewrites(rootPath, graph, endpoints, read);
  const mapped = new Map(endpoints.files.map(({ from, to }) => [from, to]));

  // Moved text, as the rename machinery leaves it. The entry of a fold is its body alone.
  const movedText = new Map<string, string>([[entryFile.from, entry.playbook]]);
  for (const { from, role } of endpoints.files) {
    if (role !== "companion") continue;
    const source = await read(from);
    if (isText(source)) movedText.set(from, rewrites.updates.get(from) ?? source.text);
  }
  const linkDocument = (from: string, text: string): RefactorLinkDocument => ({ from, hasHeader: from !== entryFile.from, text, to: mapped.get(from) ?? from });
  const movedMarkdown = [...movedText].filter(([from]) => from.endsWith(".md")).map(([from, text]) => linkDocument(from, text));

  const hostDir = dirname(endpoints.host.sourcePath);
  const stayingFiles = endpoints.operation === "extract" ? (await filesUnder(hostDir)).filter((file) => !mapped.has(file)) : [];
  const stayingMarkdown: RefactorLinkDocument[] = [];
  for (const file of stayingFiles) {
    if (!file.endsWith(".md")) continue;
    const source = await read(file);
    if (isText(source)) stayingMarkdown.push(linkDocument(file, rewrites.updates.get(file) ?? source.text));
  }
  const links = planRefactorLinks(rootPath, endpoints, movedMarkdown, stayingMarkdown);

  const finalText = (from: string): string | undefined => links.texts.get(from) ?? (from === entryFile.from ? entry.playbook : rewrites.updates.get(from));
  const playbook = finalText(entryFile.from) ?? entry.playbook;
  const lineEnding = /\r\n|\r|\n/u.exec(playbook)?.[0] ?? "\n";
  const header = `---\n${stringifyYamlSourceDocument({ name: endpoints.skillId, description: description ?? "" })}---\n\n`;
  const rewritten: { readonly from: string; readonly source: SourceText }[] = [];
  const updates: SourceMutationOperation[] = [];
  for (const from of [...new Set([...mapped.keys(), ...rewrites.updates.keys()])].toSorted(compareStrings)) {
    const text = finalText(from);
    if (text === undefined) continue;
    const source = await read(from);
    const to = mapped.get(from);
    if (to === undefined) {
      // A document that stays is replaced only while it still holds the bytes that were read.
      updates.push({ content: text, expectedContent: source.text, kind: "update", path: display(rootPath, from) });
      continue;
    }
    rewritten.push({ from, source });
    const content = from === entryFile.from && endpoints.operation === "extract" ? `${header.replaceAll("\n", lineEnding)}${text}` : text;
    // The file is written again after its move, so its mode is carried here and its identity is checked on the move.
    updates.push({ content, kind: "update", mode: source.mode, path: display(rootPath, to) });
  }

  const inputs: SourceRefactorInput[] = [];
  const sourceTreeIdentities: { readonly hash: string; readonly path: string }[] = [];
  for (const { from } of endpoints.files) {
    inputs.push(inputOf(rootPath, from, await read(from)));
    sourceTreeIdentities.push({ hash: await hashSkillDirectory(from), path: display(rootPath, from) });
  }
  const host = await read(endpoints.host.sourcePath);
  inputs.push(inputOf(rootPath, endpoints.host.sourcePath, host));
  const hostPath = display(rootPath, endpoints.host.sourcePath);
  const hostWritten = updates.some((operation) => "path" in operation && operation.path === hostPath);

  // The body of a folded entry is read under the frontmatter it had.
  const preprocessed = movedMarkdown.map(({ from, text, to }) => ({ from, ...(from === entryFile.from ? { frontmatter: entry.frontmatter } : {}), text, to }));
  const mentionDocument = (from: string, text: string) => ({ from, text: links.residues.get(from) ?? text });
  return {
    inputs,
    linkRewrites: links.rewrites,
    operations: [
      ...endpoints.files.map(({ from, to }) => ({ from: display(rootPath, from), kind: "move" as const, to: display(rootPath, to) })),
      ...updates.toSorted((left, right) => compareStrings("path" in left ? left.path : "", "path" in right ? right.path : "")),
    ],
    readOnlyInputs: hostWritten || !host.valid ? [] : [{ content: host.text, path: hostPath }],
    refusals: [
      ...rewrites.refusals,
      ...links.refusals,
      ...(await pluginReferenceRefusals(rootPath, graph, endpoints, preprocessed)),
      ...locationVariableRefusals(rootPath, preprocessed),
    ],
    sourceTreeIdentities,
    tasks: [
      ...rewrites.tasks,
      ...mentionTasks(
        rootPath,
        endpoints,
        [...movedText].map(([from, text]) => mentionDocument(from, text)),
        stayingMarkdown.map(({ from, text }) => mentionDocument(from, text)),
        stayingFiles
      ),
      ...droppedTasks(rootPath, endpoints, entry),
      ...modeTasks(rootPath, rewritten),
    ],
  };
}
