import { readFile, stat } from "./workspace-fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";

import { isDeepStrictEqual, promisify } from "node:util";
import { join, posix, relative } from "node:path";
import { getProviderHookEvidence, getProviderRuntimeHookDestination, providerProjectConfigDirectory } from "@skillset/provider-evidence";

import { liveRenderDestination, type RenderDestination } from "./build-destination";
import { gitSafeEnv } from "./git-env";
import { hasWorkspaceReadBoundary } from "./workspace-read-boundary";
import { readString } from "./config";
import type { ParsedGeneratedLockItem } from "./generated-lock";
import { readCurrentGeneratedLockFromDisk } from "./generated-lock-read";
import { supportsGeneratedFileModes } from "./generated-file-mode";
import { hasValidLockProvenance } from "./lock-provenance";
import { projectHookCaseTransitions } from "./project-hook-case-transition";
import { WORKSPACE_LOCK_ROOT } from "./render-support";
import { hashRenderedFiles } from "./rendered-files-hash";
import { targetNames } from "./targets";
import { hashCommand, hashForeignSettings, hashOwnedSettingsEntries } from "./settings-entry";
import { composeSessionStartText, hasCommand } from "./settings-json-edit";
import type { BuildGraph, JsonRecord, JsonValue, RenderedFile, SettingsEntryOwnership, TargetName } from "./types";
import { isJsonRecord } from "./yaml";

const execFile = promisify(execFileCallback);
export const SESSION_START_COMMAND = "npx skillset hooks run session-start";
export const SESSION_START_KEY_PATH = "hooks.SessionStart[*].hooks[*].command";
export const PROJECT_SESSION_START_TARGETS = ["claude", "codex"] as const satisfies readonly TargetName[];
const PROJECT_SESSION_START_TARGET_SET: ReadonlySet<TargetName> = new Set(PROJECT_SESSION_START_TARGETS);
type ProjectSessionStartTarget = (typeof PROJECT_SESSION_START_TARGETS)[number];
const CODEX_START_SOURCES = ["startup", "resume"] as const;

const projectHookFile = (target: ProjectSessionStartTarget, scope: "project" | "local"): string => {
  const directory = providerProjectConfigDirectory(target);
  const destination = getProviderRuntimeHookDestination(target, undefined, scope);
  if (
    directory === undefined || destination.status !== "verified" ||
    posix.dirname(destination.path) !== `<project>/${directory}` ||
    !destination.path.endsWith(".json") || destination.path.includes("\\")
  ) {
    throw new Error(`skillset: no verified ${target} hook file for scope ${scope}`);
  }
  return posix.basename(destination.path);
};

export function isProjectSessionStartTarget(target: TargetName): target is ProjectSessionStartTarget {
  return PROJECT_SESSION_START_TARGET_SET.has(target);
}

/** Portable (`/`) like lock output paths, so previous-lock matches hold on every platform. */
export function projectSessionStartPath(target: ProjectSessionStartTarget, projectRoot = `.${target}`): string {
  return posix.join(projectRoot, projectHookFile(target, "project"));
}

export function projectSessionStartEntry(target: ProjectSessionStartTarget): JsonRecord {
  const evidence = getProviderHookEvidence(target);
  const sessionStart = evidence.events.find((event) => event.name === "SessionStart");
  if (sessionStart === undefined) throw new Error(`skillset: missing ${target} SessionStart evidence`);
  const sources = target === "claude" ? sessionStart.matcherValues : CODEX_START_SOURCES;
  if (sources.some((source) => !sessionStart.matcherValues.includes(source))) {
    throw new Error(`skillset: unsupported ${target} SessionStart matcher`);
  }
  const handler: Record<string, JsonValue> = { type: "command", command: SESSION_START_COMMAND };
  if (target === "codex") {
    const configuredLimit = evidence.outputLimits.find((limit) => limit.field === "additionalContext" && limit.kind === "configured-example");
    if (configuredLimit === undefined) throw new Error("skillset: missing Codex additionalContextLimit evidence");
    handler.additionalContextLimit = configuredLimit.value;
  }
  return {
    matcher: sources.join("|"),
    hooks: [handler],
  };
}

