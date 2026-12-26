import { stat } from "node:fs/promises";
import path from "node:path";

import {
  LINT_PACKAGE_SUBJECTS,
  LINT_VALIDATION_SCHEMA,
  LintPolicyError,
  lintFacts,
  parseLintPackageRefs,
  type LintMissingFact,
  type LintPackageExampleOutcome,
  type LintScope,
  type LintValidationError,
  type LintValidationReport,
} from "@skillset/schema";
import YAML from "yaml";

import { InputValidationError } from "./input-validation-error";
import { readLintDraft } from "./lint-draft";
import { loadLintPackage, PACKAGE_MANIFESTS } from "./lint-package-files";
import { parseData, readFromWorkspace, type ReadPolicyFile } from "./lint-policy-data";
import { POLICY_FILES } from "./lint-policy-files";
import { isRelativePathInside } from "./path";

type Data = Record<string, unknown>;

const isRecord = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

const isManifest = (file: string): boolean => PACKAGE_MANIFESTS.some((name) => path.posix.basename(file) === name);

/**
 * Read a draft policy or a package manifest as data and say what is wrong
 * with it, with the file and the setting. `given` is a draft file, a package
 * directory, or a package manifest, as a path from the workspace root. Nothing
 * is rendered, written, run, or fetched, so this works on a workspace that
 * can't be built.
 *
 * Reading a file stops at its first problem, as every command that reads a
 * policy does. Every example that could be judged is reported, and a wrong one
 * is an error of its own.
 */
export async function validateLintSource(rootPath: string, given: string): Promise<LintValidationReport> {
  const file = path.posix.normalize((path.isAbsolute(given) ? path.relative(rootPath, given) : given).replaceAll(path.sep, "/")).replace(/\/$/u, "");
  if (file === "." || !isRelativePathInside(file, { path: path.posix })) {
    throw new InputValidationError(`skillset: lint check: ${given} is outside the workspace; give a draft or a package inside it`);
  }
  const read = readFromWorkspace(rootPath);
  const texts = new Map<string, string>();
  const remember: ReadPolicyFile = async (name) => {
    const text = await read(name);
    if (text !== undefined) texts.set(name, text);
    return text;
  };
  const errors: LintValidationError[] = [];
  const outcomes = new Map<string, LintPackageExampleOutcome & { readonly file: string }>();
  const fail = (error: unknown, fallback: string) => {
    if (!(error instanceof LintPolicyError)) throw error;
    const located = locate(error, fallback, texts);
    if (!errors.some((one) => one.file === located.file && one.message === located.message)) errors.push(located);
  };
  /** Load one package directory, and return the rules it defines. */
  const loadPackage = async (directory: string, from: string, namespace?: string): Promise<readonly string[]> => {
    const manifest = await manifestOf(remember, directory);
    if (manifest === undefined && namespace === undefined) {
      errors.push({ file: directory, message: `${directory} has no ${PACKAGE_MANIFESTS.join(" or ")}` });
      return [];
    }
    const onExample = (outcome: LintPackageExampleOutcome) =>
      void outcomes.set(`${directory} ${outcome.ruleId} ${outcome.index}`, { ...outcome, file: manifest ?? directory });
    try {
      const reference = `./${path.posix.relative(path.posix.dirname(from), directory) || "."}`;
      const loaded = await loadLintPackage(rootPath, remember, { file: from, namespace: namespace ?? await namespaceOf(remember, manifest), reference }, onExample);
      return Object.keys(loaded.manifest.rules);
    } catch (error) {
      fail(error, manifest ?? directory);
      return [];
    }
  };

  const isDirectory = await stat(path.join(rootPath, file)).then((entry) => entry.isDirectory(), () => false);
  const kind = isDirectory || isManifest(file) ? "package" : "draft";
  let rules: readonly string[] = [];
  const manifests = new Set<string>();
  if (kind === "package") {
    const directory = isDirectory ? file : path.posix.dirname(file);
    // Declared from the workspace root, as the workspace's own policy would.
    rules = await loadPackage(directory, POLICY_FILES[0] ?? "skillset.lint.yaml");
    for (const name of PACKAGE_MANIFESTS) manifests.add(path.posix.join(directory, name));
  } else {
    try {
      const draft = await readLintDraft(rootPath, remember, file, (outcome) => {
        const source = draftPackages(file, texts.get(file)).find(({ namespace }) => outcome.ruleId.startsWith(`${namespace}/`));
        void outcomes.set(`${source?.directory ?? ""} ${outcome.ruleId} ${outcome.index}`, { ...outcome, file: source?.directory ?? file });
      });
      rules = Object.keys(draft.rules).toSorted();
    } catch (error) {
      fail(error, file);
    }
    // The draft stops at its first problem, so each package it declares is also read on its own.
    for (const { directory, namespace } of draftPackages(file, texts.get(file))) {
      for (const name of PACKAGE_MANIFESTS) manifests.add(path.posix.join(directory, name));
      if (errors.length > 0) await loadPackage(directory, file, namespace);
    }
  }
  const examples = [...outcomes.values()].toSorted((left, right) =>
    left.ruleId === right.ruleId ? left.index - right.index : left.ruleId < right.ruleId ? -1 : 1
  );
  for (const { file: from, index, problem, ruleId } of examples) {
    if (problem === undefined) continue;
    const manifest = [...manifests].find((name) => texts.has(name) && name.startsWith(`${from}/`)) ?? from;
    const where = `rules.${ruleId}.examples[${index}]`;
    errors.push({ file: manifest, message: problem, where, ...position(texts.get(manifest), where) });
  }
  return {
    errors,
    examples: examples.map(({ file: _file, ...outcome }) => outcome),
    kind,
    missingFacts: [...manifests].flatMap((name) => missingFactsOf(name, texts.get(name))),
    path: file,
    rules,
    schema: LINT_VALIDATION_SCHEMA,
    status: errors.length === 0 ? "valid" : "invalid",
  };
}

