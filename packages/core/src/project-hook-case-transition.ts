import path from "node:path";

import type { RenderDestination } from "./build-destination";
import { isMissingPathError } from "./fs-existence";
import type { ParsedGeneratedLockItem } from "./generated-lock";
import { prepareRepositoryMutationPath } from "./repository-mutation";
import type { TargetName } from "./types";
import { realpath } from "./workspace-fs";

/** A trusted settings claim can change spelling without claiming a second file. */
export const projectHookCaseTransitions = async (
  placements: readonly {
    readonly outputPath: string;
    readonly target: TargetName;
  }[],
  previous: readonly ParsedGeneratedLockItem[],
  destination: RenderDestination
) => {
  const aliases = new Map<string, string>();
  const retired = new Map<string, string>();
  const resolve = (file: string) =>
    destination.resolvePath(destination.mapPath(file));
  const root = path.dirname(resolve("skillset.lock"));
  const canonical = async (file: string) => {
    const absolute = resolve(file);
    await prepareRepositoryMutationPath(root, absolute, {
      createParents: false,
    });
    try {
      return await realpath(absolute);
    } catch (error) {
      if (isMissingPathError(error)) {
        return;
      }
      throw error;
    }
  };

  await Promise.all(
    placements.map(async ({ outputPath, target }) => {
      const matches = previous.filter(
        (item) =>
          item.kind === "settings-entry" &&
          item.owner !== undefined &&
          "target" in item.owner &&
          item.owner.target === target &&
          item.outputPath?.toLowerCase() === outputPath.toLowerCase()
      );
      if (matches.length > 1) {
        throw new Error(
          `skillset: ambiguous previous settings ownership for ${outputPath}`
        );
      }
      const old = matches[0]?.outputPath;
      if (old === undefined || old === outputPath) {
        return;
      }
      // Hard links have separate directory entries that need independent edits.
      const [from, to] = await Promise.all([
        canonical(old),
        canonical(outputPath),
      ]);
      if (from === undefined) {
        return;
      }
      if (from === to) {
        aliases.set(outputPath, old);
      } else {
        retired.set(old, outputPath);
      }
    })
  );
  return { aliases, retired };
};
