import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { workspaceChangeFile } from "@skillset/core";
import { publishAtomicFile } from "@skillset/core/internal/atomic-file-publication";
import { resolveRepoOperationalCachePath } from "@skillset/core/internal/operational-cache";
import { resolveInside } from "@skillset/core/internal/path";
import type { SkillsetOptions } from "@skillset/core/internal/types";

/**
 * Remembers that a release is recorded but its generated output is not built.
 *
 * The build is the last step of `release apply` and runs after the pending
 * change files are gone, so a process that ends during it leaves no pending
 * entry to say what is missing. The marker sits in the operational cache and
 * names the release records it was written for: once those move on, for
 * example on another branch, it no longer applies.
 */
export async function markUnfinishedReleaseBuild(
  rootPath: string,
  options: SkillsetOptions
): Promise<void> {
  const path = markerPath(rootPath, options);
  // Without a writable cache the release still applies; only the reminder is lost.
  await mkdir(dirname(path), { recursive: true })
    .then(async () => publishAtomicFile(path, await releaseRecordsDigest(rootPath, options)))
    .catch(() => undefined);
}

export async function releaseBuildIsUnfinished(
  rootPath: string,
  options: SkillsetOptions
): Promise<boolean> {
  const marked = await readFile(markerPath(rootPath, options), "utf8").catch(() => undefined);
  return marked !== undefined && marked === (await releaseRecordsDigest(rootPath, options));
}

export async function clearUnfinishedReleaseBuild(
  rootPath: string,
  options: SkillsetOptions
): Promise<void> {
  await rm(markerPath(rootPath, options), { force: true }).catch(() => undefined);
}

function markerPath(rootPath: string, options: SkillsetOptions): string {
  return join(
    resolveRepoOperationalCachePath(rootPath, options.xdg ?? {}),
    "release",
    "unfinished-build"
  );
}

async function releaseRecordsDigest(rootPath: string, options: SkillsetOptions): Promise<string> {
  const digest = createHash("sha256");
  for (const name of ["history.jsonl", "releases.jsonl", "state.json"]) {
    const path = resolveInside(rootPath, workspaceChangeFile(options.sourceDir, name));
    const content = await readFile(path).catch(() => Buffer.alloc(0));
    digest.update(`${name}\0${content.length}\0`).update(content);
  }
  return digest.digest("hex");
}
