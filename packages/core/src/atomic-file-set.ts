import { prepareRepositoryMutationPath } from "./repository-mutation";
import { trackInterruptibleWork } from "./workspace-transaction-interrupt";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface AtomicFileWrite {
  readonly content: Uint8Array | string;
  readonly path: string;
}

interface AtomicFileSetOptions {
  readonly beforeInstall?: (path: string, index: number) => Promise<void> | void;
  /** Fires after the previous file is kept and before the new one replaces it. */
  readonly beforeReplace?: (path: string, index: number) => Promise<void> | void;
}

interface StagedFile {
  readonly backupPath: string;
  backupKept: boolean;
  installed: boolean;
  readonly nextPath: string;
  readonly path: string;
  readonly stagingPath: string;
}

/**
 * Writes a small set of files and puts every one of them back if any fails.
 *
 * Each destination holds either its previous bytes or its new bytes at every
 * instant: the previous file is kept under a second name beside the staged
 * replacement, and one rename then swaps the replacement in. A process that
 * dies part-way leaves each file whole, old or new, never absent. An
 * interrupt requested by the host stops before the next file and restores
 * the ones already replaced.
 */
export function writeAtomicFileSet(
  workspaceRoot: string,
  writes: readonly AtomicFileWrite[],
  options: AtomicFileSetOptions = {}
): Promise<void> {
  return trackInterruptibleWork(undefined, (checkInterrupt) =>
    writeFileSet(workspaceRoot, writes, options, checkInterrupt)
  );
}

async function writeFileSet(
  workspaceRoot: string,
  writes: readonly AtomicFileWrite[],
  options: AtomicFileSetOptions,
  checkInterrupt: () => void
): Promise<void> {
  // Inspect every destination before staging any member of the transaction.
  const preparedWrites: AtomicFileWrite[] = [];
  for (const write of writes) {
    const prepared = await prepareRepositoryMutationPath(workspaceRoot, write.path, { createParents: false });
    preparedWrites.push({ ...write, path: prepared.path });
  }
  assertUniquePaths(preparedWrites);
  const staged: StagedFile[] = [];
  try {
    for (const write of preparedWrites) staged.push(await stageFile(workspaceRoot, write));
  } catch (error) {
    await cleanupStaging(workspaceRoot, staged);
    throw error;
  }

  try {
    for (const [index, file] of staged.entries()) {
      checkInterrupt();
      await options.beforeInstall?.(file.path, index);
      await prepareRepositoryMutationPath(workspaceRoot, file.path, { createParents: false });
      await prepareRepositoryMutationPath(workspaceRoot, file.nextPath, { createParents: false });
      await prepareRepositoryMutationPath(workspaceRoot, file.backupPath, { createParents: false });
      const existing = await lstat(file.path).catch((error: unknown) => {
        if (isMissing(error)) return undefined;
        throw error;
      });
      if (existing !== undefined) {
        if (!existing.isFile()) throw new Error(`skillset: marketplace output is not a regular file: ${file.path}`);
        await keepPrevious(file.path, file.backupPath);
        file.backupKept = true;
      }
      await options.beforeReplace?.(file.path, index);
      await rename(file.nextPath, file.path);
      file.installed = true;
    }
  } catch (error) {
    const rollbackErrors = await rollback(workspaceRoot, staged);
    if (rollbackErrors.length > 0) {
      throw new Error(
        `skillset: marketplace update failed and rollback failed for ${rollbackErrors.join(", ")}: ${errorMessage(error)}`
      );
    }
    await cleanupStaging(workspaceRoot, staged);
    throw error;
  }

  await cleanupStaging(workspaceRoot, staged);
}

function assertUniquePaths(writes: readonly AtomicFileWrite[]): void {
  const paths = new Set<string>();
  for (const write of writes) {
    if (paths.has(write.path)) throw new Error(`skillset: duplicate marketplace transaction path ${write.path}`);
    paths.add(write.path);
  }
}

async function stageFile(workspaceRoot: string, write: AtomicFileWrite): Promise<StagedFile> {
  const parent = dirname(write.path);
  await prepareRepositoryMutationPath(workspaceRoot, write.path);
  const stagingPath = await mkdtemp(join(parent, ".skillset-marketplace-"));
  const nextPath = join(stagingPath, `${basename(write.path)}.next`);
  try {
    await writeFile(nextPath, write.content);
    // Staging left behind by a killed process must not be swept into a commit.
    await writeFile(join(stagingPath, ".gitignore"), "*\n");
    return {
      backupKept: false,
      backupPath: join(stagingPath, `${basename(write.path)}.previous`),
      installed: false,
      nextPath,
      path: write.path,
      stagingPath,
    };
  } catch (error) {
    await removeStaging(workspaceRoot, stagingPath);
    throw error;
  }
}

async function rollback(workspaceRoot: string, staged: readonly StagedFile[]): Promise<readonly string[]> {
  const failures: string[] = [];
  for (const file of [...staged].reverse()) {
    try {
      if (file.installed || file.backupKept) {
        await prepareRepositoryMutationPath(workspaceRoot, file.path, { createParents: false });
        if (file.backupKept) {
          await prepareRepositoryMutationPath(workspaceRoot, file.backupPath, { createParents: false });
          // One rename puts the previous file back over the replacement.
          if (file.installed) await rename(file.backupPath, file.path);
        } else {
          await rm(file.path, { force: true });
        }
      }
    } catch {
      failures.push(file.path);
    }
  }
  return failures;
}

/**
 * Keeps the destination's current file under a second name without taking it
 * away from its path. Volumes without hard links get a copy.
 */
async function keepPrevious(path: string, backupPath: string): Promise<void> {
  try {
    await link(path, backupPath);
  } catch (error) {
    if (
      !(error instanceof Error && "code" in error &&
        (error.code === "EPERM" || error.code === "ENOTSUP" || error.code === "EOPNOTSUPP"))
    ) {
      throw error;
    }
    await copyFile(path, backupPath, constants.COPYFILE_EXCL);
  }
}

async function cleanupStaging(workspaceRoot: string, staged: readonly StagedFile[]): Promise<void> {
  await Promise.all(staged.map(({ stagingPath }) =>
    removeStaging(workspaceRoot, stagingPath)
  ));
}

async function removeStaging(workspaceRoot: string, stagingPath: string): Promise<void> {
  try {
    await prepareRepositoryMutationPath(workspaceRoot, stagingPath, { createParents: false });
    await rm(stagingPath, { force: true, recursive: true });
  } catch {
    // Leave recovery artifacts in place if their ancestry can no longer be trusted.
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
