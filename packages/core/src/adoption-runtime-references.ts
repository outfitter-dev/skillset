import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { MigrationFlag } from "@skillset/schema";
import { ISOLATED_OUT_ROOT, type SkillsetBuildResult } from "./build";
import { createInitialMigrationFlag } from "./migration-state-reconcile";
import { compareStrings, resolveInside } from "./path";
import { pluginBundleRoot } from "./plugin-output";
import { targetNames } from "./targets";
import type { BuildGraph, SourceOrigin, TargetName } from "./types";

export const RUNTIME_REFERENCE_OMITTED_CODE = "adopt.runtime-reference-omitted";
export const RUNTIME_REFERENCE_DYNAMIC_CODE = "adopt.runtime-reference-dynamic";

/** Every code a runtime reference source can record. */
export const RUNTIME_REFERENCE_CODES: ReadonlySet<string> = new Set([RUNTIME_REFERENCE_OMITTED_CODE, RUNTIME_REFERENCE_DYNAMIC_CODE]);

/** At most this many distinct dynamic paths are reported per file. */
const DYNAMIC_REFERENCE_CAP = 20;
/** Longer dynamic path tokens are cut to this many characters in findings. */
const DYNAMIC_REFERENCE_MAX_LENGTH = 160;

/** Files larger than this are not scanned for references. */
const REFERENCE_SCAN_MAX_BYTES = 1024 * 1024;

/** Prose files may name a file without running it, so they never block. */
const DOCUMENTATION_EXTENSIONS = [".md", ".mdx", ".markdown", ".txt"] as const;

/**
 * Variables a provider sets to the installed plugin's root, plus the portable
 * placeholder (see `PROVIDER_PLACEHOLDERS` in portable-mcp.ts). Any other
 * variable, such as `$HOME`, may point anywhere, so a path after it is not
 * read as package-relative.
 */
const PLUGIN_ROOT_VARIABLES = "(?:CLAUDE_PLUGIN_ROOT|CODEX_PLUGIN_ROOT|CURSOR_PLUGIN_ROOT|PLUGIN_ROOT)";
const ROOT_VARIABLE_PREFIX = String.raw`(?:\$\{${PLUGIN_ROOT_VARIABLES}\}/|\$${PLUGIN_ROOT_VARIABLES}/)`;

/** Any use of a plugin-root variable, which anchors a nested file to the package. */
const NAMES_PLUGIN_ROOT = new RegExp(String.raw`\$\{?${PLUGIN_ROOT_VARIABLES}\b`, "u");

/** A plugin-root variable or `./` that may lead a package-relative path. */
const REFERENCE_ROOT_PREFIX = String.raw`(?:${ROOT_VARIABLE_PREFIX}|\./)?`;

/** Ephemeral capture of one imported plugin file that names other imported files. */
export interface RuntimeReferenceSource {
  /** Workspace-relative path of the referencing source file. */
  readonly path: string;
  /** Workspace-relative path of the owning plugin's `skillset.yaml`. */
  readonly configPath: string;
  /** Plugin-relative path of the referencing file. */
  readonly pluginPath: string;
  readonly contentHash: string;
  readonly origin?: SourceOrigin;
  /** Plugin-relative paths of the imported files this file names. */
  readonly referencedPaths: readonly string[];
  /**
   * The subset named relative to the referencing file's own directory, such as
   * `./helper.js` in `scripts/start.sh`. Every other reference names the package
   * root and must ship at its package path.
   */
  readonly relativePaths?: readonly string[];
  /**
   * The subset named by the path they ship at rather than their source path,
   * such as `agents/reviewer.md` for plugin source `subagents/reviewer.md`.
   */
  readonly shippedNamePaths?: readonly string[];
  /**
   * Package paths this file builds at run time, such as
   * `${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js`. Adoption cannot tell which file
   * such a path names, so it reports them without inventing a dependency.
   */
  readonly dynamicReferences?: readonly string[];
  /**
   * Referenced names that import renamed, keyed by the original plugin-relative
   * path, such as `LICENSE` copied as `LICENSE.txt`. The original name is never
   * shipped, so a reference to it cannot resolve.
   */
  readonly renamedPaths?: Readonly<Record<string, string>>;
}

export interface RuntimeReferenceFindingSource extends RuntimeReferenceSource {
  /** Referenced files a complete successful render left out of the package. */
  readonly omittedPaths: readonly string[];
}

