import path from "node:path";

import { orderPolicyLayers, type LintPackageSource, type LintPolicySource, type ResolvedLintPolicy } from "@skillset/lint";
import { LintPolicyError, parseLintPackageRefs, parseLintPolicy, policyRuleOf, policyRules } from "@skillset/schema";

import { InputValidationError } from "./input-validation-error";
import { loadLintPackage, PACKAGE_MANIFESTS, type OnLintPackageExample } from "./lint-package-files";
import { EXTENSIONS, parseData, readFromWorkspace, type ReadPolicyFile } from "./lint-policy-data";
import { isRelativePathInside } from "./path";

export type { ReadPolicyFile } from "./lint-policy-data";

/** The workspace's own policy, which is one of these at the root. */
export const POLICY_FILES = EXTENSIONS.map((extension) => `skillset.lint.${extension}`);
/** Names people might expect to work. Finding one is an error, so that it is not quietly ignored. */
const UNSUPPORTED_FILES = ["cjs", "cts", "js", "jsonc", "mjs", "mts", "ts", "yml"]
  .map((extension) => `skillset.lint.${extension}`);

/**
 * Every file in the workspace that the policy comes from, and where its own
 * would be. A package in `node_modules` is not listed: its pinned version says
 * what it holds, whether or not Git tracks `node_modules`.
 */
export function policyFiles(policy: ResolvedLintPolicy): readonly string[] {
  return [...new Set([
    ...POLICY_FILES,
    ...policy.flatMap(({ origin }) => origin.kind === "policy" ? [origin.path] : []),
    ...policy.flatMap(({ packages = [] }) => packages).flatMap(({ identity }) =>
      identity.name === undefined ? PACKAGE_MANIFESTS.map((file) => path.posix.join(identity.path, file)) : []
    ),
  ])];
}

/**
 * Read the workspace's lint policy, every policy it extends, and every package
 * they declare. All of them are data: nothing is run, fetched, installed, or
 * looked for outside the workspace. The result is `undefined` when the
 * workspace has no policy. `read` gives the policy files and the packages kept
 * in the workspace. A pinned package is always the one in `node_modules` now,
 * and only at the version the policy pins. `onExample` is for a preview: it
 * is told every package example's outcome, and a wrong one is then not an error.
 */
export async function loadLintPolicy(
  rootPath: string,
  read: ReadPolicyFile = readFromWorkspace(rootPath),
  onExample?: OnLintPackageExample
): Promise<ResolvedLintPolicy | undefined> {
  try {
    const found: { readonly file: string; readonly text: string }[] = [];
    for (const file of [...POLICY_FILES, ...UNSUPPORTED_FILES]) {
      const text = await read(file);
      if (text !== undefined) found.push({ file, text });
    }
    const [root] = found;
    if (root === undefined) return undefined;
    if (found.length > 1) {
      throw new LintPolicyError(`found ${found.map(({ file }) => file).join(" and ")}; keep one lint policy`);
    }
    const declared = new Map<string, { readonly from: string; readonly source: LintPackageSource }>();
    const parse = async (file: string, text: string): Promise<LintPolicySource> => {
      try {
        const data = parseData(file, text);
        const packages: LintPackageSource[] = [];
        for (const [namespace, reference] of Object.entries(parseLintPackageRefs(data))) {
          const source = await loadLintPackage(rootPath, read, { file, namespace, reference }, onExample);
          const earlier = declared.get(namespace);
          if (earlier === undefined) {
            // A preset that names a missing one, or itself, is an error before any policy extends it.
            await checkPresets(source);
            declared.set(namespace, { from: file, source });
          } else if (JSON.stringify(earlier.source.identity) !== JSON.stringify(source.identity)) {
            throw new LintPolicyError(`declares ${describe(source)} as ${namespace}, and ${earlier.from} declares ${describe(earlier.source)}; one namespace is one package`);
          }
          packages.push(earlier?.source ?? source);
        }
        const rules = packages.flatMap(({ manifest }) => Object.entries(manifest.rules).map(([id, rule]) => [id, policyRuleOf(rule)] as const));
        return { ...(packages.length === 0 ? {} : { packages }), path: file, policy: parseLintPolicy(data, { ...policyRules, ...Object.fromEntries(rules) }) };
      } catch (error) {
        if (!(error instanceof LintPolicyError)) throw error;
        throw new LintPolicyError(`${file}: ${error.message}`, { cause: error });
      }
    };
    const follow = async (reference: string, from: LintPolicySource): Promise<LintPolicySource> => {
      if (!/^\.\.?\//u.test(reference)) {
        const namespace = reference.slice(0, reference.indexOf("/"));
        const source = from.packages?.find(({ identity }) => identity.namespace === namespace);
        if (source !== undefined) return presetOf(reference, source, from.path);
        throw new LintPolicyError(`${from.path} extends ${reference}, but declares no package ${namespace}; list it under packages, or start a path with ./ or ../`);
      }
      if (reference.includes("\\")) throw new LintPolicyError(`${from.path} extends ${reference}; separate directories with /`);
      const file = path.posix.join(path.posix.dirname(from.path), reference);
      if (!isRelativePathInside(file, { path: path.posix })) {
        throw new LintPolicyError(`${from.path} extends ${reference}, which is outside the workspace`);
      }
      const text = await read(file);
      if (text === undefined) throw new LintPolicyError(`${from.path} extends ${reference}, but ${file} does not exist`);
      return parse(file, text);
    };
    return await orderPolicyLayers(await parse(root.file, root.text), follow);
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new InputValidationError(`skillset: lint policy: ${error.message}`, { cause: error });
  }
}

/** Follow what one preset of a package extends. A preset that is missing, or that extends itself, is an error. */
export const followPreset = (source: LintPackageSource, preset: string): Promise<ResolvedLintPolicy> =>
  orderPolicyLayers(presetOf(preset, source), async (reference, from) => presetOf(reference, source, from.path));

async function checkPresets(source: LintPackageSource): Promise<void> {
  try {
    for (const preset of Object.keys(source.manifest.presets)) await followPreset(source, preset);
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new LintPolicyError(`package ${source.identity.namespace} at ${source.identity.path}: ${error.message}`, { cause: error });
  }
}

const describe = ({ identity: { name, path: directory, version } }: LintPackageSource): string =>
  name === undefined ? directory : `${name} ${version}`;

/** One preset of a package as a policy to put in order. It can name only its own package's presets. */
function presetOf(name: string, source: LintPackageSource, from = name): LintPolicySource {
  const { identity, manifest: { presets } } = source;
  const policy = Object.hasOwn(presets, name) ? presets[name] : undefined;
  if (policy === undefined) {
    const known = Object.keys(presets);
    throw new LintPolicyError(`${from} extends ${name}, which package ${identity.namespace} does not have; ${known.length === 0 ? "it has no presets" : `expected ${known.join(", ")}`}`);
  }
  return { origin: { ...identity, kind: "package", preset: name }, packages: [source], path: name, policy };
}
