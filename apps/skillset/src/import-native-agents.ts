import { lstat, rename } from "node:fs/promises";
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

/**
 * Move a native plugin's `agents/` directory to canonical `subagents/` source.
 *
 * Plugin agents are provider-native companions: the build renders plugin
 * `subagents/` back to the bundle's `agents/`, so file content and the shipped
 * path are both preserved. Only the source location changes.
 */
export async function normalizeNativePluginAgents(args: {
  readonly stagingPath: string;
  readonly configDestination: string;
  readonly copiedFiles: string[];
  readonly manifests: ReadonlyMap<TargetName, JsonRecord>;
}): Promise<readonly ImportNormalization[]> {
  if (args.manifests.size === 0) return [];
  const staged = await lstatOrUndefined(join(args.stagingPath, NATIVE_AGENTS_DIR));
  if (staged === undefined) return [];
  if (!staged.isDirectory()) throw new Error(`skillset: native plugin ${NATIVE_AGENTS_DIR} must be a directory of agent files; remove it or provide an explicit source configuration before importing`);
  if ((await lstatOrUndefined(join(args.stagingPath, SOURCE_SUBAGENTS_DIR))) !== undefined) {
    throw new Error(`skillset: native plugin contains both ${NATIVE_AGENTS_DIR}/ and ${SOURCE_SUBAGENTS_DIR}/; keep one before importing`);
  }
  const prefix = `${NATIVE_AGENTS_DIR}/`;
  const moved = args.copiedFiles.filter((file) => file.startsWith(prefix));
  if (moved.length === 0) return [];
  const pluginDestination = dirname(args.configDestination).replaceAll("\\", "/");
  const entries: ImportNormalization[] = [...args.manifests.keys()].map((dialect) => ({
    code: "native.agents-path", dialect,
    source: { path: NATIVE_AGENTS_DIR, pointer: "" },
    destination: { path: `${pluginDestination}/${SOURCE_SUBAGENTS_DIR}`, pointer: "" },
    occurrences: moved.length, fidelity: "unknown",
    evidence: [
      "Copied native plugin agents moved to canonical plugin subagents/ source; file content is preserved and the build renders them back to the bundle's agents/ directory.",
      "https://github.com/outfitter-dev/skillset/blob/main/docs/reference/features/agents.md",
    ],
  }));
  const validation = validateImportNormalizations(entries);
  if (!validation.ok) throw new Error(`skillset: native agents normalization evidence is not representable: ${validation.diagnostics.map((item) => item.message).join("; ")}`);
  await rename(join(args.stagingPath, NATIVE_AGENTS_DIR), join(args.stagingPath, SOURCE_SUBAGENTS_DIR));
  for (const [index, file] of args.copiedFiles.entries()) {
    if (file.startsWith(prefix)) args.copiedFiles[index] = `${SOURCE_SUBAGENTS_DIR}/${file.slice(prefix.length)}`;
  }
  return entries;
}