export interface RenderedProjectHook {
  readonly file: RenderedFile;
  readonly managed: boolean;
  readonly ownership: SettingsEntryOwnership;
  readonly renderInputsHash?: string;
  readonly sourceHash: string;
  readonly target: ProjectSessionStartTarget;
}

export interface ProjectSettingsIsland {
  readonly file: RenderedFile;
  readonly sourceHash: string;
}

type PreviousLockItems = readonly ParsedGeneratedLockItem[];

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export async function renderProjectSessionStartHooks(
  graph: BuildGraph,
  sourceIslands: ReadonlyMap<string, ProjectSettingsIsland> = new Map(),
  destination: RenderDestination = liveRenderDestination(graph.rootPath)
): Promise<readonly RenderedProjectHook[]> {
  const placements = PROJECT_SESSION_START_TARGETS.filter(
    (target) => graph.root.targets[target].enabled
  ).map((target): HookPlacement => {
    const projectRoot = readString(graph.root.targets[target].options, "projectRoot") ?? `.${target}`;
    return { outputPath: projectSessionStartPath(target, projectRoot), projectRoot, target };
  });
  const previousLock = await readPreviousLockItems(destination);
  const { aliases, retired } = await projectHookCaseTransitions(placements, previousLock, destination);
  const context: ProjectHookContext = {
    caseSources: new Set([...aliases.values(), ...retired.keys()]),
    destination,
    previousLock,
    sourceIslands,
  };
  const moved = new Set(retired.values());
  const current = await renderCurrentHooks(graph, placements.map((placement) => {
    if (moved.has(placement.outputPath)) return { ...placement, moved: true };
    const previousPath = aliases.get(placement.outputPath);
    return previousPath === undefined ? placement : { ...placement, previousPath };
  }), context);
  // A previously owned entry the graph no longer places (target disabled or
  // projectRoot moved) still has to leave its settings file.
  const reused = new Set(aliases.values());
  const abandoned = await renderRemoveOnly(graph, abandonedPlacements(context.previousLock, placements)
    .filter((placement) => !reused.has(placement.outputPath)), context);
  const roles = new Map<string, "retired" | "current">();
  for (const [from, to] of retired) {
    if (abandoned.some((hook) => hook.file.path === from) && current.some((hook) => hook.file.path === to)) {
      roles.set(from, "retired");
      roles.set(to, "current");
    }
  }
  return [...current, ...abandoned].map((hook) => {
    const settingsCaseRole = roles.get(hook.file.path);
    return settingsCaseRole === undefined ? hook : { ...hook, file: { ...hook.file, settingsCaseRole } };
  });
}

interface HookPlacement {
  /** The prior settings file is a distinct entry with a different spelling. */
  readonly moved?: boolean;
  readonly outputPath: string;
  /** The old spelling of the same directory entry, if it changed. */
  readonly previousPath?: string;
  /** Present only for placements the current graph declares. */
  readonly projectRoot?: string;
  readonly target: ProjectSessionStartTarget;
}

interface ProjectHookContext {
  readonly caseSources: ReadonlySet<string>;
  readonly destination: RenderDestination;
  readonly previousLock: PreviousLockItems;
  readonly sourceIslands: ReadonlyMap<string, ProjectSettingsIsland>;
}

async function renderCurrentHooks(
  graph: BuildGraph,
  placements: readonly HookPlacement[],
  context: ProjectHookContext
): Promise<readonly RenderedProjectHook[]> {
  if (placements.length === 0) return [];
  if (graph.root.compile.sessionStartHook === "off") return renderRemoveOnly(graph, placements, context);
  if (graph.root.compile.sessionStartHook === "auto" && !(await automaticPlacementEnabled(graph, placements, context))) {
    return renderRemoveOnly(graph, placements, context);
  }
  const results = await Promise.all(placements.map((placement) => renderProjectHook(graph, placement, false, context)));
  return results.filter((result): result is RenderedProjectHook => result !== undefined);
}

