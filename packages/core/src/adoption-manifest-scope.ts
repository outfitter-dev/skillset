import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import type { MigrationFlag } from "@skillset/schema";
import { ISOLATED_OUT_ROOT, type SkillsetBuildResult } from "./build";
import { createInitialMigrationFlag } from "./migration-state-reconcile";
import { compareStrings, isPathInside, resolveInside } from "./path";
import { pluginBundleRoot } from "./plugin-output";
import type { BuildGraph, SourceOrigin } from "./types";
import { isJsonRecord } from "./yaml";

export const MANIFEST_SCOPE_CHANGED_CODE = "adopt.manifest-scope-changed";

/** The native Claude manifest whose `skills` value adds skill directories to the default scan. */
export const CLAUDE_PLUGIN_MANIFEST = ".claude-plugin/plugin.json";

const MANIFEST_MAX_BYTES = 1024 * 1024;

/** Ephemeral capture of a native manifest whose Claude skill membership differs from the plugin's skills. */
export interface ManifestScopeSource {
  /** Workspace-relative path of the imported manifest. */
  readonly path: string;
  /** Workspace-relative path of the owning plugin's `skillset.yaml`. */
  readonly configPath: string;
  /** Plugin-relative path of the manifest. */
  readonly pluginPath: string;
  readonly contentHash: string;
  readonly origin?: SourceOrigin;
  /** Plugin-relative entries of the manifest's `skills` value, without `./` or a trailing slash. */
  readonly listedEntries: readonly string[];
  /** Plugin-relative directories of every imported skill (`<dir>/SKILL.md`). */
  readonly skillDirectories: readonly string[];
  /** Skill directories Claude loads: the default `skills/` scan plus the listed entries. */
  readonly nativeSkills: readonly string[];
}

export interface ManifestScopeFindingSource extends ManifestScopeSource {
  /** Skills the generated package ships that the manifest does not list. */
  readonly widened: readonly string[];
  /** Listed skills the generated package does not ship. */
  readonly narrowed: readonly string[];
}

function digest(content: string): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

/**
 * A scanned directory is one folder holding `SKILL.md` directly, or a
 * directory of `<name>/SKILL.md` folders; deeper skills are not found.
 */
function scanned(directory: string, skill: string): boolean {
  if (skill === directory) return true;
  const prefix = directory === "" ? "" : `${directory}/`;
  return skill.startsWith(prefix) && skill.length > prefix.length && !skill.slice(prefix.length).includes("/");
}

/** Skill discovery stops at the first `SKILL.md`, so nested ones are companions of their skill. */
function primarySkillDirectories(files: readonly string[]): readonly string[] {
  const directories = files
    .filter((path) => path.endsWith("/SKILL.md"))
    .map((path) => path.slice(0, -"/SKILL.md".length))
    .sort(compareStrings);
  return directories.filter((directory) => !directories.some((other) => directory.startsWith(`${other}/`)));
}

/** Claude scans `skills/` by default and adds the manifest's entries to it. */
function claudeLoads(entries: readonly string[], skill: string): boolean {
  return ["skills", ...entries].some((directory) => scanned(directory, skill));
}

function normalizedEntry(value: string): string | undefined {
  let entry = value.trim().replaceAll("\\", "/");
  while (entry.startsWith("./")) entry = entry.slice(2);
  while (entry.endsWith("/")) entry = entry.slice(0, -1);
  if (entry === ".") entry = "";
  // Only literal, plugin-relative entries curate membership; anything else is left unjudged.
  if (entry.startsWith("/") || /^[A-Za-z]:/u.test(entry) || entry.split("/").includes("..") || /[*?[\]{}]/u.test(entry)) return undefined;
  return entry;
}

async function manifestText(pluginRoot: string): Promise<string | undefined> {
  let current = pluginRoot;
  const parts = CLAUDE_PLUGIN_MANIFEST.split("/");
  for (const [index, part] of parts.entries()) {
    current = resolveInside(current, part);
    const entry = await lstat(current).catch(() => undefined);
    if (entry === undefined || entry.isSymbolicLink()) return undefined;
    if (index === parts.length - 1 ? !entry.isFile() || entry.size > MANIFEST_MAX_BYTES : !entry.isDirectory()) return undefined;
  }
  return readFile(current, "utf8");
}

/**
 * Capture the plugin's Claude skill membership when the imported plugin holds
 * skills Claude would not load: neither the default `skills/` scan nor the
 * manifest's `skills` entries reach them.
 */
export async function captureManifestScope(
  pluginRoot: string,
  files: readonly string[],
  source: {
    readonly workspacePath: (pluginPath: string) => string;
    readonly configPath: string;
    readonly origin?: (pluginPath: string) => SourceOrigin | undefined;
  }
): Promise<readonly ManifestScopeSource[]> {
  if (!files.includes(CLAUDE_PLUGIN_MANIFEST)) return [];
  const content = await manifestText(pluginRoot);
  if (content === undefined) return [];
  let manifest: unknown;
  try {
    manifest = JSON.parse(content);
  } catch {
    return [];
  }
  if (!isJsonRecord(manifest)) return [];
  const values: readonly unknown[] = manifest.skills === undefined ? [] : Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills];
  const listedEntries: string[] = [];
  for (const value of values) {
    const entry = typeof value === "string" ? normalizedEntry(value) : undefined;
    if (entry === undefined) return [];
    listedEntries.push(entry);
  }
  const skillDirectories = primarySkillDirectories(files);
  const nativeSkills = skillDirectories.filter((directory) => claudeLoads(listedEntries, directory));
  if (nativeSkills.length === skillDirectories.length) return [];
  const origin = source.origin?.(CLAUDE_PLUGIN_MANIFEST);
  return [{
    path: source.workspacePath(CLAUDE_PLUGIN_MANIFEST),
    configPath: source.configPath,
    pluginPath: CLAUDE_PLUGIN_MANIFEST,
    contentHash: digest(content),
    ...(origin === undefined ? {} : { origin }),
    listedEntries,
    skillDirectories,
    nativeSkills,
  }];
}

