import { lstat, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { JsonRecord, TargetName } from "@skillset/core/internal/types";
import { validateImportNormalizations, type ImportNormalization } from "@skillset/schema";

const NATIVE_AGENTS_DIR = "agents";
const SOURCE_SUBAGENTS_DIR = "subagents";

async function lstatOrUndefined(path: string) {
  return await lstat(path).catch((error: unknown) => {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
}

function manifestHookPaths(value: unknown): readonly string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === "string");
  return [];
}

function declaresHookConfigInAgents(manifests: ReadonlyMap<TargetName, JsonRecord>): boolean {
  for (const manifest of manifests.values()) {
    for (const path of manifestHookPaths(manifest.hooks)) {
      const normalized = path.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
      if (normalized === NATIVE_AGENTS_DIR || normalized.startsWith(`${NATIVE_AGENTS_DIR}/`)) return true;
    }
  }
  return false;
}

/**
 * Move a native plugin's `agents/` directory to canonical `subagents/` source.
 *
 * Plugin agents are provider-native companions: the build renders plugin
 * `subagents/` back to the bundle's `agents/`, so file content and the shipped
 * path are both preserved. Only the source location changes.
 */
export async function normalizeNativePluginAgents(args: {
  readonly sourcePath: string;
  readonly stagingPath: string;
  readonly configDestination: string;
  readonly copiedFiles: string[];
  readonly manifests: ReadonlyMap<TargetName, JsonRecord>;
}): Promise<readonly ImportNormalization[]> {
  if (args.manifests.size === 0) return [];
  // A hook config declared inside agents/ is judged, and refused, by the native
  // hook boundary at its declared path, so leave that layout as written.
  if (declaresHookConfigInAgents(args.manifests)) return [];
  // Copying skips symlinks and empty directories, so judge the original entries.
  const original = await lstatOrUndefined(join(args.sourcePath, NATIVE_AGENTS_DIR));
  if (original === undefined) return [];
  if (!original.isDirectory()) throw new Error(`skillset: native plugin ${NATIVE_AGENTS_DIR} must be a directory of agent files, not a symbolic link or file; remove it or provide an explicit source configuration before importing`);
  if ((await lstatOrUndefined(join(args.sourcePath, SOURCE_SUBAGENTS_DIR))) !== undefined) {
    throw new Error(`skillset: native plugin contains both ${NATIVE_AGENTS_DIR}/ and ${SOURCE_SUBAGENTS_DIR}/; keep one before importing`);
  }
  const prefix = `${NATIVE_AGENTS_DIR}/`;
  const moved = args.copiedFiles.filter((file) => file.startsWith(prefix));
  if (moved.length === 0) return [];
  // Plugin subagent Markdown is template source. A native agent body with
  // template syntax would be evaluated, or fail, instead of shipping as written.
  // The build also rewrites a Markdown body's CRLF line endings, so normalize
  // whole agent files to LF here rather than ship mixed line endings.
  const lineEndingFiles: string[] = [];
  for (const file of moved) {
    if (!file.endsWith(".md")) continue;
    const text = await readFile(join(args.stagingPath, file), "utf8");
    if (text.includes("{{")) {
      throw new Error(`skillset: native plugin agent ${file} contains "{{", which Skillset would read as template syntax in subagents/ source; escape or remove it before importing`);
    }
    if (text.includes("\r\n")) lineEndingFiles.push(file);
  }
  const pluginDestination = dirname(args.configDestination).replaceAll("\\", "/");
  const entries: ImportNormalization[] = [...args.manifests.keys()].map((dialect) => ({
    code: "native.agents-path", dialect,
    source: { path: NATIVE_AGENTS_DIR, pointer: "" },
    destination: { path: `${pluginDestination}/${SOURCE_SUBAGENTS_DIR}`, pointer: "" },
    occurrences: moved.length, fidelity: "unknown",
    evidence: [
      "Copied native plugin agents moved to canonical plugin subagents/ source; the build renders them back to the bundle's agents/ directory, with Markdown agent files normalized to LF line endings.",
      "https://github.com/outfitter-dev/skillset/blob/main/docs/reference/features/agents.md",
    ],
  }));
  const validation = validateImportNormalizations(entries);
  if (!validation.ok) throw new Error(`skillset: native agents normalization evidence is not representable: ${validation.diagnostics.map((item) => item.message).join("; ")}`);
  for (const file of lineEndingFiles) {
    const path = join(args.stagingPath, file);
    await writeFile(path, (await readFile(path, "utf8")).replaceAll("\r\n", "\n"));
  }
  await rename(join(args.stagingPath, NATIVE_AGENTS_DIR), join(args.stagingPath, SOURCE_SUBAGENTS_DIR));
  for (const [index, file] of args.copiedFiles.entries()) {
    if (file.startsWith(prefix)) args.copiedFiles[index] = `${SOURCE_SUBAGENTS_DIR}/${file.slice(prefix.length)}`;
  }
  return entries;
}
