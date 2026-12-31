import { expect, test } from "bun:test";

import { createSkillsetHandler, r2CatalogSource } from "../index";
import { collection, digest, fixture, release } from "./fixture";

const encoder = new TextEncoder();
const key = collection.slice(1);
const live = `${key}/live.json`;
const revision = `${key}/revisions/${release.version}.json`;

const blob = (hash: string) => `${key}/blobs/sha256/${hash.slice(7)}`;
const mockBucket = async () => {
  const built = await fixture();
  const objects = new Map<string, Uint8Array>();
  const reads: string[] = [];
  const pointer = {
    ...release,
    manifestDigest: digest(built.text),
    publishedAt: "2026-12-31T12:00:00Z",
  };
  const put = (name: string, data: unknown) =>
    objects.set(name, encoder.encode(JSON.stringify(data)));
  put(live, pointer);
  objects.set(revision, encoder.encode(built.text));
  const files = built.manifest.skills.flatMap((skill) => skill.resources);
  await Promise.all(
    files.map(async (file) =>
      objects.set(blob(file.digest), await built.bytes(file.uri))
    )
  );
  const source = r2CatalogSource({
    get: (name: string) => {
      reads.push(name);
      const item = objects.get(name);
      return Promise.resolve(
        item
          ? {
              arrayBuffer: () => Promise.resolve(new Uint8Array(item).buffer),
              size: item.byteLength,
            }
          : null
      );
    },
  });
  return { built, files, objects, pointer, put, reads, source };
};

test("resolves only the requested live pointer and manifest, then reads blobs by digest", async () => {
  const { built, files, reads, source } = await mockBucket();
  expect(await source("/gh/../escape")).toBeUndefined();
  expect(reads).toEqual([]);
  const catalog = await source(collection);
  expect(catalog?.release).toEqual(release);
  expect(catalog?.skills).toEqual(built.manifest.skills);
  expect(
    await catalog?.read("skill://skills/unknown/SKILL.md")
  ).toBeUndefined();
  expect(reads).toEqual([live, revision]);
  const [file] = files;
  if (!file) {
    throw new Error("Expected an inventory");
  }
  const resource = await catalog?.read(file.uri);
  expect(resource).toMatchObject({ mimeType: "text/markdown" });
  expect(reads).toEqual([live, revision, blob(file.digest)]);
  const response = await createSkillsetHandler({ source }).fetch(
    new Request("https://example.invalid/gh/other/field-notes")
  );
  expect(response.status).toBe(404);
  expect(reads.at(-1)).toBe("gh/other/field-notes/live.json");
});

test("never serves a mixed revision or a corrupt blob, and does not follow unsafe pointer keys", async () => {
  const { files, objects, pointer, put, reads, source } = await mockBucket();
  put(live, { ...pointer, version: "../bad" });
  await expect(source(collection)).rejects.toThrow();
  expect(reads).toEqual([live]);
  put(live, { ...pointer, manifestDigest: `sha256:${"0".repeat(64)}` });
  await expect(source(collection)).rejects.toThrow("digest");
  put(live, { ...pointer, commit: "f".repeat(40) });
  await expect(source(collection)).rejects.toThrow("release");
  put(live, pointer);
  const catalog = await source(collection);
  const [file] = files;
  if (!catalog || !file) {
    throw new Error("Expected an inventory");
  }
  const object = blob(file.digest);
  objects.set(object, new Uint8Array(file.size));
  await expect(catalog.read(file.uri)).rejects.toThrow("integrity");
  objects.delete(object);
  await expect(catalog.read(file.uri)).rejects.toThrow("integrity");
  objects.delete(revision);
  const response = await createSkillsetHandler({ source }).fetch(
    new Request(`https://example.invalid${collection}`)
  );
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain(key);
});
