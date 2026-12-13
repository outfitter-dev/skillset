/**
 * Resolve the Bun interpreter the test sandbox must run.
 *
 * `scripts/test-sandbox.ts` isolates XDG directories, git configuration, and
 * the transpiler cache, then runs tests under this version-scoped interpreter.
 * Native evidence accepts the repository's supported Bun range and records
 * its actual builder version, but the corpus still uses one pin for repeatable
 * outputs and child-process behavior across contributors and CI.
 *
 * This module makes that axis deterministic without touching the contributor's
 * global install: the pinned version is cached under the user cache directory,
 * version-scoped, and resolved per run.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * How the pinned interpreter was obtained for this run.
 *
 * There is deliberately no ambient source. An ambient interpreter that matches
 * the pin is copied into the version-scoped cache and reported as `adopted`,
 * because the directory it came from is not one this repository controls.
 */
export type PinnedBunSource = "adopted" | "cached" | "installed";

export interface PinnedBun {
  /** Absolute path to the interpreter to execute. */
  readonly binPath: string;
  /** Directory holding that interpreter, for PATH precedence. */
  readonly binDir: string;
  /** The version read from `.bun-version`. */
  readonly version: string;
  readonly source: PinnedBunSource;
}

/** Read and validate the repository's pinned Bun version. */
export async function readPin(repoRoot: string): Promise<string> {
  const raw = await readFile(join(repoRoot, ".bun-version"), "utf8");
  const pin = raw.trim();
  if (!/^\d+\.\d+\.\d+$/u.test(pin)) {
    throw new Error(
      `.bun-version must hold a three-part version; found ${JSON.stringify(pin)}`
    );
  }
  return pin;
}

/** Root of the host- and version-scoped interpreter cache. Never the global install. */
export function pinnedBunRoot(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch
): string {
  // test-sandbox replaces inherited XDG roots after resolving the interpreter.
  // Using that ambient value here would write the persistent runtime into a
  // caller-controlled directory that the child must otherwise leave untouched.
  return join(
    homedir(),
    ".cache",
    "skillset",
    "bun",
    `${platform}-${arch}`,
    version
  );
}

const hashFile = async (path: string): Promise<string> => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
};

/** Name of the `bunx` shim beside the interpreter. */
export function pinnedBunxExecutableName(
  platform: NodeJS.Platform = process.platform
): string {
  return platform === "win32" ? "bunx.exe" : "bunx";
}

/**
 * Put a `bunx` beside the pinned interpreter.
 *
 * `bunx` is how `scripts/package-smoke.ts` runs the packed CLI, and it runs
 * inside `bun run check`. A cache root holding only `bun` leaves `bunx` to be
 * resolved from the rest of `PATH`, where it is a symlink to the contested
 * `~/.bun/bin/bun` that every repository's bootstrap overwrites — so pinning
 * the interpreter while leaving `bunx` ambient pins half the runtime and lets
 * the packed-CLI smoke test run under whatever version happens to be installed.
 *
 * Bun dispatches on argv[0], so a link named `bunx` is the whole mechanism;
 * Windows gets a copy because symlinks there need privileges we should not
 * require. Only an owned shim is left alone; stale links and copies are
 * replaced atomically so a cached root cannot fall through to ambient bunx.
 * On Windows the replace retries transient contention on the target; see
 * `replaceWindowsBunx`.
 * The platform argument lets the copy path be exercised on non-Windows CI.
 */