async function manifestOf(read: ReadPolicyFile, directory: string): Promise<string | undefined> {
  for (const name of PACKAGE_MANIFESTS) {
    const file = path.posix.join(directory, name);
    if (await read(file).catch(() => undefined) !== undefined) return file;
  }
  return undefined;
}

/** The namespace a manifest gives itself, so that it can be declared under that name. */
async function namespaceOf(read: ReadPolicyFile, manifest: string | undefined): Promise<string> {
  const data = manifest === undefined ? undefined : dataOf(manifest, await read(manifest).catch(() => undefined));
  return isRecord(data) && typeof data.namespace === "string" ? data.namespace : "package";
}

const dataOf = (file: string, text: string | undefined): unknown => {
  if (text === undefined) return undefined;
  try {
    return parseData(file, text);
  } catch {
    return undefined;
  }
};

/** The package directories a draft declares by path. One it can't read gives none. */
function draftPackages(file: string, text: string | undefined): readonly { readonly directory: string; readonly namespace: string }[] {
  try {
    return Object.entries(parseLintPackageRefs(dataOf(file, text))).flatMap(([namespace, reference]) => {
      if (typeof reference !== "string") return [];
      const directory = path.posix.join(path.posix.dirname(file), reference).replace(/\/$/u, "");
      return isRelativePathInside(directory, { path: path.posix }) ? [{ directory, namespace }] : [];
    });
  } catch {
    return [];
  }
}

/** Split an error into the file it is about, the setting, and the place of that setting in the file. */
function locate(error: LintPolicyError, fallback: string, texts: ReadonlyMap<string, string>): LintValidationError {
  let { message } = error;
  let file = fallback;
  // An error names each file on the way in, outermost first: `draft.yaml: lint/acme/manifest.yaml: rules...`.
  for (let prefix = prefixOf(message, texts); prefix !== undefined; prefix = prefixOf(message, texts)) {
    file = prefix;
    message = message.slice(prefix.length + 2);
  }
  const where = /^(?:rules|packages|presets|overrides|extends|namespace|version)(?:[.[][^\s:,;]*)?/u.exec(message)?.[0].replace(/\.$/u, "");
  const syntax = syntaxPosition(error);
  return {
    file,
    message,
    ...(where === undefined ? {} : { where }),
    ...(syntax ?? (where === undefined ? {} : position(texts.get(file), where))),
  };
}

const prefixOf = (message: string, texts: ReadonlyMap<string, string>): string | undefined =>
  [...texts.keys()].find((file) => message.startsWith(`${file}: `));

/** Where the YAML parser stopped, when the error is one of its own. */
function syntaxPosition(error: unknown): { readonly column: number; readonly line: number } | undefined {
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof YAML.YAMLError || cause instanceof YAML.YAMLWarning) {
      const [start] = cause.linePos ?? [];
      return start === undefined ? undefined : { column: start.col, line: start.line };
    }
  }
  return undefined;
}

/** The line of the deepest part of `where` that the file has. YAML reads JSON too. */
function position(text: string | undefined, where: string): { readonly column?: number; readonly line?: number } {
  if (text === undefined) return {};
  const lines = new YAML.LineCounter();
  const document = YAML.parseDocument(text, { lineCounter: lines });
  // A rule id has a slash and no dot, so the dots and brackets separate keys.
  const keys = where.split(/\.|\[(\d+)\]/u).filter((key) => key !== undefined && key !== "").map((key) => /^\d+$/u.test(key) ? Number(key) : key);
  for (let depth = keys.length; depth > 0; depth -= 1) {
    const node = document.getIn(keys.slice(0, depth), true);
    if (YAML.isNode(node) && node.range) {
      const { col, line } = lines.linePos(node.range[0]);
      return { column: col, line };
    }
  }
  return {};
}

/** Names that a manifest's rules read and that no fact has. A name of the wrong kind is another error. */
function missingFactsOf(file: string, text: string | undefined): readonly LintMissingFact[] {
  const data = dataOf(file, text);
  if (!isRecord(data) || !isRecord(data.rules)) return [];
  const found: LintMissingFact[] = [];
  for (const [ruleId, rule] of Object.entries(data.rules)) {
    if (!isRecord(rule)) continue;
    const subject = LINT_PACKAGE_SUBJECTS.find((known) => known === rule.subject);
    if (subject === undefined) continue;
    const note = (name: unknown, kind: LintMissingFact["kind"]) => {
      if (typeof name !== "string" || name === "" || Object.hasOwn(lintFacts, `${subject}/${name}`)) return;
      if (!found.some((one) => one.ruleId === ruleId && one.name === name)) found.push({ file, kind, name, ruleId, subject: subject satisfies LintScope });
    };
    note(rule.count, "count");
    const walk = (when: unknown, depth = 0): void => {
      if (!isRecord(when) || depth > 8) return;
      note(when.fact, "count");
      note(when.property, "text");
      for (const part of [when.not, ...(Array.isArray(when.all) ? when.all : []), ...(Array.isArray(when.any) ? when.any : [])]) walk(part, depth + 1);
    };
    walk(rule.when);
  }
  return found;
}
