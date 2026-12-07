/**
 * The watch step: for every provider in the providers legend, read the current
 * release version and compare it with the version last recorded.
 */
import {
  resolveReleaseVersion,
  type SourcingFetch,
  type VersionPointer,
} from "./version";

export interface WatchedProvider {
  readonly id: string;
  readonly version: VersionPointer;
}

/**
 * A `script` pointer names an install script. The pattern that finds the
 * version in it belongs to the provider, so it lives here beside the adapters.
 */
export const scriptVersionPatterns: Readonly<Record<string, RegExp>> = {
  cursor: /downloads\.cursor\.com\/lab\/([0-9][0-9A-Za-z.+_-]*)\//,
};

export type ProviderVersionStatus =
  | { readonly id: string; readonly status: "error"; readonly error: string; readonly recorded?: string }
  | { readonly id: string; readonly status: "changed"; readonly version: string; readonly recorded: string }
  | { readonly id: string; readonly status: "new" | "unchanged"; readonly version: string };

const describe = (
  id: string,
  version: string,
  recorded: string | undefined
): ProviderVersionStatus => {
  if (recorded === undefined) return { id, status: "new", version };
  if (recorded === version) return { id, status: "unchanged", version };
  return { id, recorded, status: "changed", version };
};

export const watchProviderVersions = (
  providers: readonly WatchedProvider[],
  recorded: Readonly<Record<string, string>>,
  fetcher: SourcingFetch
): Promise<ProviderVersionStatus[]> =>
  Promise.all(
    providers.map(async ({ id, version }): Promise<ProviderVersionStatus> => {
      const previous = Object.hasOwn(recorded, id) ? recorded[id] : undefined;
      try {
        const current = await resolveReleaseVersion(
          version,
          fetcher,
          scriptVersionPatterns[id]
        );
        return describe(id, current, previous);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return previous === undefined
          ? { error: message, id, status: "error" }
          : { error: message, id, recorded: previous, status: "error" };
      }
    })
  );
