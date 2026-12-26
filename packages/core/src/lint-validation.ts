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
  type LintPackageRef,
  type LintScope,
  type LintValidationError,
  type LintValidationReport,
} from "@skillset/schema";
import YAML from "yaml";

import { InputValidationError } from "./input-validation-error";
import { readLintDraft } from "./lint-draft";
import { loadLintPackage, locateLintPackage, PACKAGE_MANIFESTS, type LintPackageDeclaration } from "./lint-package-files";
import { LintJsonSyntaxError, parseData, readFromWorkspace, type ReadPolicyFile } from "./lint-policy-data";
import { followPreset, POLICY_FILES } from "./lint-policy-files";
import { findLink } from "./lint-source-links";
import { isRelativePathInside } from "./path";

type Data = Record<string, unknown>;

const isRecord = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

const isManifest = (file: string): boolean => PACKAGE_MANIFESTS.some((name) => path.posix.basename(file) === name);

/**
 * Read a draft policy or a package manifest as data and say what is wrong
 * with it, with the file and the setting. `given` is a draft file, a package
 * directory, or a package manifest, as a path from the workspace root, which
 * can itself be a package. A manifest that is named has to be there: the other
 * kind beside it is not read in its place. Nothing
 * is rendered, written, run, or fetched, so this works on a workspace that
 * can't be built.
 *
 * Reading a file stops at its first problem, as every command that reads a
 * policy does. Every example that could be judged is reported, and a wrong one
 * is an error of its own.
 */
