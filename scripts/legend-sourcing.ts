/**
 * `bun scripts/legend-sourcing.ts watch [--write]`
 *
 * Reads the current release version of every provider in the providers legend
 * and compares it with the recorded one. Exits 1 when a version moved or could
 * not be read, so a scheduled run can open a change. `--write` records what it
 * read.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  watchProviderVersions,
  type ProviderVersionStatus,
  type WatchedProvider,
} from "../packages/provider-evidence/src/legend-sourcing/watch";

const root = path.resolve(import.meta.dir, "..");
const legendPath = path.join(root, "docs/reference/legend/v1/providers.json");
export const recordedVersionsPath = path.join(
  root,
  "packages/provider-evidence/src/legend-sourcing/recorded-versions.json"
);

const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(file, "utf8"));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const VIAS = ["json", "npm", "script", "text"] as const;

const watchedProvider = (entry: unknown): WatchedProvider => {
  if (!isRecord(entry) || !isRecord(entry["version"])) {
    throw new Error("providers legend: a provider has no version pointer");
  }
  const { field, locator, via } = entry["version"];
  const kind = VIAS.find((known) => known === via);
  if (typeof entry["id"] !== "string" || typeof locator !== "string" || kind === undefined) {
    throw new Error("providers legend: malformed provider entry");
  }
  return {
    id: entry["id"],
    version: typeof field === "string" ? { field, locator, via: kind } : { locator, via: kind },
  };
};

const readProviders = async (): Promise<WatchedProvider[]> => {
  const legend = await readJson(legendPath);
  if (!isRecord(legend) || !Array.isArray(legend["providers"])) {
    throw new Error("providers legend: no providers list");
  }
  return legend["providers"].map(watchedProvider);
};

const readRecorded = async (): Promise<Record<string, string>> => {
  const recorded = await readJson(recordedVersionsPath);
  if (!isRecord(recorded)) throw new Error("recorded versions: not an object");
  return Object.fromEntries(
    Object.entries(recorded).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
};

export const renderStatus = (status: ProviderVersionStatus): string => {
  switch (status.status) {
    case "unchanged": {
      return `  = ${status.id} ${status.version}`;
    }
    case "new": {
      return `  + ${status.id} ${status.version}`;
    }
    case "changed": {
      return `  ~ ${status.id} ${status.recorded} -> ${status.version}`;
    }
    case "error": {
      return `  ! ${status.id} ${status.error}`;
    }
    default: {
      const unhandled: never = status;
      throw new Error(`unknown status: ${JSON.stringify(unhandled)}`);
    }
  }
};

const watch = async (write: boolean): Promise<number> => {
  const [providers, recorded] = await Promise.all([readProviders(), readRecorded()]);
  const statuses = await watchProviderVersions(providers, recorded, (url) => fetch(url));
  console.log(`skillset: legend watch read ${statuses.length} provider versions`);
  for (const status of statuses) console.log(renderStatus(status));
  if (write) {
    const next = { ...recorded };
    for (const status of statuses) {
      if (status.status !== "error") next[status.id] = status.version;
    }
    const sorted = Object.fromEntries(
      Object.entries(next).toSorted(([left], [right]) => (left < right ? -1 : 1))
    );
    await writeFile(recordedVersionsPath, `${JSON.stringify(sorted, null, 2)}\n`);
  }
  const settled = statuses.every(
    ({ status }) => status === "unchanged" || (write && status !== "error")
  );
  return settled ? 0 : 1;
};

if (import.meta.main) {
  const [command, ...flags] = process.argv.slice(2);
  if (command !== "watch" || flags.some((flag) => flag !== "--write")) {
    console.error("usage: bun scripts/legend-sourcing.ts watch [--write]");
    process.exit(2);
  }
  process.exit(await watch(flags.includes("--write")));
}
