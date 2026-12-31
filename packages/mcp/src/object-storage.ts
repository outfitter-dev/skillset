import { isMcpRelease } from "@skillset/schema";

import { decodeObject, openCatalog, sha256 } from "./catalog";
import type { CatalogSource } from "./catalog";
import { isCollection } from "./http";

/** The read-only subset of an R2 bucket. No vendor runtime or credentials required. */
interface Bucket {
  readonly get: (key: string) => Promise<{
    readonly size: number;
    readonly arrayBuffer: () => Promise<ArrayBuffer>;
  } | null>;
}

/** Resolve a fresh pointer for each request. Blob lookups use that manifest only. */
export const r2CatalogSource =
  (bucket: Bucket): CatalogSource =>
  async (collection) => {
    if (!isCollection(collection)) {
      return;
    }
    const root = collection.slice(1);
    const pointer = await bucket.get(`${root}/live.json`);
    if (!pointer) {
      return;
    }
    const { version, commit, manifestDigest, publishedAt } = decodeObject(
      new Uint8Array(await pointer.arrayBuffer())
    );
    const release = { commit, version };
    if (
      !isMcpRelease(release) ||
      typeof manifestDigest !== "string" ||
      !/^sha256:[0-9a-f]{64}$/u.test(manifestDigest) ||
      typeof publishedAt !== "string" ||
      !Number.isFinite(Date.parse(publishedAt))
    ) {
      throw new Error("Invalid live catalog pointer");
    }
    const revision = await bucket.get(
      `${root}/revisions/${release.version}.json`
    );
    if (!revision) {
      throw new Error("Missing catalog revision");
    }
    const bytes = new Uint8Array(await revision.arrayBuffer());
    if ((await sha256(bytes)) !== manifestDigest) {
      throw new Error("Revision digest mismatch");
    }
    const catalog = openCatalog(bytes, async (file) => {
      const blob = await bucket.get(
        `${root}/blobs/sha256/${file.digest.slice("sha256:".length)}`
      );
      if (!blob || blob.size !== file.size) {
        throw new Error("Missing or incomplete blob");
      }
      return new Uint8Array(await blob.arrayBuffer());
    });
    if (
      catalog.release.commit !== commit ||
      catalog.release.version !== version
    ) {
      throw new Error("Catalog release disagrees with live pointer");
    }
    return catalog;
  };
