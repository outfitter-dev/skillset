import type { ProviderDestinationFormatSnapshotId } from "@skillset/provider-evidence";
import {
  getProviderDestinationFormatSnapshot,
  providerSkillsDirectory,
} from "@skillset/provider-evidence";

import { logicalOutputPath } from "./output-plan";
import { DEFAULT_PLUGIN_OUTPUT_ROOT } from "./plugin-output";
import { targetDescriptor } from "./config";
import { targetNativeSurface } from "./source-unit-selector";
import { targetNames } from "./targets";
import type { TargetName } from "./types";
import { isJsonRecord } from "./yaml";

// Only raw inputs without render roles need these conventional path checks.
// Accept isolated mirrors and the old per-target plugin layout at the root.
const legacyComponent = (
  path: string,
  target: TargetName,
  kind: string
): boolean => {
  const [root, plugin, provider, directory] = path.split("/");
  return (
    root === DEFAULT_PLUGIN_OUTPUT_ROOT &&
    Boolean(plugin) &&
    provider === target &&
    directory === kind
  );
};

export const skillTarget = (path: string): TargetName | undefined => {
  const logical = logicalOutputPath(path);
  if (!logical.endsWith("/SKILL.md")) {
    return undefined;
  }
  return targetNames().find(
    (target) =>
      logical.startsWith(`${providerSkillsDirectory(target)}/`) ||
      legacyComponent(logical, target, "skills")
  );
};

/** The pinned agent and rule formats each name a directory and a file suffix. */
export const matchesProjectFormat = (
  path: string,
  id: ProviderDestinationFormatSnapshotId
): boolean => {
  const snapshot = getProviderDestinationFormatSnapshot(id);
  const format = snapshot?.format;
  const pattern = isJsonRecord(format) ? format.filePattern : undefined;
  if (!snapshot || typeof pattern !== "string" || !pattern.includes("/*.")) {
    throw new Error(`skillset: missing project file pattern for ${id}`);
  }
  const logical = logicalOutputPath(path);
  const [prefix, suffix] = pattern.split("*");
  if (!prefix || !suffix || !logical.endsWith(suffix)) {
    return false;
  }
  if (logical.startsWith(prefix)) {
    return true;
  }
  // Codex project agents have no legacy plugin equivalent.
  return (
    id !== "codex-subagent" &&
    legacyComponent(
      logical,
      snapshot.target,
      id === "cursor-rules" ? "rules" : "agents"
    )
  );
};

const projectNativeFormats = [
  { destination: "agent", id: "claude-subagent" },
  { destination: "agent", id: "codex-subagent" },
  { destination: "agent", id: "cursor-agent" },
  { destination: "rule", id: "cursor-rules" },
] as const satisfies readonly {
  readonly destination: "agent" | "rule";
  readonly id: ProviderDestinationFormatSnapshotId;
}[];

/** Resolve a project-native conformance role from its owner-scoped source identity. */
export const nativeIslandProjectDestination = (
  target: TargetName,
  sourceUnit: string
): "agent" | "rule" | undefined => {
  const separator = sourceUnit.indexOf(":");
  if (separator < 0) return undefined;
  const identity = sourceUnit.slice(0, separator);
  const relativePath = sourceUnit.slice(separator + 1);
  if (
    relativePath.length === 0 ||
    identity !== `${target}.${targetNativeSurface(target, relativePath)}`
  ) {
    return undefined;
  }
  const descriptorPath = `${targetDescriptor(target).projectRoot}/${relativePath}`;
  return projectNativeFormats.find(
    (entry) =>
      getProviderDestinationFormatSnapshot(entry.id)?.target === target &&
      matchesProjectFormat(descriptorPath, entry.id)
  )?.destination;
};