export async function ensurePinnedBunx(
  binDir: string,
  executableName = pinnedBunExecutableName(),
  bunxName = pinnedBunxExecutableName(),
  platform: NodeJS.Platform = process.platform,
  digest = hashFile
): Promise<void> {
  const bunPath = join(binDir, executableName);
  const bunxPath = join(binDir, bunxName);
  if (!(await isExecutable(bunPath))) {
    throw new Error(`pinned Bun interpreter is missing or unusable at ${bunPath}`);
  }
  const isPublished = async () => {
    try {
      return await isPinnedBunx(binDir, executableName, bunxName, platform, digest);
    } catch (error) {
      if (platform === "win32" && isWindowsReplaceContention(error)) {
        throw new WindowsBunxContentionError(`could not inspect pinned bunx at ${bunxPath}`, error);
      }
      throw error;
    }
  };
  if (await isPublished()) {
    return;
  }
  const stagedPath = join(binDir, `${bunxName}.${randomUUID()}.tmp`);
  try {
    if (platform === "win32") {
      await copyFile(join(binDir, executableName), stagedPath);
    } else {
      // Relative, so the link survives the atomic rename that publishes a
      // staging directory into its final cache root. An absolute link would
      // point at the staging path and dangle the moment it is published.
      await symlink(executableName, stagedPath);
    }
    if (platform === "win32") {
      await replaceWindowsBunx(stagedPath, bunxPath, isPublished);
    } else {
      await rename(stagedPath, bunxPath);
    }
  } finally {
    await rm(stagedPath, { force: true }).catch(() => {});
  }
  if (!(await isPublished())) {
    throw new Error(`pinned bunx could not be repaired at ${bunxPath}`);
  }
}

/** Errors Windows returns when another handle blocks replacing a file. */
const WINDOWS_REPLACE_CONTENTION = new Set(["EACCES", "EBUSY", "EPERM"]);
const WINDOWS_REPLACE_ATTEMPTS = 10;

/**
 * Replace a Windows `bunx.exe` with a staged copy.
 *
 * Windows rename over an existing file fails with EPERM while any other
 * handle has the target open, such as a concurrent repair hashing it or a
 * scanner inspecting a new `.exe`, and also when the target is read-only.
 * POSIX rename has neither failure. Retry that contention a bounded number
 * of times, clearing the read-only bit, and stop as soon as `isPublished`
 * reports that a concurrent repair has already put the pinned copy in place.
 * `renameFile` is injectable so the Windows branch can be tested on POSIX.
 */
export async function replaceWindowsBunx(
  stagedPath: string,
  bunxPath: string,
  isPublished: () => Promise<boolean>,
  renameFile: (from: string, to: string) => Promise<void> = rename,
  delay: (milliseconds: number) => Promise<void> = Bun.sleep
): Promise<void> {
  let contention: unknown;
  for (let attempt = 1; ; attempt += 1) {
    if (contention === undefined) {
      try {
        await renameFile(stagedPath, bunxPath);
        return;
      } catch (error) {
        if (!isWindowsReplaceContention(error)) {
          throw error;
        }
        contention = error;
      }
    }
    // Another publisher may have finished. If the same lock also blocks
    // inspection, spend the next attempt checking before mutating anything.
    let published: boolean | undefined;
    try {
      published = await isPublished();
    } catch (error) {
      if (!isWindowsReplaceContention(error)) {
        throw error;
      }
    }
    if (published) {
      return;
    }
    if (attempt >= WINDOWS_REPLACE_ATTEMPTS) {
      throw new WindowsBunxContentionError(
        `could not replace pinned bunx at ${bunxPath} after ${attempt} attempts`,
        contention
      );
    }
    if (published === false) {
      await chmod(bunxPath, 0o755).catch(() => {});
      contention = undefined;
    }
    await delay(50 * attempt);
  }
}

class WindowsBunxContentionError extends Error {
  readonly code: string;

  constructor(operation: string, cause: unknown) {
    const code = errorCode(cause) ?? "UNKNOWN";
    super(
      `${operation} because it remains in use or otherwise locked (${code})`,
      { cause }
    );
    this.name = "WindowsBunxContentionError";
    this.code = code;
  }
}

function isWindowsReplaceContention(error: unknown): boolean {
  const code = errorCode(error);
  return code !== undefined && WINDOWS_REPLACE_CONTENTION.has(code);
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  return typeof error.code === "string" ? error.code : undefined;
}

