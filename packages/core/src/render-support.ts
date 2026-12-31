import { lstat, readdir, readFile, stat } from "./workspace-fs";
import { join, relative } from "node:path";

import { isMcpResourceSegment } from "@skillset/schema";
import { SkillsetFeatureDiagnosticError } from "./operation-result";
import { MISSING_PATH_ENOENT, pathExists } from "./fs-existence";
import { formatGeneratedFileMode, normalizeGeneratedFileMode } from "./generated-file-mode";

import type {
  AppliedTransform,
  ProjectDraftPolicy,
  ProjectionRole,
  RenderedFile,
  SourceOrigin,
  SettingsEntryOwnership,
  TargetName,
} from "./types";
import type { OutputConsumer, OutputOwner } from "./output-plan";

const textEncoder = new TextEncoder();
const COMPILER_ID = "skillset";
const COMPILER_VERSION = "0.1.0";

export const GENERATED_BY = `${COMPILER_ID}@${COMPILER_VERSION}`;
export const WORKSPACE_LOCK_ROOT = ".";

export interface LockItem {
  readonly consumers?: readonly OutputConsumer[];
  /** Raw file digests for served resources, distinct from the aggregate output hash. */
  readonly resourceDigests?: Readonly<Record<string, string>>;
  readonly fileModes: Readonly<Record<string, string>>;
  readonly feature?: string;
  readonly files: readonly string[];
  readonly dependencies?: readonly string[];
  readonly draftOrigin?: "_drafts" | "config" | "status";
  readonly draftPolicy?: ProjectDraftPolicy;
  readonly effectiveName?: string;
  readonly includedSkills?: readonly string[];
  readonly kind:
    | "changelog"
    | "island"
    | "mcp-manifest"
    | "mcp-skill"
    | "plugin"
    | "plugin-feature"
    | "plugin-skill"
    | "project-agent"
    | "rule"
    | "settings-entry"
    | "standalone-skill";
  readonly name: string;
  readonly origin?: string;
  readonly outputHash: string;
  readonly outputPath: string;
  readonly ownedEntries?: readonly SettingsEntryOwnership[];
  readonly owner?: OutputOwner;
  readonly role: ProjectionRole;
  readonly plugin?: string;
  readonly preprocessDependencies?: readonly string[];
  readonly renderInputsHash?: string;
  readonly skippedSkills?: readonly string[];
  readonly skillReferences?: readonly ProjectAgentSkillLockReference[];
  readonly sourceHash: string;
  readonly sourceOrigin?: SourceOrigin;
  readonly sourcePath: string;
  readonly sourcePointer?: string;
  readonly sourceUnit?: string;
  readonly selectionRule?: string;
  readonly shippedSibling?: string;
  readonly targetState?: string;
  readonly transforms?: readonly AppliedTransform[];
  readonly validation?: "opaque-copy" | "structured";
  readonly version?: string;
}


export interface ProjectAgentSkillLockReference {
  readonly authored: string;
  readonly ownership: "managed" | "provider-native";
  readonly rendered: string;
}

export interface LockRoot {
  readonly items: LockItem[];
  readonly target: TargetName | "workspace";
}

export const unservableCatalogFile = (path: string): SkillsetFeatureDiagnosticError =>
  new SkillsetFeatureDiagnosticError({
    code: "mcp-standard",
    featureId: "skills",
    message: "MCP catalogs require regular files and portable names. Remove links and special files, and rename paths with control characters, Windows-reserved names or characters, or trailing spaces or periods.",
    path,
  });

export async function copyPath(
  sourcePath: string,
  targetPath: string,
  catalog = false
): Promise<readonly RenderedFile[]> {
  const stats = catalog ? await lstat(sourcePath) : await stat(sourcePath);
  if (catalog && !stats.isFile() && !stats.isDirectory()) {
    throw unservableCatalogFile(sourcePath);
  }
  if (stats.isFile()) {
    return [await copyFileFromSource(sourcePath, targetPath)];
  }

  const files: RenderedFile[] = [];
  for (const file of await collectFiles(sourcePath, catalog)) {
    files.push(await copyFileFromSource(file, join(targetPath, relative(sourcePath, file))));
  }
  return files;
}

export async function copyFileFromSource(
  sourcePath: string,
  targetPath: string,
  renderedSourcePath?: string
): Promise<RenderedFile> {
  return {
    content: await readFile(sourcePath),
    mode: normalizeGeneratedFileMode((await stat(sourcePath)).mode),
    path: targetPath,
    ...(renderedSourcePath === undefined ? {} : { sourcePath: renderedSourcePath }),
  };
}

export function renderedFileModes(
  outputRoot: string,
  files: readonly RenderedFile[]
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    [...files]
      .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
      .map((file) => [
        normalizeManagedRelativePath(relative(outputRoot, file.path)),
        formatGeneratedFileMode(file.mode),
      ])
  );
}

export function normalizeManagedRelativePath(path: string): string {
  return path.replaceAll("\\", "/");
}

export async function exists(path: string): Promise<boolean> {
  // ENOTDIR is not absence here: a render surface through a non-directory
  // prefix must surface instead of being read as missing content.
  return pathExists(path, { missing: MISSING_PATH_ENOENT, probe: "stat" });
}

export function lockRootsFor(
  lockRoots: Map<string, LockRoot>,
  outputRoot: string,
  target: TargetName | "workspace"
): LockRoot {
  const existing = lockRoots.get(outputRoot);
  if (existing !== undefined) {
    if (existing.target === target) return existing;
    const merged: LockRoot = {
      items: [...existing.items],
      target: "workspace",
    };
    lockRoots.set(outputRoot, merged);
    return merged;
  }
  const created: LockRoot = { items: [], target };
  lockRoots.set(outputRoot, created);
  return created;
}

export function textFile(
  path: string,
  content: string,
  sourcePath?: string
): RenderedFile {
  return sourcePath === undefined
    ? { path, content: textEncoder.encode(content), mode: 0o644 }
    : { path, content: textEncoder.encode(content), mode: 0o644, sourcePath };
}

export async function collectFiles(root: string, catalog = false): Promise<readonly string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0
  )) {
    const path = join(root, entry.name);
    if (catalog && !isMcpResourceSegment(entry.name)) {
      throw unservableCatalogFile(path);
    }
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path, catalog)));
    } else if (entry.isFile() && (catalog || !entry.name.endsWith(".DS_Store"))) {
      files.push(path);
    } else if (catalog) {
      throw unservableCatalogFile(path);
    }
  }
  return files;
}
