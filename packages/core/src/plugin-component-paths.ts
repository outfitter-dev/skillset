import {
  getProviderDestinationFormatSnapshot,
  type ProviderDestinationFormatJsonValue,
  type ProviderDestinationFormatSnapshotId,
} from "@skillset/provider-evidence";

import type { TargetName } from "./types";

const PLUGIN_SNAPSHOT_IDS = {
  claude: "claude-plugin",
  codex: "codex-plugin",
  cursor: "cursor-plugin",
} as const satisfies Readonly<
  Record<TargetName, ProviderDestinationFormatSnapshotId>
>;

export interface PluginComponent {
  readonly kind: string;
  readonly manifestField?: string;
  readonly path: string;
}

const isRecord = (
  value: ProviderDestinationFormatJsonValue | undefined
): value is Readonly<Record<string, ProviderDestinationFormatJsonValue>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pluginFormat = (target: TargetName) => {
  const snapshotId = PLUGIN_SNAPSHOT_IDS[target];
  const snapshot = getProviderDestinationFormatSnapshot(snapshotId);
  if (snapshot === undefined || !isRecord(snapshot.format)) {
    throw new Error(
      `skillset: provider snapshot ${snapshotId} has no plugin format`
    );
  }
  return snapshot.format;
};

/** Path given by the provider snapshot, including the legacy Codex format. */
export const pluginManifestDefaultPath = (target: TargetName): string => {
  const { manifest } = pluginFormat(target);
  if (!isRecord(manifest) || typeof manifest.path !== "string") {
    throw new Error(
      `skillset: provider snapshot ${PLUGIN_SNAPSHOT_IDS[target]} has no manifest path`
    );
  }
  return `./${manifest.path}`;
};

export const pluginComponents = (
  target: TargetName
): readonly PluginComponent[] => {
  const snapshotId = PLUGIN_SNAPSHOT_IDS[target];
  const rawComponents = pluginFormat(target).components;
  if (!Array.isArray(rawComponents)) {
    throw new Error(
      `skillset: provider snapshot ${snapshotId} has no plugin component table`
    );
  }

  return rawComponents.map((rawComponent, index) => {
    if (!isRecord(rawComponent)) {
      throw new Error(
        `skillset: provider snapshot ${snapshotId} plugin component ${index} must be an object`
      );
    }
    const kind = rawComponent.kind;
    const defaultPath = rawComponent.defaultPath;
    const manifestField = rawComponent.manifestField;
    if (typeof kind !== "string" || typeof defaultPath !== "string") {
      throw new Error(
        `skillset: provider snapshot ${snapshotId} plugin component ${index} must declare kind and defaultPath`
      );
    }
    if (manifestField !== null && typeof manifestField !== "string") {
      throw new Error(
        `skillset: provider snapshot ${snapshotId} plugin component ${kind} has an invalid manifestField`
      );
    }
    return {
      kind,
      ...(typeof manifestField === "string" ? { manifestField } : {}),
      path: `./${defaultPath}`,
    };
  });
};

export function pluginComponentPath(target: TargetName, kind: string): string {
  return pluginComponent(target, kind).path;
}

/**
 * Cursor's default MCP and hooks paths are already written in the shared
 * package (ADR-0037): `mcp.json` by the Agent Plugins baseline and
 * `hooks/hooks.json` by Claude and Codex, with different bytes. Cursor's
 * manifest takes explicit component paths, so Cursor's own renderings live in
 * its metadata directory instead (SET-687).
 */
const CURSOR_PACKAGE_COMPONENT_PATHS: Readonly<Record<string, string>> = {
  hooks: "./.cursor-plugin/hooks.json",
  mcp: "./.cursor-plugin/mcp.json",
};

/** Where a target's component renders inside the shared plugin package. */
export function pluginPackageComponentPath(
  target: TargetName,
  kind: string
): string {
  const path = pluginComponentPath(target, kind);
  return target === "cursor" ? CURSOR_PACKAGE_COMPONENT_PATHS[kind] ?? path : path;
}

/** {@link pluginPackageComponentPath} without the leading `./`. */
export function pluginPackageComponentFile(
  target: TargetName,
  kind: string
): string {
  return pluginPackageComponentPath(target, kind).replace(/^\.\//u, "");
}

export function pluginComponentManifestField(
  target: TargetName,
  kind: string
): string | undefined {
  return pluginComponent(target, kind).manifestField;
}

function pluginComponent(target: TargetName, kind: string): PluginComponent {
  const component = pluginComponents(target).find(
    (candidate) => candidate.kind === kind
  );
  if (component !== undefined) return component;
  throw new Error(
    `skillset: provider snapshot ${PLUGIN_SNAPSHOT_IDS[target]} has no plugin component ${kind}`
  );
}