/** Keep a failed in-place repair visible only when every fallback also fails. */
export function pinnedBunFallbackFailure(
  fallbackFailure: unknown,
  repairFailure: unknown
): unknown {
  if (!(repairFailure instanceof WindowsBunxContentionError)) {
    return fallbackFailure;
  }
  return new AggregateError(
    [repairFailure, fallbackFailure],
    `pinned Bun provisioning failed after bunx repair contention: ${repairFailure.message}; fallback failed: ${errorMessage(fallbackFailure)}`,
    { cause: fallbackFailure }
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Missing entries can be repaired. Other inspection failures say nothing
// about the existing bytes and must not authorize replacement or quarantine.
const absentOrThrow = (error: unknown): false => {
  const code = errorCode(error);
  if (code === "ENOENT" || code === "ENOTDIR") {
    return false;
  }
  throw error;
};

async function isPinnedBunx(
  binDir: string,
  executableName: string,
  bunxName: string,
  platform: NodeJS.Platform,
  digest: typeof hashFile
): Promise<boolean> {
  const bunxPath = join(binDir, bunxName);
  try {
    if (!(await isExecutable(join(binDir, executableName)))) return false;
    const info = await lstat(bunxPath);
    if (platform !== "win32") {
      return info.isSymbolicLink() && (await readlink(bunxPath)) === executableName;
    }
    if (!info.isFile() || info.isSymbolicLink()) return false;
    // A copied Windows launcher has no link target to inspect. Compare its
    // bytes with the pinned interpreter rather than trusting an existing name.
    const [bunHash, bunxHash] = await Promise.all([
      digest(join(binDir, executableName)),
      digest(bunxPath),
    ]);
    return bunHash === bunxHash;
  } catch (error) {
    return absentOrThrow(error);
  }
}

/** Native executable name produced by Bun's platform installer. */
export function pinnedBunExecutableName(
  platform: NodeJS.Platform = process.platform
): string {
  return platform === "win32" ? "bun.exe" : "bun";
}

/** Official version-pinned installer invocation for the current host. */
export function pinnedBunInstallCommand(
  version: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === "win32") {
    return [
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `iex "& {$(irm https://bun.com/install.ps1)} -Version ${version}"`,
    ];
  }
  return [
    "bash",
    "-c",
    `curl -fsSL https://bun.com/install | bash -s -- "bun-v${version}"`,
  ];
}

/** Put the pinned interpreter first without assuming a POSIX PATH separator. */
export function prependExecutablePath(
  binDir: string,
  currentPath: string | undefined,
  separator = delimiter
): string {
  return [binDir, currentPath].filter(Boolean).join(separator);
}

/**
 * Prepend `binDir` to an environment's search path in place.
 *
 * A Windows environment copied out of `process.env` keeps the system's own
 * spelling of the key, usually `Path`. Writing `PATH` beside it would leave two
 * competing keys, and the child would search only `binDir`. On win32 every
 * case variant is folded into one `PATH` entry that keeps the existing value.
 */
export function prependExecutablePathInEnv(
  env: Record<string, string | undefined>,
  binDir: string,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== "win32") {
    env.PATH = prependExecutablePath(binDir, env.PATH);
    return;
  }
  const keys = Object.keys(env).filter((key) => key.toUpperCase() === "PATH");
  const current = keys
    .map((key) => env[key])
    .find((value) => value !== undefined && value !== "");
  for (const key of keys) delete env[key];
  env.PATH = prependExecutablePath(binDir, current, ";");
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return (
      info.isFile() &&
      (process.platform === "win32" || (info.mode & 0o111) !== 0)
    );
  } catch (error) {
    return absentOrThrow(error);
  }
}

/**
 * What probing an interpreter told us.
 *
 * `unusable` and `unavailable` are deliberately different answers. A file that
 * cannot be executed at all is corrupt cache state — an interrupted install
 * leaves exactly that — and must be replaced. A spawn that failed because the
 * machine was momentarily out of processes or descriptors says nothing about
 * the file, and destroying a healthy root on that basis would take another
 * process's interpreter with it.
 */
type InterpreterProbe =
  | { readonly kind: "reported"; readonly version: string }
  | { readonly kind: "unusable" }
  | { readonly kind: "unavailable" };

/**
 * Errors that describe a momentary condition, not the target file.
 *
 * ETXTBSY is the important one: it is what exec returns for a file another
 * process still holds open for writing, which is precisely the window this
 * cache's own concurrent publication opens. Treating it as evidence of a bad
 * interpreter would let one contender quarantine a root that is merely being
 * written by another.
 */
