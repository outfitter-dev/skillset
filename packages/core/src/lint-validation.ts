import { stat } from "node:fs/promises";
import path from "node:path";

import { packageRules, type ResolvedLintPolicy } from "@skillset/lint";
import {
  LINT_PACKAGE_SUBJECTS,
  LINT_VALIDATION_SCHEMA,
  LintPolicyError,
  lintFacts,
  parseLintPackageRefs,
  type LintMissingFact,
  type LintPackageExampleOutcome,
  type LintPackageRef,
  type LintPromiseOutcome,
  type LintScope,
  type LintValidationError,
  type LintValidationReport,
} from "@skillset/schema";
import YAML from "yaml";

import { InputValidationError } from "./input-validation-error";
import { readLintDraft } from "./lint-draft";
import { loadLintPackage, locateLintPackage, PACKAGE_MANIFESTS, type LintPackageDeclaration } from "./lint-package-files";
import { LintJsonSyntaxError, parseData, readFromWorkspace, type ReadPolicyFile } from "./lint-policy-data";
import { followPreset, loadLintPolicy, POLICY_FILES } from "./lint-policy-files";
import { brokenPromise, judgeLintPromises } from "./lint-promises";
import { findLink } from "./lint-source-links";
import { isRelativePathInside } from "./path";

type Data = Record<string, unknown>;

const isRecord = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

const isManifest = (file: string): boolean => PACKAGE_MANIFESTS.some((name) => path.posix.basename(file) === name);

/**
 * Read a draft policy, a package manifest, or the workspace's own policy as
 * data and say what is wrong with it, with the file and the setting. `given` is
 * a draft file, a package directory, a package manifest, or the policy file, as
 * a path from the workspace root, which can itself be a package. A manifest that is named has to be there: the other
 * kind beside it is not read in its place. Nothing
 * is rendered, written, run, or fetched, so this works on a workspace that
 * can't be built.
 *
 * Reading a file stops at its first problem, as every command that reads a
 * policy does. Every example that could be judged is reported, and a wrong one
 * is an error of its own. So is an example that promises to satisfy a whole
 * policy and breaks another rule of it: a package is judged under each of its
 * presets, and the policy with everything it extends.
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
  const promises: LintPromiseOutcome[] = [];
  const fail = (error: unknown, fallback: string) => {
    if (!(error instanceof LintPolicyError)) throw error;
    const located = locate(error, fallback, texts);
    if (!errors.some((one) => one.file === located.file && one.message === located.message)) errors.push(located);
  };
  /** Judge what the examples promise under one policy. A broken promise is an error at the example, in its own manifest. */
  const judgePromises = async (policy: ResolvedLintPolicy, label: string) => {
    for (const promise of judgeLintPromises(policy, label)) {
      promises.push(promise);
      const identity = packageRules(policy).get(promise.ruleId)?.package;
      const manifest = identity === undefined ? undefined : await manifestOf(remember, identity.path);
      const where = `rules.${promise.ruleId}.examples[${promise.index}]`;
      for (const message of brokenPromise(promise)) {
        errors.push({ file: manifest ?? file, message, where, ...position(manifest === undefined ? undefined : texts.get(manifest), where) });
      }
    }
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
      const presets = Object.keys(source.manifest.presets);
      if (kind === "package" && presets.length === 0) {
        await judgePromises([{ origin: { ...source.identity, kind: "package" }, packages: [source], policy: { overrides: [], rules: {} } }], `the defaults of ${source.identity.namespace}`);
      }
      for (const preset of presets) {
        try {
          const policy = await followPreset(source, preset);
          if (kind === "package") await judgePromises(policy, preset);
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
  const kind = isDirectory || isManifest(file) ? "package" : POLICY_FILES.includes(file) ? "policy" : "draft";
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
  } else if (kind === "policy") {
    let problem: unknown;
    try {
      if (await remember(file) === undefined) throw new LintPolicyError(`${file} does not exist`);
      const found: LintPackageExampleOutcome[] = [];
      const policy = await loadLintPolicy(rootPath, remember, (outcome) => void found.push(outcome)) ?? [];
      for (const outcome of found) {
        const identity = packageRules(policy).get(outcome.ruleId)?.package;
        const manifest = identity === undefined ? undefined : await manifestOf(remember, identity.path);
        if (manifest !== undefined) outcomes.set(`${outcome.ruleId} ${outcome.index}`, { ...outcome, file: manifest });
      }
      rules = Object.keys(policy.at(-1)?.policy.rules ?? {}).toSorted();
      await judgePromises(policy, file);
    } catch (error) {
      problem = error instanceof InputValidationError ? error.cause : error;
    }
    // A problem inside a package is found again on its own, so that it is reported at the package's manifest.
    if (problem !== undefined) {
      for (const [namespace, reference] of draftPackages(file, texts.get(file))) await checkPackage({ file, namespace, reference }, file);
      // A preset that can't be followed is listed there already.
      const { message } = problem instanceof Error ? problem : { message: "" };
      if (!errors.some((one) => message.includes(one.message))) fail(problem, file);
      // A policy it extends can declare packages of its own, and their manifests were read on the way.
      for (const name of texts.keys()) if (isManifest(name)) manifests.add(name);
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
    promises,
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