function abandonedPlacements(
  previousLock: PreviousLockItems,
  placements: readonly HookPlacement[]
): readonly HookPlacement[] {
  const placed = new Set(placements.map((placement) => placement.outputPath));
  const abandoned: HookPlacement[] = [];
  for (const item of previousLock) {
    const { kind, outputPath, owner } = item;
    if (kind !== "settings-entry" || outputPath === undefined || placed.has(outputPath)) continue;
    if (owner === undefined || !("target" in owner) || !isProjectSessionStartTarget(owner.target)) continue;
    abandoned.push({ outputPath, target: owner.target });
  }
  return abandoned;
}

async function renderRemoveOnly(
  graph: BuildGraph,
  placements: readonly HookPlacement[],
  context: ProjectHookContext
): Promise<readonly RenderedProjectHook[]> {
  const rendered: RenderedProjectHook[] = [];
  for (const placement of placements) {
    const result = await renderProjectHook(graph, placement, true, context);
    if (result !== undefined) rendered.push(result);
  }
  return rendered;
}

async function renderProjectHook(
  graph: BuildGraph,
  placement: HookPlacement,
  removeOnly: boolean,
  context: ProjectHookContext
): Promise<RenderedProjectHook | undefined> {
  const { outputPath, projectRoot, target, previousPath = outputPath } = placement;
  if (target === "claude" && projectRoot !== undefined) await assertNoLegacyClaudeSessionStart(graph.rootPath, projectRoot);
  const absolutePath = context.destination.resolvePath(context.destination.mapPath(outputPath));
  const island = context.sourceIslands.get(outputPath);
  const commandHash = hashCommand(SESSION_START_COMMAND);
  const sourceHash = hashBytes(textEncoder.encode(`${relative(graph.rootPath, graph.rootConfigPath)}\0${target}\0${commandHash}${island === undefined ? "" : `\0${hashBytes(island.file.content)}`}`));
  let existing: JsonRecord = {};
  let sourceText = "{}\n";
  let partialSourceHash = "absent";
  let liveBytes: Uint8Array | undefined;
  try {
    const sourceBytes = await readFile(absolutePath);
    liveBytes = sourceBytes;
    partialSourceHash = hashBytes(sourceBytes);
    sourceText = textDecoder.decode(sourceBytes);
    existing = JSON.parse(sourceText) as JsonRecord;
    if (!isJsonRecord(existing)) throw new Error("root must be an object");
  } catch (error) {
    if (!isNotFound(error)) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`skillset: ${outputPath} is not valid JSON: ${message}`);
    }
    if (island !== undefined) {
      sourceText = textDecoder.decode(island.file.content);
      existing = JSON.parse(sourceText) as JsonRecord;
      if (!isJsonRecord(existing)) throw new Error(`skillset: ${outputPath} is not a JSON object`);
    }
  }

  const previousOwnership = previousSettingsOwnership(context.previousLock, previousPath);
  const previous = previousOwnership.settings;
  const previousIsland = previousOwnership.island;
  const islandText = island === undefined ? undefined : textDecoder.decode(island.file.content);
  const existingStat = await stat(absolutePath).catch((error: unknown) => {
    if (isNotFound(error)) return undefined;
    throw error;
  });
  // Match the lock reader on Windows. stat() supplies synthetic permissions
  // there, so an unchanged island must retain its trusted recorded mode.
  const recordedMode = (previous ?? previousIsland)?.fileModes?.[previousPath];
  const mode = supportsGeneratedFileModes()
    ? (existingStat?.mode ?? 0o644) & 0o777
    : Number.parseInt(recordedMode ?? "0644", 8);
  if ((!removeOnly || placement.moved) && island !== undefined && partialSourceHash !== "absent" && previous === undefined && previousOwnership.island === undefined) {
    throw new Error(`skillset: ${outputPath} authored settings island conflicts with an unmanaged live file; reconcile before build`);
  }
  if (previousIsland !== undefined && island !== undefined && liveBytes !== undefined && existingStat !== undefined) {
    if (previousIsland.sourceHash !== island.sourceHash) {
      const liveOutputHash = hashRenderedFiles(WORKSPACE_LOCK_ROOT, [
        { ...island.file, path: previousPath, content: liveBytes, mode },
      ]);
      const cleanHandback = liveOutputHash === previousIsland.outputHash &&
        (previousIsland.renderInputsHash === undefined ||
          hashForeignSettings(liveBytes, commandHash) === previousIsland.renderInputsHash);
      if (!cleanHandback) {
        throw new Error(`skillset: ${outputPath} authored settings island changed alongside its live output; reconcile before build`);
      }
      sourceText = textDecoder.decode(island.file.content);
      existing = JSON.parse(sourceText) as JsonRecord;
    } else if (!removeOnly && previousIsland.renderInputsHash === undefined && sourceText !== islandText) {
      throw new Error(`skillset: ${outputPath} authored settings island differs from its live output; reconcile before enabling SessionStart`);
    }
  }
  if (island !== undefined && partialSourceHash !== "absent" && previous?.sourceHash !== undefined) {
    const liveForeignHash = hashForeignSettings(textEncoder.encode(sourceText), commandHash);
    if (previous.sourceHash !== sourceHash) {
      if (previous.renderInputsHash === undefined || liveForeignHash !== previous.renderInputsHash) {
        throw new Error(`skillset: ${outputPath} has simultaneous authored island and foreign settings edits; reconcile before build`);
      }
      sourceText = textDecoder.decode(island.file.content);
      existing = JSON.parse(sourceText) as JsonRecord;
    }
  }

  if (existing.hooks !== undefined && !isJsonRecord(existing.hooks)) {
    throw new Error(`skillset: ${outputPath} has an unsupported hooks shape; expected an object`);
  }
  const hooks = existing.hooks ?? {};
  if (hooks.SessionStart !== undefined && !Array.isArray(hooks.SessionStart)) {
    throw new Error(`skillset: ${outputPath} has an unsupported hooks.SessionStart shape; expected an array`);
  }
  const session = hooks.SessionStart === undefined ? [] : [...hooks.SessionStart];
  const expected = projectSessionStartEntry(target);
  const matching = session.filter((entry) => hasCommand(entry, SESSION_START_COMMAND));
  const divergent = matching.filter((entry) => !isDeepStrictEqual(entry, expected));
  if (divergent.length > 0) {
    throw new Error(`skillset: ${outputPath} contains a divergent SessionStart command entry`);
  }
  // Once the lock moves, an edit at its previous spelling can no longer be
  // distinguished from a foreign hook. Validate the owned part before moving.
  if (context.caseSources.has(previousPath) && (
    liveBytes === undefined || previous?.ownedEntries === undefined || previous.outputHash === undefined ||
    hashOwnedSettingsEntries(liveBytes, previous.ownedEntries) !== previous.outputHash
  )) {
    throw new Error(`skillset: ${previousPath} has an edited SessionStart entry; reconcile before moving the project root`);
  }
  const continuingHandback = previousIsland?.renderInputsHash !== undefined;
  // Turning the hook off during a move still hands the new file back to its
  // authored island. Pair that creation with the old entry's cleanup.
  if (removeOnly && !(placement.moved && island !== undefined)) {
    if (matching.length === 0 && previous === undefined && !continuingHandback) return undefined;
    if (existingStat === undefined) return undefined;
  }
  const content = composeSessionStartText(sourceText, session, expected, SESSION_START_COMMAND, removeOnly);
  let renderInputsHash: string | undefined;
  if (island !== undefined) {
    renderInputsHash = removeOnly
      ? hashForeignSettings(island.file.content, commandHash)
      : previous?.sourceHash === sourceHash && previous.renderInputsHash !== undefined
        ? previous.renderInputsHash
        : hashForeignSettings(textEncoder.encode(content), commandHash);
  }
  return {
    file: {
      content: textEncoder.encode(content),
      mode,
      partialOwnership: "settings-entry",
      partialSourceHash,
      path: outputPath,
      sourcePath: relative(graph.rootPath, graph.rootConfigPath),
    },
    managed: !removeOnly,
    ...(renderInputsHash === undefined ? {} : { renderInputsHash }),
    sourceHash,
    ownership: {
      commandHash,
      file: outputPath,
      keyPath: SESSION_START_KEY_PATH,
    },
    target,
  };
}