const TRANSIENT_SPAWN_CODES = new Set([
  "EAGAIN",
  "EBUSY",
  "EMFILE",
  "ENFILE",
  "ENOMEM",
  "ETXTBSY",
]);

export function isTransientSpawnFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const { code } = error;
  return typeof code === "string" && TRANSIENT_SPAWN_CODES.has(code);
}

async function probeVersion(binPath: string): Promise<InterpreterProbe> {
  try {
    const child = Bun.spawn({
      cmd: [binPath, "--version"],
      stderr: "ignore",
      stdout: "pipe",
    });
    const text = (await new Response(child.stdout).text()).trim();
    const code = await child.exited;
    if (code === 0 && text.length > 0) {
      return { kind: "reported", version: text };
    }
    // It ran and answered badly. That is a real answer about this file.
    return { kind: "unusable" };
  } catch (error) {
    return isTransientSpawnFailure(error)
      ? { kind: "unavailable" }
      : { kind: "unusable" };
  }
}

async function reportedVersion(binPath: string): Promise<string | null> {
  const probe = await probeVersion(binPath);
  return probe.kind === "reported" ? probe.version : null;
}

async function pathExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false
  );
}

/**
 * Whether a cache root holds the requested interpreter.
 *
 * Valid means the root's content is ours: the root, `bin/`, and `bin/<bun>`
 * are real entries, not links into a mutable install such as `~/.bun/bin`,
 * the interpreter reports `version`, and the owned `bunx` shim sits beside
 * it. Every branch that accepts a root gates on this, so none can hand back
 * a root whose `bunx` falls through to the ambient PATH.
 *
 * `unknown` means inspection or execution could not complete. Callers that
 * replace cache entries must leave the existing root alone.
 */
export type CacheRootState = "valid" | "invalid" | "unknown";

export async function pinnedBunRootState(
  root: string,
  version: string,
  executableName: string,
  platform: NodeJS.Platform = process.platform,
  digest = hashFile
): Promise<CacheRootState> {
  const binDir = join(root, "bin");
  const binPath = join(binDir, executableName);
  try {
    if (!(await isOwnedLayout(root, executableName))) {
      return "invalid";
    }
    const shim = pinnedBunxExecutableName(platform);
    if (!(await isPinnedBunx(binDir, executableName, shim, platform, digest))) {
      return "invalid";
    }
  } catch {
    return "unknown";
  }
  const probe = await probeVersion(binPath);
  if (probe.kind === "unavailable") return "unknown";
  if (probe.kind === "unusable") return "invalid";
  return probe.version === version ? "valid" : "invalid";
}

/**
 * Whether `path` exists and is not a symlink. A path that vanished between
 * checks — a concurrent contender quarantined the root — reads as not owned,
 * so the caller reports `invalid` instead of throwing mid-publication.
 */
async function isOwnedEntry(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return !info.isSymbolicLink();
  } catch (error) {
    return absentOrThrow(error);
  }
}

/**
 * Whether the cache root, its `bin/`, and the interpreter are all real
 * entries. `lstat` follows intermediate links, so each component is checked;
 * ancestors above the root (a linked `~/.cache`) stay allowed.
 */
async function isOwnedLayout(
  root: string,
  executableName: string
): Promise<boolean> {
  const binDir = join(root, "bin");
  for (const path of [root, binDir, join(binDir, executableName)]) {
    if (!(await isOwnedEntry(path))) return false;
  }
  return true;
}

async function isPinnedBunRoot(
  root: string,
  version: string,
  executableName: string
): Promise<boolean> {
  return (await pinnedBunRootState(root, version, executableName)) === "valid";
}

/**
 * Atomically publish a validated staged runtime, replacing stale cache state.
 *
 * Each contender first accepts a valid winner. Invalid targets are renamed out
 * of the way rather than removed in place, so another process never observes a
 * half-rewritten cache root. A contender that loses after quarantine accepts
 * only a winner that reports the requested version.
 */