/** Only a successful complete render establishes which skills the package ships. */
export function qualifyManifestScopeSources(
  sources: readonly ManifestScopeSource[], graph: BuildGraph, build: Pick<SkillsetBuildResult, "ok" | "data">
): readonly ManifestScopeFindingSource[] {
  if (!build.ok) return [];
  return sources.flatMap((source) => {
    const plugin = graph.plugins.find((item) => resolve(graph.rootPath, item.configPath) === resolve(graph.rootPath, source.configPath));
    if (plugin === undefined || !source.path.endsWith(source.pluginPath)) return [];
    const pluginDirectory = resolve(graph.rootPath, source.path.slice(0, source.path.length - source.pluginPath.length));
    const outputRoot = `${ISOLATED_OUT_ROOT}/${pluginBundleRoot(graph.root.outputs.plugins.claude, "claude", plugin)}/`;
    const packageFiles = build.data.filter((file) => file.path.startsWith(outputRoot));
    // A plugin whose package was not emitted, for example one that disables the target, ships nothing to compare.
    if (packageFiles.length === 0) return [];
    const primary = new Set(source.skillDirectories);
    const shippedSkills = new Set(packageFiles.flatMap((file) => {
      // Only a primary entry `skills/<name>/SKILL.md` is a shipped skill; nested copies are companions.
      if (!/^skills\/[^/]+\/SKILL\.md$/u.test(file.path.slice(outputRoot.length)) || file.sourcePath === undefined) return [];
      const sourcePath = resolve(graph.rootPath, file.sourcePath);
      if (!isPathInside(pluginDirectory, sourcePath)) return [];
      const relativePath = relative(pluginDirectory, sourcePath).replaceAll("\\", "/");
      const skill = relativePath.endsWith("/SKILL.md") ? relativePath.slice(0, -"/SKILL.md".length) : undefined;
      return skill !== undefined && primary.has(skill) ? [skill] : [];
    }));
    const native = new Set(source.nativeSkills);
    const widened = [...shippedSkills].filter((skill) => !native.has(skill)).sort(compareStrings);
    const narrowed = source.nativeSkills.filter((skill) => !shippedSkills.has(skill));
    return widened.length === 0 && narrowed.length === 0 ? [] : [{ ...source, widened, narrowed }];
  });
}

function preview(paths: readonly string[]): string {
  const shown = paths.slice(0, 5).join(", ");
  return paths.length > 5 ? `${shown} and ${paths.length - 5} more` : shown;
}

export function manifestScopeFindings(source: ManifestScopeFindingSource, content: string): readonly MigrationFlag[] {
  if (digest(content) !== source.contentHash) {
    throw new Error(`skillset: ${source.path} changed after manifest scope capture; repeat adoption before recording projection findings.`);
  }
  const changes = [
    ...(source.widened.length === 0 ? [] : [{
      kind: "widened",
      paths: source.widened,
      message: `Claude loads ${source.nativeSkills.length} of the plugin's ${source.skillDirectories.length} skills through the default skills/ scan and ${source.pluginPath}, but the generated package ships ${source.widened.length} more: ${preview(source.widened)}. Skillset packages every skill in the plugin source and cannot yet keep the narrower set, so these would ship to everyone who installs the plugin. If they should not ship, move them out of this plugin, for example into another plugin or the workspace's own skills, or remove them; if they should, add them to the manifest's skills entries.`,
    }]),
    ...(source.narrowed.length === 0 ? [] : [{
      kind: "narrowed",
      paths: source.narrowed,
      message: `Claude loads skills through the default skills/ scan and ${source.pluginPath} that the generated package leaves out: ${preview(source.narrowed)}. Installing the plugin would no longer provide them. Check why the build dropped them, then restore them or remove them from the manifest list.`,
    }]),
  ];
  return changes.map((change) => createInitialMigrationFlag({
    code: MANIFEST_SCOPE_CHANGED_CODE,
    severity: "error",
    disposition: "lossy-unsupported",
    message: change.message,
    source: { path: source.path },
    ...(source.origin === undefined ? {} : { origin: { path: source.origin.path } }),
    fingerprints: { content: digest(content), context: digest(`manifest-scope:${change.kind}:${change.paths.join("\n")}`) },
    placement: { kind: "sidecar", reason: "Native manifests must remain byte-identical." },
    evidence: [
      { summary: `Claude scans skills/ and the ${source.pluginPath} skills entries (${source.listedEntries.join(", ") || "none"}), which reach ${source.nativeSkills.length} skills.` },
      { summary: `Complete successful isolated render ${change.kind === "widened" ? "shipped unlisted" : "left out listed"} skills: ${change.paths.join(", ")}.` },
      ...(source.origin?.repo === undefined ? [] : [{ summary: "Original repository.", reference: source.origin.repo }]),
      ...(source.origin?.ref === undefined ? [] : [{ summary: `Original revision: ${source.origin.ref}.` }]),
    ],
    relatedReportIds: [],
  }));
}