function digest(content: string): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const TOKEN_START = String.raw`(?<![A-Za-z0-9._/-])`;
const TOKEN_END = String.raw`(?![A-Za-z0-9_/-]|\.[A-Za-z0-9])`;

/**
 * A reference is the path as a complete path token. It may follow a root
 * variable such as `${CLAUDE_PLUGIN_ROOT}/` or `./`, but no other path segment,
 * so `vendor/index.js` does not name a root `index.js`, and nothing that
 * extends the name may follow, so `index.js` does not match `index.json`.
 */
const compiled = new Map<string, RegExp>();

/** Patterns are compiled once per path and kind, not once per pair of files. */
function cachedPattern(source: string): RegExp {
  let pattern = compiled.get(source);
  if (pattern === undefined) {
    if (compiled.size >= 4096) compiled.clear();
    pattern = new RegExp(source, "u");
    compiled.set(source, pattern);
  }
  return pattern;
}

function referencePattern(path: string): RegExp {
  return cachedPattern(`${TOKEN_START}${REFERENCE_ROOT_PREFIX}${escapeRegExp(path)}${TOKEN_END}`);
}

/** The same token led only by a root variable, which always names the package root. */
function rootVariablePattern(path: string): RegExp {
  return cachedPattern(`${TOKEN_START}${ROOT_VARIABLE_PREFIX}${escapeRegExp(path)}${TOKEN_END}`);
}

/** The token bare or after `./`, as a path relative to the referencing file's directory. */
function relativePattern(path: string): RegExp {
  return cachedPattern(`${TOKEN_START}(?:\\./)?${escapeRegExp(path)}${TOKEN_END}`);
}

/**
 * A path led by a plugin-root variable, up to the first character that ends a
 * shell word or a quoted string. Only a plugin-root variable is matched, so the
 * path is certainly inside the package.
 */