/** Reads the destination's workspace lock once; only trusted items grant previous ownership. */
async function readPreviousLockItems(destination: RenderDestination): Promise<PreviousLockItems> {
  const lockPath = destination.mapPath("skillset.lock");
  const read = await readCurrentGeneratedLockFromDisk(destination.resolvePath(lockPath), {
    logicalPath: lockPath,
    missing: "absent",
    provenance: "inspect",
  });
  if (read.kind === "absent") return [];
  // Untrusted provenance cannot grant previous ownership, but it is not
  // absence of the lock file. Corrupt JSON, shape, and unreadability already
  // failed closed in the disk reader.
  if (!isJsonRecord(read.raw) || !hasValidLockProvenance(read.raw)) return [];
  return read.lock.items;
}

function previousSettingsOwnership(previousLock: PreviousLockItems, outputPath: string): {
  readonly settings: ParsedGeneratedLockItem | undefined;
  readonly island: ParsedGeneratedLockItem | undefined;
} {
  return {
    settings: previousLock.find((item) => item.kind === "settings-entry" && item.outputPath === outputPath),
    island: previousLock.find((item) => item.kind === "island" && item.outputPath === outputPath),
  };
}

function hashBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function assertNoLegacyClaudeSessionStart(rootPath: string, projectRoot: string): Promise<void> {
  const legacyPath = join(projectRoot, projectHookFile("claude", "local"));
  let bytes: string;
  try {
    bytes = await readFile(join(rootPath, legacyPath), "utf8");
  } catch (error) {
    if (isNotFound(error)) return;
    throw error;
  }
  let settings: unknown;
  try {
    settings = JSON.parse(bytes);
  } catch {
    return;
  }
  if (!isJsonRecord(settings) || !isJsonRecord(settings.hooks) || !Array.isArray(settings.hooks.SessionStart)) return;
  if (settings.hooks.SessionStart.some((entry) => hasCommand(entry, SESSION_START_COMMAND))) {
    throw new Error(`skillset: ${legacyPath} still contains the former SessionStart command; remove only that entry before building ${projectSessionStartPath("claude", projectRoot)}`);
  }
}