export async function validateLintSource(rootPath: string, given: string): Promise<LintValidationReport> {
  const file = path.posix.normalize((path.isAbsolute(given) ? path.relative(rootPath, given) : given).replaceAll(path.sep, "/")).replace(/\/$/u, "");
  if (!isRelativePathInside(file, { path: path.posix })) {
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
  const manifests = new Set<string>();
  const outcomes = new Map<string, LintPackageExampleOutcome & { readonly file: string }>();
  const fail = (error: unknown, fallback: string) => {
    if (!(error instanceof LintPolicyError)) throw error;
    const located = locate(error, fallback, texts);
    if (!errors.some((one) => one.file === located.file && one.message === located.message)) errors.push(located);
  };
  /**
   * Check one package as `file` declares it, by path or by pin, with the presets a policy would check. Until its
   * manifest is found, a problem is about `blame`. Without a namespace, it is declared under the one it gives itself.
   */
  const checkPackage = async (
    { namespace, ...declared }: Omit<LintPackageDeclaration, "namespace"> & { readonly namespace?: string },
    blame: string
  ): Promise<readonly string[]> => {
    let about = blame;
    try {
      const { path: directory } = await locateLintPackage(rootPath, { ...declared, namespace: namespace ?? "package" });
      const manifest = await manifestOf(remember, directory);
      if (manifest === undefined && namespace === undefined) throw new LintPolicyError(`${directory} has no ${PACKAGE_MANIFESTS.join(" or ")}`);
      if (manifest !== undefined) {
        about = manifest;
        manifests.add(manifest);
      }
      const source = await loadLintPackage(
        rootPath,
        remember,
        { ...declared, namespace: namespace ?? namespaceOf(about, texts.get(about)) },
        (outcome) => void outcomes.set(`${outcome.ruleId} ${outcome.index}`, { ...outcome, file: about })
      );
      for (const preset of Object.keys(source.manifest.presets)) {
        try {
          await followPreset(source, preset);
        } catch (error) {
          if (!(error instanceof LintPolicyError)) throw error;
          const where = `presets.${preset}.extends`;
          errors.push({ file: about, message: error.message, where, ...position(texts.get(about), where) });
          // Every preset on the way to a cycle has the same one, so the first is enough.
          break;
        }
      }
      return Object.keys(source.manifest.rules);
    } catch (error) {
      fail(error, about);
      return [];
    }
  };

  // A link is refused before anything behind it is looked at, so that the answer doesn't say what is there.
  // The root is the workspace itself, so a link to it is not one inside it.
  const isDirectory = !isManifest(file) && (file === "." || !hasLink(rootPath, file)) && await stat(path.join(rootPath, file)).then((entry) => entry.isDirectory(), () => false);
  const kind = isDirectory || isManifest(file) ? "package" : "draft";
  let rules: readonly string[] = [];
  if (kind === "package") {
    const directory = isDirectory ? file : path.posix.dirname(file);
    try {
      if (!isDirectory && await remember(file) === undefined) throw new LintPolicyError(`${file} does not exist`);
      // Declared from the workspace root, as the workspace's own policy would.
      rules = await checkPackage({ file: POLICY_FILES[0] ?? "skillset.lint.yaml", reference: `./${directory}` }, directory);
    } catch (error) {
      fail(error, file);
    }
  } else {
    let problem: unknown;
    try {
      rules = Object.keys((await readLintDraft(rootPath, remember, file, () => {})).rules).toSorted();
    } catch (error) {
      problem = error;
    }
    // The draft stops at its first problem and doesn't say which file an example is in, so each package is also read on its own.
    for (const [namespace, reference] of draftPackages(file, texts.get(file))) await checkPackage({ file, namespace, reference }, file);
    // Last, because a problem in a package is then one that is already listed, at a manifest that is now known.
    if (problem !== undefined) fail(problem, file);
  }
  const examples = [...outcomes.values()].toSorted((left, right) =>
    left.ruleId === right.ruleId ? left.index - right.index : left.ruleId < right.ruleId ? -1 : 1
  );
  for (const { file: manifest, index, problem, ruleId } of examples) {
    if (problem === undefined) continue;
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

/** Whether a symbolic link is on the way to a path. One that can't be looked at is left for the read to report. */
function hasLink(rootPath: string, file: string): boolean {
  try {
    return findLink(rootPath, [file], [], () => false) !== undefined;
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    return false;
  }
}

async function manifestOf(read: ReadPolicyFile, directory: string): Promise<string | undefined> {
  for (const name of PACKAGE_MANIFESTS) {
    const file = path.posix.join(directory, name);
    if (await read(file) !== undefined) return file;
  }
  return undefined;
}

/** The namespace a manifest gives itself, so that it can be declared under that name. */
function namespaceOf(manifest: string, text: string | undefined): string {
  const data = dataOf(manifest, text);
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

/** The packages a draft declares, by namespace. One it can't read gives none. */
function draftPackages(file: string, text: string | undefined): readonly (readonly [namespace: string, reference: LintPackageRef])[] {
  try {
    return Object.entries(parseLintPackageRefs(dataOf(file, text)));
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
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
  const syntax = syntaxPosition(error);
  if (syntax !== undefined) return { file, message, ...syntax };
  const parts: string[] = [];
  let rest = message;
  // A setting inside a preset is named after the preset: `presets.acme/strict: rules.acme/few.severity must...`.
  for (let part = SETTING.exec(rest)?.[0]; part !== undefined; part = SETTING.exec(rest)?.[0]) {
    parts.push(part.replace(/\.$/u, ""));
    rest = rest.slice(part.length);
    if (!rest.startsWith(": ")) break;
    rest = rest.slice(2);
  }
  if (parts.length === 0) return { file, message };
  const where = parts.join(".");
  return { file, message, ...(entryNamed(texts.get(file), where, rest) ?? { where, ...position(texts.get(file), where) }) };
}

/** A setting at the start of a message, down to the deepest key the message gives as a path. */
const SETTING = /^(?:rules|packages|presets|overrides|extends|namespace|version)(?:[.[][^\s:,;]*)?/u;

/**
 * The key or list item of `where` that is the problem, when the message names
 * it after the setting instead of in its path, as in `rules names "x"`. A name
 * that is the setting's own value, as a fact is, is not an entry of it.
 */
function entryNamed(text: string | undefined, where: string, rest: string): { readonly column: number; readonly line: number; readonly where: string } | undefined {
  const quoted = /^ (?:has an unknown key|has an invalid pattern|names) ("(?:[^"\\]|\\.)*")/u.exec(rest)?.[1];
  const name: unknown = quoted === undefined ? /^ (.+); a preset can extend only /u.exec(rest)?.[1] : JSON.parse(quoted);
  if (text === undefined || name === undefined) return undefined;
  const { document, lines } = readYaml(text);
  const holder = document.getIn(keysOf(where), true);
  const is = (node: unknown): node is YAML.Scalar => YAML.isScalar(node) && String(node.value) === name;
  const index = YAML.isSeq(holder) ? holder.items.findIndex(is) : -1;
  const node = YAML.isMap(holder) ? holder.items.map(({ key }) => key).find(is) : YAML.isSeq(holder) ? holder.items[index] : undefined;
  if (!YAML.isNode(node) || !node.range) return undefined;
  const { col, line } = lines.linePos(node.range[0]);
  return { column: col, line, where: index === -1 ? `${where}.${name}` : `${where}[${index}]` };
}

const prefixOf = (message: string, texts: ReadonlyMap<string, string>): string | undefined =>
  [...texts.keys()].find((file) => message.startsWith(`${file}: `));

/** Where the parser stopped, when the error is about YAML or JSON syntax. */
function syntaxPosition(error: unknown): { readonly column: number; readonly line: number } | undefined {
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof LintJsonSyntaxError) return { column: cause.column, line: cause.line };
    if (cause instanceof YAML.YAMLError || cause instanceof YAML.YAMLWarning) {
      const [start] = cause.linePos ?? [];
      return start === undefined ? undefined : { column: start.col, line: start.line };
    }
  }
  return undefined;
}

/** A file's nodes and where its lines start. YAML reads JSON too. */
function readYaml(text: string) {
  const lines = new YAML.LineCounter();
  return { document: YAML.parseDocument(text, { lineCounter: lines }), lines };
}

/** The keys of a path. A rule id has a slash and no dot, so the dots and brackets separate them. */
const keysOf = (where: string): readonly (number | string)[] =>
  where.split(/\.|\[(\d+)\]/u).filter((key) => key !== undefined && key !== "").map((key) => /^\d+$/u.test(key) ? Number(key) : key);

/** The line of the deepest part of `where` that the file has. */
function position(text: string | undefined, where: string): { readonly column?: number; readonly line?: number } {
  if (text === undefined) return {};
  const { document, lines } = readYaml(text);
  const keys = keysOf(where);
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