const ROOT_PATH_TOKEN = new RegExp(String.raw`${ROOT_VARIABLE_PREFIX}[^\s"'\x60;|&<>()]*`, "gu");
/** Characters that make a path depend on run-time values: variables, globs and brace or %VAR% expansion. */
const DYNAMIC_PATH_CHARACTER = /[$*?[{%]/u;

/**
 * A plugin-root variable closed by a quote before its path, as in
 * `"${CLAUDE_PLUGIN_ROOT}"/LICENSE`, or `\"` inside a JSON string. The shell
 * joins the two parts into one word, so the scan does too.
 */
const QUOTED_ROOT = new RegExp(String.raw`(\$\{${PLUGIN_ROOT_VARIABLES}\}|\$${PLUGIN_ROOT_VARIABLES})\\?["']/`, "gu");

function joinQuotedRoots(content: string): string {
  return content.replace(QUOTED_ROOT, "$1/");
}

/** Every plugin-root path token whose remainder depends on run-time values, in full. */
function dynamicPathTokens(content: string): readonly string[] {
  if (!/PLUGIN_ROOT/u.test(content)) return [];
  const tokens: string[] = [];
  for (const match of joinQuotedRoots(content).matchAll(ROOT_PATH_TOKEN)) {
    const token = match[0];
    const prefix = /^\$\{?[A-Z_]+\}?\//u.exec(token)?.[0] ?? "";
    if (DYNAMIC_PATH_CHARACTER.test(token.slice(prefix.length))) tokens.push(token);
  }
  return tokens;
}

/**
 * Plugin-root paths whose remainder depends on run-time values. Literal paths
 * are judged by name elsewhere; these are only reported, never resolved.
 */
export function dynamicPackageReferences(content: string): readonly string[] {
  const found = new Set<string>();
  for (const token of dynamicPathTokens(content)) {
    found.add(token.length > DYNAMIC_REFERENCE_MAX_LENGTH ? `${token.slice(0, DYNAMIC_REFERENCE_MAX_LENGTH)}…` : token);
  }
  return [...found].sort(compareStrings).slice(0, DYNAMIC_REFERENCE_CAP);
}

/**
 * The text that literal names are judged against: quoted roots joined to their
 * paths, and every computed path blanked out, so `${CLAUDE_PLUGIN_ROOT}/LICENSE*`
 * or `.../LICENSE${EXT}` is reported only as dynamic and never as a literal
 * dependency. A separate literal occurrence in the same file still counts.
 */
function literalReferenceText(content: string): string {
  let text = joinQuotedRoots(content);
  for (const token of dynamicPathTokens(content)) text = text.split(token).join(" ".repeat(token.length));
  return text;
}

function packageDirectory(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index + 1);
}

/**
 * A bare or `./` token in a nested file may be module-relative, as in a script
 * importing `./helper.js`: when the referencing file's own directory holds an
 * imported file of that name, the token names that file, not the root one.
 * A root variable always names the package root, and a token relative to the
 * referencing file's directory names the file there.
 */
function namesPackageFile(
  content: string, referencing: string, path: string, packagePaths: ReadonlySet<string>, anchored: boolean
): "package" | "relative" | undefined {
  // Every pattern ends in the file's own name, so a file without it cannot match.
  if (!content.includes(path.slice(path.lastIndexOf("/") + 1))) return undefined;
  const directory = packageDirectory(referencing);
  // A bare or `./` token in a nested file resolves against the working
  // directory, which is the user's project unless the file anchors itself to
  // the package. Only a file that names a plugin-root variable is read as
  // anchored, so a prompt that mentions the user's `AGENTS.md` is not a
  // package dependency. `anchored` is judged on the original content, since
  // the literal text blanks out computed paths such as
  // `${CLAUDE_PLUGIN_ROOT}/${SUBDIR}` along with their root variable.
  const rootReference = rootVariablePattern(path).test(content)
    || (referencePattern(path).test(content)
      && (directory === "" || (!packagePaths.has(`${directory}${path}`) && anchored)));
  if (rootReference) return "package";
  if (directory !== "" && path.startsWith(directory) && relativePattern(path.slice(directory.length)).test(content)) return "relative";
  return undefined;
}

export function isDocumentationPath(path: string): boolean {
  const lower = path.toLowerCase();
  return DOCUMENTATION_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** Provider-scoped source (`_claude/hooks/hooks.json`) lands at the package path without its prefix. */
/** Plugin subagent source ships in the bundle's `agents/` directory, where runtime files name it. */
function shippedPackagePath(pluginPath: string): string | undefined {
  const path = packagePath(pluginPath);
  return path.startsWith("subagents/") ? `agents/${path.slice("subagents/".length)}` : undefined;
}

/** The package path a reference used: the shipped name when it named one, else the source package path. */
function referenceTarget(source: Pick<RuntimeReferenceSource, "shippedNamePaths">, pluginPath: string): string {
  return source.shippedNamePaths?.includes(pluginPath) === true ? (shippedPackagePath(pluginPath) ?? packagePath(pluginPath)) : packagePath(pluginPath);
}

export function packagePath(pluginPath: string): string {
  for (const target of targetNames()) {
    const prefix = `_${target}/`;
    if (pluginPath.startsWith(prefix)) return pluginPath.slice(prefix.length);
  }
  return pluginPath;
}

async function regularFileText(root: string, path: string): Promise<string | undefined> {
  let current = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    current = resolveInside(current, part);
    const entry = await lstat(current);
    if (entry.isSymbolicLink()) return undefined;
    if (index === parts.length - 1) {
      if (!entry.isFile() || entry.size > REFERENCE_SCAN_MAX_BYTES) return undefined;
    } else if (!entry.isDirectory()) return undefined;
  }
  const text = await readFile(current, "utf8");
  // Binary files such as images hold no path references worth judging.
  return text.includes("\u0000") ? undefined : text;
}

/**
 * Inventory which imported non-documentation files name other imported files.
 * This is a literal-token inventory, never a claim about a runtime's search path
 * or dependency closure: dynamic paths are not seen.
 */
export async function captureRuntimeReferences(
  pluginRoot: string,
  files: readonly string[],
  source: {
    readonly workspacePath: (pluginPath: string) => string;
    readonly configPath: string;
    readonly origin?: (pluginPath: string) => SourceOrigin | undefined;
    /** Files import renamed, original plugin-relative path to imported path. */
    readonly renamedFiles?: ReadonlyMap<string, string>;
  }
): Promise<readonly RuntimeReferenceSource[]> {
  const candidates = [...new Set(files)].filter((path) => path !== "skillset.yaml").sort(compareStrings);
  const packagePaths = new Set(candidates.map(packagePath));
  // An original name that is also an imported file still names that file.
  const renamed = [...(source.renamedFiles ?? new Map<string, string>())]
    .filter(([original]) => !packagePaths.has(packagePath(original)))
    .sort(([left], [right]) => compareStrings(left, right));
  const sources: RuntimeReferenceSource[] = [];
  for (const pluginPath of candidates) {
    if (isDocumentationPath(pluginPath)) continue;
    const content = await regularFileText(pluginRoot, pluginPath);
    if (content === undefined) continue;
    const referencing = packagePath(pluginPath);
    const literal = literalReferenceText(content);
    const anchored = NAMES_PLUGIN_ROOT.test(content);
    const referencedPaths: string[] = [];
    const relativePaths: string[] = [];
    const shippedNamePaths: string[] = [];
    for (const path of candidates) {
      if (path === pluginPath) continue;
      let kind = namesPackageFile(literal, referencing, packagePath(path), packagePaths, anchored);
      const shippedName = shippedPackagePath(path);
      if (kind === undefined && shippedName !== undefined) {
        kind = namesPackageFile(literal, referencing, shippedName, packagePaths, anchored);
        if (kind !== undefined) shippedNamePaths.push(path);
      }
      if (kind === undefined) continue;
      referencedPaths.push(path);
      if (kind === "relative") relativePaths.push(path);
    }
    const renamedPaths: Record<string, string> = {};
    for (const [original, imported] of renamed) {
      if (imported === pluginPath) continue;
      if (namesPackageFile(literal, referencing, packagePath(original), packagePaths, anchored) === undefined) continue;
      referencedPaths.push(original);
      renamedPaths[original] = imported;
    }
    const dynamicReferences = dynamicPackageReferences(content);
    if (referencedPaths.length === 0 && dynamicReferences.length === 0) continue;
    const origin = source.origin?.(pluginPath);
    sources.push({
      path: source.workspacePath(pluginPath),
      configPath: source.configPath,
      pluginPath,
      contentHash: digest(content),
      ...(origin === undefined ? {} : { origin }),
      referencedPaths,
      ...(relativePaths.length === 0 ? {} : { relativePaths }),
      ...(shippedNamePaths.length === 0 ? {} : { shippedNamePaths }),
      ...(dynamicReferences.length === 0 ? {} : { dynamicReferences }),
      ...(Object.keys(renamedPaths).length === 0 ? {} : { renamedPaths }),
    });
  }
  return sources;
}

/** Only a successful complete render establishes that a referenced file was left out. */
export function qualifyRuntimeReferenceSources(
  sources: readonly RuntimeReferenceSource[], graph: BuildGraph, build: Pick<SkillsetBuildResult, "ok" | "data">
): readonly RuntimeReferenceFindingSource[] {
  if (!build.ok) return [];
  return sources.flatMap((source) => {
    const plugin = graph.plugins.find((item) => resolve(graph.rootPath, item.configPath) === resolve(graph.rootPath, source.configPath));
    if (plugin === undefined) return [];
    // One shared package per plugin (ADR-0037): the root does not depend on
    // which providers are enabled, and a standards-only render still ships it.
    const outputRoot = `${ISOLATED_OUT_ROOT}/${pluginBundleRoot(graph.root.outputs.plugins.claude, "claude", plugin)}`;
    const byPath = new Map(build.data.map((file) => [file.path, file]));
    const packageFiles = build.data.filter((file) => file.path.startsWith(`${outputRoot}/`));
    // A file the package does not ship cannot fail at runtime for naming another.
    // Provenance decides: a renderer may ship the file under another path, such
    // as a Cursor hook file under `.cursor-plugin/`, and scoped sources for
    // different providers share one package path.
    const renderedPaths = packageFiles
      .filter((file) => file.sourcePath !== undefined && samePath(graph.rootPath, file.sourcePath, source.path))
      .map((file) => file.path);
    const sourcePackagePath = `${outputRoot}/${packagePath(source.pluginPath)}`;
    if (unattributedShipment(byPath.get(sourcePackagePath), source.pluginPath, plugin.targets)) renderedPaths.push(sourcePackagePath);
    if (renderedPaths.length === 0) return [];
    const relative = new Set(source.relativePaths ?? []);
    const sourceDirectory = packageDirectory(packagePath(source.pluginPath));
    // A root reference resolves only at its package path. A file-relative one
    // resolves beside wherever the referencing file was rendered, so companions
    // that move together (`subagents/` to `agents/`) still resolve.
    const shipped = (pluginPath: string) => {
      const target = referenceTarget(source, pluginPath);
      if (!relative.has(pluginPath)) return byPath.has(`${outputRoot}/${target}`);
      const suffix = target.slice(sourceDirectory.length);
      return renderedPaths.some((rendered) => byPath.has(`${packageDirectory(rendered)}${suffix}`));
    };
    const omittedPaths = source.referencedPaths.filter((path) => !shipped(path));
    return omittedPaths.length === 0 && (source.dynamicReferences ?? []).length === 0 ? [] : [{ ...source, omittedPaths }];
  });
}

/** Without provenance, a shared package path proves shipment only for an unscoped source or an enabled provider's scoped one. */
function unattributedShipment(
  file: { readonly sourcePath?: string } | undefined,
  pluginPath: string,
  targets: Readonly<Record<TargetName, { readonly enabled: boolean }>>
): boolean {
  if (file === undefined || file.sourcePath !== undefined) return false;
  const scope = targetNames().find((target) => pluginPath.startsWith(`_${target}/`));
  return scope === undefined || targets[scope].enabled;
}

function samePath(rootPath: string, left: string, right: string): boolean {
  return resolve(rootPath, left) === resolve(rootPath, right);
}

export function runtimeReferenceFindings(source: RuntimeReferenceFindingSource, content: string): readonly MigrationFlag[] {
  if (digest(content) !== source.contentHash) {
    throw new Error(`skillset: ${source.path} changed after runtime reference capture; repeat adoption before recording projection findings.`);
  }
  const origin = source.origin;
  const originEvidence = [
    ...(origin?.repo === undefined ? [] : [{ summary: "Original repository.", reference: origin.repo }]),
    ...(origin?.ref === undefined ? [] : [{ summary: `Original revision: ${origin.ref}.` }]),
  ];
  const omitted = source.omittedPaths.map((omitted) => {
    const renamedTo = source.renamedPaths?.[omitted];
    return createInitialMigrationFlag({
    code: RUNTIME_REFERENCE_OMITTED_CODE,
    severity: "error",
    disposition: "lossy-unsupported",
    message: renamedTo === undefined
      ? `${source.pluginPath} names ${referenceTarget(source, omitted)}, but the generated package leaves that file out, so the reference will not resolve. Move ${omitted} into a directory the package ships, such as scripts/ or src/, and update the reference, or remove the reference; then verify the command still runs.`
      : `${source.pluginPath} names ${referenceTarget(source, omitted)}, but import renamed that file to ${packagePath(renamedTo)}, so the reference will not resolve. Update the reference to ${packagePath(renamedTo)}, then verify the command still runs.`,
    source: { path: source.path },
    ...(source.origin === undefined ? {} : { origin: { path: source.origin.path } }),
    fingerprints: { content: digest(content), context: digest(`runtime-reference:${omitted}`) },
    placement: { kind: "sidecar", reason: "Runtime files must remain byte-identical." },
    evidence: [
      { summary: `${source.pluginPath} names ${referenceTarget(source, omitted)} as a literal path token; dynamic or computed paths are not inventoried.` },
      ...(renamedTo === undefined ? [] : [{ summary: `Import renamed ${omitted} to ${renamedTo}.` }]),
      { summary: `Complete successful isolated render shipped ${packagePath(source.pluginPath)} but not ${referenceTarget(source, omitted)}.` },
      ...originEvidence,
    ],
    relatedReportIds: [],
    });
  });
  const dynamic = (source.dynamicReferences ?? []).map((reference) => createInitialMigrationFlag({
    code: RUNTIME_REFERENCE_DYNAMIC_CODE,
    severity: "warning",
    disposition: "ambiguous",
    message: `${source.pluginPath} builds the package path ${reference} at run time, so adoption cannot tell which file it needs. Check that every file this path can name ships in the generated package; accept this finding once you have.`,
    source: { path: source.path },
    ...(origin === undefined ? {} : { origin: { path: origin.path } }),
    fingerprints: { content: digest(content), context: digest(`runtime-reference-dynamic:${reference}`) },
    placement: { kind: "sidecar", reason: "Runtime files must remain byte-identical." },
    evidence: [
      { summary: `${source.pluginPath} has a plugin-root path whose remainder holds a variable, glob or expansion; no dependency was inferred from it.` },
      { summary: `Complete successful isolated render shipped ${packagePath(source.pluginPath)}.` },
      ...originEvidence,
    ],
    relatedReportIds: [],
  }));
  return [...omitted, ...dynamic];
}