const ignorePolicyRoot = new AsyncLocalStorage<string>();

/**
 * Render a copy of a workspace with the ignore rules of the workspace itself.
 * A disposable copy has no repository, so Git would call every output root
 * tracked there and `auto` would take the hooks out.
 */
export function withIgnorePolicyOf<T>(rootPath: string, render: () => Promise<T>): Promise<T> {
  return ignorePolicyRoot.run(rootPath, render);
}

async function automaticPlacementEnabled(
  graph: BuildGraph,
  placements: readonly HookPlacement[],
  context: ProjectHookContext
): Promise<boolean> {
  // Git can follow global excludes and config includes outside the workspace,
  // so a bounded inspection replays the last build's recorded decision instead
  // of asking Git or inventing one: placed only when every current placement
  // still has its owned settings entry in the committed lock.
  if (hasWorkspaceReadBoundary()) return lockRecordsPlacements(placements, context.previousLock);
  const skillRoots = targetNames()
    .filter((target) => graph.root.targets[target].enabled)
    .map((target) => graph.root.outputs.skills[target]);
  const ignored = await Promise.all(skillRoots.map((path) => outputRootIsIgnored(graph, path)));
  return ignored.every(Boolean);
}

function lockRecordsPlacements(placements: readonly HookPlacement[], previousLock: PreviousLockItems): boolean {
  const recorded = new Set(
    previousLock
      .filter((item) => item.kind === "settings-entry" && item.outputPath !== undefined)
      .map((item) => item.outputPath)
  );
  return placements.every((placement) => recorded.has(placement.previousPath ?? placement.outputPath));
}

async function outputRootIsIgnored(graph: BuildGraph, path: string): Promise<boolean> {
  try {
    await execFile("git", ["check-ignore", "-q", "--no-index", "--", `${path.replace(/\/$/, "")}/`], {
      cwd: ignorePolicyRoot.getStore() ?? graph.rootPath,
      env: gitSafeEnv(),
    });
    return true;
  } catch {
    return false;
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
