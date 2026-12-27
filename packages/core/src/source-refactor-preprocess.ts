/* eslint-disable func-style -- Each hold reads the moved documents in a stable order so the plan is deterministic. */
/* eslint-disable unicorn/import-style -- Named path helpers keep the comparison concise. */

import { basename, dirname } from "node:path";

import { isPreprocessDisabled } from "./preprocess";
import { classifyPreprocessVariable } from "./preprocess-variable";
import { safeMarkdown } from "./source-refactor-carried";
import type { RefactorEndpoints } from "./source-refactor-endpoints";
import type { RefactorEntry } from "./source-refactor-entry";
import type { SourceRefactorRefusal } from "./source-refactor-types";
import { display } from "./source-rename-paths";
import type { JsonRecord } from "./types";

/** A Markdown document the plan moves, as the build would preprocess it. */
export interface PreprocessedDocument {
  readonly from: string;
  /** Given for a folded entry, whose body is read under the frontmatter it had. */
  readonly frontmatter?: JsonRecord;
  readonly text: string;
  readonly to: string;
}

const NEWLINES = /\r\n|\r|\n/gu;
const lineOf = (text: string, index: number): number => (text.slice(0, index).match(NEWLINES)?.length ?? 0) + 1;

/** Every token preprocessing reads: a marked link, a partial, a variable, and a triple-brace escape of one of them. */
const TOKEN = /@\{\{|\{\{\{?\s*([^{}]*?)\s*\}\}\}?/gu;
const isOwned = (key: string): boolean =>
  key.startsWith(">") || key.startsWith("shared:") || key.startsWith("plugin:") || classifyPreprocessVariable(key, undefined) !== undefined;

/**
 * A skill that sets `skillset.preprocess: false` keeps its tokens as literal
 * text. A reference file has no frontmatter, so the build preprocesses it and
 * would expand the same tokens. The match is lexical and includes code, where
 * variables expand as well.
 */
export function disabledPreprocessingRefusals(rootPath: string, endpoints: RefactorEndpoints, entry: RefactorEntry): readonly SourceRefactorRefusal[] {
  if (endpoints.operation !== "fold" || endpoints.skill === undefined || !isPreprocessDisabled(entry.frontmatter)) return [];
  const found = [...entry.playbook.matchAll(TOKEN)]
    .filter(({ 0: token, 1: key }) => token === "@{{" || isOwned(key ?? ""))
    .map(({ 0: token, index }) => `${token === "@{{" ? "a marked link" : token} on line ${entry.firstLine + lineOf(entry.playbook, index) - 1}`);
  if (found.length === 0) return [];
  return [{
    code: "preprocessing",
    message: `${display(rootPath, endpoints.skill.sourcePath)} sets skillset.preprocess: false, so ${found.join(", ")} ${found.length === 1 ? "is" : "are"} literal text today; the fold drops that setting with the frontmatter, and the build would expand ${found.length === 1 ? "it" : "them"} in a reference file. Remove the setting and escape each token with triple braces first`,
  }];
}

/** A variable whose value is where the file is. A triple-brace escape is literal text and is not matched. */
const LOCATION = /(?<!\{)\{\{\s*(parent\.(?:name|dir|tree)\b[^{}]*?|skillset\.source_(?:path|dir))\s*\}\}/gu;

/**
 * `{{parent.*}}`, `{{skillset.source_path}}` and `{{skillset.source_dir}}`
 * render as the place a file is in, so the same text would render differently
 * after the move. The planner cannot know whether the old value or the new
 * one is meant, so it refuses instead of listing a task: a task would let a
 * write change rendered text that no part of the plan shows.
 * `{{skillset.source_root}}` does not depend on the file and is not matched,
 * and `{{parent.name}}` is refused only when the directory name changes.
 */
export function locationVariableRefusals(rootPath: string, documents: readonly PreprocessedDocument[]): readonly SourceRefactorRefusal[] {
  return documents.flatMap(({ from, frontmatter, text, to }) => {
    const parsed = frontmatter === undefined ? safeMarkdown(text, from) : { body: text, frontmatter };
    if (isPreprocessDisabled(parsed.frontmatter)) return [];
    const sameName = basename(dirname(from)) === basename(dirname(to));
    const found = [...new Set([...parsed.body.matchAll(LOCATION)]
      .filter(({ 1: key }) => !(sameName && key === "parent.name"))
      .map(({ 0: token }) => token))];
    if (found.length === 0) return [];
    return [{
      code: "location-variable" as const,
      message: `${display(rootPath, from)} has ${found.join(", ")}, which the build fills in from where the file is; at ${display(rootPath, to)} the same text would render differently. Write the value out, or remove the variable first`,
    }];
  });
}