export async function publishPinnedBunCache(
  version: string,
  staging: string,
  targetRoot: string,
  executableName = pinnedBunExecutableName(),
  delay: (milliseconds: number) => Promise<void> = Bun.sleep
): Promise<void> {
  const stagedState = await pinnedBunRootState(staging, version, executableName);
  if (stagedState === "unknown") {
    throw new Error(
      `could not verify the staged bun-v${version} runtime: it could not be inspected or executed on this host`
    );
  }
  if (stagedState !== "valid") {
    throw new Error(`staged runtime does not report bun-v${version}`);
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const state = await pinnedBunRootState(targetRoot, version, executableName);
    if (state === "valid") return;
    if (state === "unknown") {
      // Re-probe without quarantining a runtime another process may be using.
      await delay(50 * (attempt + 1));
      continue;
    }

    try {
      await rename(staging, targetRoot);
      return;
    } catch {
      const after = await pinnedBunRootState(targetRoot, version, executableName);
      if (after === "valid") return;
      if (after === "unknown") {
        await delay(50 * (attempt + 1));
        continue;
      }
      if (!(await pathExists(targetRoot))) continue;

      const quarantine = `${targetRoot}.invalid-${randomUUID()}`;
      try {
        await rename(targetRoot, quarantine);
      } catch {
        if (await isPinnedBunRoot(targetRoot, version, executableName)) return;
        continue;
      }

      try {
        await rename(staging, targetRoot);
        return;
      } catch (replaceError) {
        if (await isPinnedBunRoot(targetRoot, version, executableName)) return;
        if (!(await pathExists(targetRoot))) {
          await rename(quarantine, targetRoot).catch(() => {});
        }
        throw replaceError;
      } finally {
        await rm(quarantine, { force: true, recursive: true }).catch(() => {});
      }
    }
  }

  const finalState = await pinnedBunRootState(targetRoot, version, executableName);
  if (finalState === "valid") return;
  if (finalState === "unknown") {
    // Distinct from a bad cache: every probe failed for a transient reason, so
    // the root was deliberately left alone. Saying "could not publish" here
    // would send a reader looking for corruption that is not there.
    throw new Error(
      `could not verify bun-v${version} cache at ${targetRoot}: the runtime could not be inspected or executed after repeated attempts, and the existing cache was left untouched`
    );
  }
  throw new Error(`could not publish bun-v${version} cache at ${targetRoot}`);
}

/**
 * Copy an interpreter that already matches the pin into a cache root.
 *
 * Mirrors `installPinnedBun`'s staging and publish steps so both sources land
 * through the same atomic rename, but takes the bytes from an interpreter that
 * is already on this machine instead of the network. The source is resolved
 * through `realpath` first: it is commonly a symlink into a version directory,
 * and copying the link target is what makes the cached copy independent of
 * later writes to the original name.
 *
 * `sourcePath` and `targetRoot` are explicit so the adoption step can be
 * exercised without depending on where the running interpreter happens to live
 * — inside the test sandbox that is already the cache, which would make the
 * property under test vacuously true.
 */
export async function adoptPinnedBun(
  version: string,
  targetRoot: string,
  sourcePath: string = process.execPath
): Promise<void> {
  const parent = join(targetRoot, "..");
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, `skillset-bun-${version}-`));
  try {
    const executableName = pinnedBunExecutableName();
    await mkdir(join(staging, "bin"), { recursive: true });
    const staged = join(staging, "bin", executableName);
    await copyFile(await realpath(sourcePath), staged);
    if (process.platform !== "win32") await chmod(staged, 0o755);
    await ensurePinnedBunx(join(staging, "bin"), executableName);
    await publishPinnedBunCache(version, staging, targetRoot, executableName);
  } finally {
    await rm(staging, { force: true, recursive: true }).catch(() => {});
  }
}

/**
 * Download the pinned interpreter into a version-scoped directory.
 *
 * The official installer writes to `$BUN_INSTALL`, so pointing that at a
 * disposable staging directory keeps the contributor's global Bun untouched.
 * Staging lives next to the versioned cache root so the publish rename stays
 * on one filesystem; POSIX rename cannot move a directory across mounts.
 * The staged tree is renamed into place so a concurrent run never observes a
 * half-written interpreter.
 */
