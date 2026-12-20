import {
  listProviderSchemaSnapshots,
  type ProviderSchemaSnapshot,
} from "./schema-snapshots";

/**
 * Repository-relative directory holding the upstream schema bodies that the
 * schema snapshots summarize. Each snapshot owns `<directory>/<snapshot id>/`,
 * and each body is stored byte for byte as fetched, so its sha256 equals the
 * `contentHash` the snapshot records. The snapshot's `fetchedAt` dates it.
 */
export const PROVIDER_SCHEMA_BODY_DIRECTORY = "packages/provider-evidence/schemas";

export interface ProviderSchemaBody {
  readonly contentHash: string;
  readonly file: string;
  readonly snapshotId: string;
  readonly url: string;
}

/**
 * Lists the bodies each snapshot must have on disk: every source of a single
 * JSON Schema snapshot, and every entry of a schema set. A set's directory
 * listing is not stored; its entries carry their own hashes.
 */
export function listProviderSchemaBodies(
  snapshots: readonly ProviderSchemaSnapshot[] = listProviderSchemaSnapshots()
): readonly ProviderSchemaBody[] {
  return snapshots.flatMap((snapshot) => {
    const bodies =
      "entries" in snapshot.summary
        ? snapshot.summary.entries.map((entry) => ({
            contentHash: entry.contentHash,
            file: providerSchemaBodyFile(entry.name),
            snapshotId: snapshot.id,
            url: entry.url,
          }))
        : snapshot.provenance.sources.map((source) => ({
            contentHash: source.contentHash,
            file: providerSchemaBodyFile(source.url),
            snapshotId: snapshot.id,
            url: source.url,
          }));
    const files = new Set<string>();
    for (const body of bodies) {
      if (files.has(body.file)) {
        throw new Error(`skillset: provider schema snapshot ${snapshot.id} stores two bodies as ${body.file}`);
      }
      files.add(body.file);
    }
    return bodies;
  });
}

/** The file name a body is stored under: the last path segment of its URL or entry name. */
export function providerSchemaBodyFile(urlOrName: string): string {
  const path = URL.canParse(urlOrName) ? new URL(urlOrName).pathname : urlOrName;
  const file = path.split("/").at(-1) ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(file)) {
    throw new Error(`skillset: provider schema body name is not a plain file name: ${urlOrName}`);
  }
  return file;
}