async function installPinnedBun(
  version: string,
  targetRoot: string
): Promise<void> {
  const parent = join(targetRoot, "..");
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, `skillset-bun-${version}-`));
  try {
    const install = Bun.spawn({
      cmd: pinnedBunInstallCommand(version),
      // The official installer can offer to append PATH setup to a writable
      // shell profile when Bun is absent from PATH. This cache install must
      // leave user-level shell configuration alone.
      env: { ...process.env, BUN_INSTALL: staging, SHELL: "/bin/sh" },
      stderr: "inherit",
      stdout: "ignore",
    });
    if ((await install.exited) !== 0) {
      throw new Error(`installer exited non-zero for bun-v${version}`);
    }
    const executableName = pinnedBunExecutableName();
    const staged = join(staging, "bin", executableName);
    if (!(await isExecutable(staged))) {
      throw new Error(`installer produced no interpreter at ${staged}`);
    }
    if (process.platform !== "win32") await chmod(staged, 0o755);
    await ensurePinnedBunx(join(staging, "bin"), executableName);
    await publishPinnedBunCache(version, staging, targetRoot, executableName);
  } finally {
    await rm(staging, { force: true, recursive: true }).catch(() => {});
  }
}

/**
 * Resolve the interpreter for this run.
 *
 * Always returns a path inside the version-scoped cache, never the directory
 * the ambient interpreter happens to live in. That directory is shared: every
 * repository whose agent bootstrap installs a pinned Bun writes the same
 * `~/.bun/bin/bun`, and `scripts/test-sandbox.ts` puts the resolved directory
 * on `PATH` for the whole run. Resolving through it means a bootstrap starting
 * in another repository can change which interpreter this run's subprocesses
 * get, halfway through a gate. That is observed behaviour, not a hypothetical:
 * a timing sample was invalidated when the path changed version mid-run.
 *
 * An ambient interpreter that already matches the pin is still the cheapest
 * correct source, so it is adopted by copy rather than downloaded. The cost is
 * one file copy per version, including in CI where `oven-sh/setup-bun` has
 * already installed `.bun-version` and the previous fast path paid nothing.
 * Measured on an Apple M2 Ultra, adoption of the 61 MB interpreter took a
 * median of 711 ms over five runs (704-736 ms): about 0.17% of a CI job that
 * runs for roughly 419 s, paid once per job on a cold cache and never again on
 * a warm one.
 */
export async function resolvePinnedBun(repoRoot: string): Promise<PinnedBun> {
  const version = await readPin(repoRoot);
  const root = pinnedBunRoot(version);
  const binDir = join(root, "bin");
  const binPath = join(binDir, pinnedBunExecutableName());

  // Roots published before the shim existed hold only the interpreter.
  // Repair them in place first; replacing the root would quarantine an
  // interpreter another process may be running. Validity still requires the
  // shim, so a failed repair cannot let `bunx` fall through to ambient PATH.
  // Never repair through a linked root or bin/: that would rewrite the
  // bunx of whatever install the link points at.
  let bunxRepairFailure: unknown;
  try {
    if (await isOwnedLayout(root, pinnedBunExecutableName())) {
      await ensurePinnedBunx(binDir);
    }
  } catch (error) {
    if (error instanceof WindowsBunxContentionError) {
      bunxRepairFailure = error;
    }
  }
  if (await isPinnedBunRoot(root, version, pinnedBunExecutableName())) {
    return { binDir, binPath, source: "cached", version };
  }

  if (Bun.version === version) {
    // A failed adoption is not fatal: another process may have published the
    // same version first, and otherwise the installer below still resolves it.
    await adoptPinnedBun(version, root).catch(() => {});
    if (await isPinnedBunRoot(root, version, pinnedBunExecutableName())) {
      return { binDir, binPath, source: "adopted", version };
    }
  }

  try {
    await installPinnedBun(version, root);
  } catch (error) {
    throw pinnedBunFallbackFailure(error, bunxRepairFailure);
  }
  const observed = await reportedVersion(binPath);
  if (observed !== version) {
    const failure = new Error(
      `pinned Bun ${version} could not be provisioned at ${binPath}; ` +
        `the interpreter there reports ${observed ?? "nothing"}. ` +
        `Ambient Bun is ${Bun.version}.`
    );
    throw pinnedBunFallbackFailure(failure, bunxRepairFailure);
  }
  return { binDir, binPath, source: "installed", version };
}
