import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import {
  PROVIDER_SCHEMA_BODY_DIRECTORY,
  PROVIDER_SCHEMA_SNAPSHOT_SCHEMA,
  hashProviderSchemaSnapshot,
  listProviderSchemaBodies,
  listProviderSchemaSnapshots,
  providerSchemaBodyFile,
  type ProviderSchemaSnapshot,
} from "../index";
import { runProviderMaintenance, type ProviderFetch } from "../provider-maintenance";

const repositoryRoot = resolve(import.meta.dir, "../../../..");
const bodyDirectory = join(repositoryRoot, PROVIDER_SCHEMA_BODY_DIRECTORY);
// This summary keeps a reviewed subset of the upstream config keys, so the
// body may add names the summary leaves out, but may not drop or change any.
const CURATED_SUBSET_SUMMARIES = new Set(["codex-config-schema"]);

describe("SET-934 stored upstream schema bodies", () => {
  test("every snapshot source and set entry has a stored body whose hash matches", async () => {
    const bodies = listProviderSchemaBodies();
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      const text = await readFile(join(bodyDirectory, body.snapshotId, body.file), "utf8");
      expect({ file: `${body.snapshotId}/${body.file}`, hash: hashText(text) }).toEqual({
        file: `${body.snapshotId}/${body.file}`,
        hash: body.contentHash,
      });
    }
  });

  test("the body directory holds only bodies the snapshots list", async () => {
    const expected = listProviderSchemaBodies()
      .map((body) => `${body.snapshotId}/${body.file}`)
      .sort();
    const actual: string[] = [];
    for (const folder of await readdir(bodyDirectory, { withFileTypes: true })) {
      expect(folder.isDirectory()).toBe(true);
      for (const file of await readdir(join(bodyDirectory, folder.name))) {
        actual.push(`${folder.name}/${file}`);
      }
    }
    expect(actual.sort()).toEqual(expected);
  });

  test("snapshot summaries derive from the stored bodies", async () => {
    const snapshots = listProviderSchemaSnapshots();
    const responses: Record<string, string> = {};
    for (const body of listProviderSchemaBodies(snapshots)) {
      responses[body.url] = await readFile(join(bodyDirectory, body.snapshotId, body.file), "utf8");
    }
    // A set's directory listing is not stored; serve one built from its entries.
    for (const snapshot of snapshots) {
      if (!("entries" in snapshot.summary)) continue;
      const listingUrl = snapshot.provenance.sources[0]!.url;
      responses[listingUrl] = JSON.stringify(
        snapshot.summary.entries.map((entry) => ({ download_url: entry.url, name: entry.name, type: "file" }))
      );
    }

    const report = await runProviderMaintenance(repositoryRoot, "check", {
      destinationSnapshots: [],
      fetcher: fetchMap(responses),
      schemaSnapshots: snapshots,
    });

    expect(report.errors).toBe(0);
    for (const result of report.schemaResults) {
      const isSet = snapshots.some((snapshot) => snapshot.id === result.id && "entries" in snapshot.summary);
      const unexpected = CURATED_SUBSET_SUMMARIES.has(result.id)
        ? result.summaryChanges.filter((change) => !/^(properties|definitions) added: /u.test(change))
        : result.summaryChanges;
      expect({ id: result.id, unexpected }).toEqual({ id: result.id, unexpected: [] });
      if (!isSet && !CURATED_SUBSET_SUMMARIES.has(result.id)) expect({ id: result.id, status: result.status }).toEqual({ id: result.id, status: "matched" });
    }
  });

  test("update writes fetched bodies beside the snapshot and removes ones no longer listed", async () => {
    const root = await createTestFixtureRoot("skillset-schema-bodies-");
    const schemaPath = join(root, "schema-snapshots.ts");
    const directory = join(root, "schemas");
    const url = "https://example.com/schemas/codex-hooks.json";
    const adopted = schemaBody(["alpha"]);
    const live = schemaBody(["alpha", "beta"]);
    await mkdir(join(directory, "codex-hooks-schema"), { recursive: true });
    await writeFile(join(directory, "codex-hooks-schema", "codex-hooks.json"), adopted);
    await writeFile(join(directory, "codex-hooks-schema", "retired.json"), "{}\n");
    await writeFile(join(directory, "unrelated.txt"), "keep\n");

    const report = await runProviderMaintenance(root, "update", {
      destinationSnapshots: [],
      fetcher: fetchMap({ [url]: live }),
      now: "2026-12-20T12:00:00.000Z",
      schemaBodyDirectory: directory,
      schemaSnapshotPath: schemaPath,
      schemaSnapshots: [schemaSnapshot(adopted, url)],
      write: true,
    });

    expect(report.wrote).toBe(true);
    expect(await readFile(join(directory, "codex-hooks-schema", "codex-hooks.json"), "utf8")).toBe(live);
    expect((await readdir(join(directory, "codex-hooks-schema"))).sort()).toEqual(["codex-hooks.json"]);
    expect(await readFile(join(directory, "unrelated.txt"), "utf8")).toBe("keep\n");
  });

  test("update without write leaves stored bodies alone", async () => {
    const root = await createTestFixtureRoot("skillset-schema-bodies-");
    const directory = join(root, "schemas");
    const url = "https://example.com/schemas/codex-hooks.json";
    const adopted = schemaBody(["alpha"]);
    await mkdir(join(directory, "codex-hooks-schema"), { recursive: true });
    await writeFile(join(directory, "codex-hooks-schema", "codex-hooks.json"), adopted);

    const report = await runProviderMaintenance(root, "update", {
      destinationSnapshots: [],
      fetcher: fetchMap({ [url]: schemaBody(["alpha", "beta"]) }),
      schemaBodyDirectory: directory,
      schemaSnapshotPath: join(root, "schema-snapshots.ts"),
      schemaSnapshots: [schemaSnapshot(adopted, url)],
      write: false,
    });

    expect(report.wrote).toBe(false);
    expect(await readFile(join(directory, "codex-hooks-schema", "codex-hooks.json"), "utf8")).toBe(adopted);
  });

  test("update restores missing or stale bodies even when snapshots already match upstream", async () => {
    const root = await createTestFixtureRoot("skillset-schema-bodies-");
    const schemaPath = join(root, "schema-snapshots.ts");
    const directory = join(root, "schemas");
    const url = "https://example.com/schemas/codex-hooks.json";
    const adopted = schemaBody(["alpha"]);
    const snapshot = schemaSnapshot(adopted, url);
    await mkdir(join(directory, "codex-hooks-schema"), { recursive: true });
    await writeFile(join(directory, "codex-hooks-schema", "codex-hooks.json"), "{}\n");
    await writeFile(join(directory, "codex-hooks-schema", "retired.json"), "{}\n");

    const repaired = await runProviderMaintenance(root, "update", {
      destinationSnapshots: [],
      fetcher: fetchMap({ [url]: adopted }),
      schemaBodyDirectory: directory,
      schemaSnapshotPath: schemaPath,
      schemaSnapshots: [snapshot],
      write: true,
    });

    expect(repaired.schemaChanged).toBe(0);
    expect(repaired.wrote).toBe(true);
    expect(await Bun.file(schemaPath).exists()).toBe(false);
    expect(await readFile(join(directory, "codex-hooks-schema", "codex-hooks.json"), "utf8")).toBe(adopted);
    expect((await readdir(join(directory, "codex-hooks-schema"))).sort()).toEqual(["codex-hooks.json"]);

    const clean = await runProviderMaintenance(root, "update", {
      destinationSnapshots: [],
      fetcher: fetchMap({ [url]: adopted }),
      schemaBodyDirectory: directory,
      schemaSnapshotPath: schemaPath,
      schemaSnapshots: [snapshot],
      write: true,
    });

    expect(clean.schemaChanged).toBe(0);
    expect(clean.wrote).toBe(false);
  });

  test("update leaves the snapshot file untouched when writing schema bodies fails", async () => {
    const root = await createTestFixtureRoot("skillset-schema-bodies-");
    const schemaPath = join(root, "schema-snapshots.ts");
    const blockedDirectory = join(root, "not-a-directory");
    const url = "https://example.com/schemas/codex-hooks.json";
    const adopted = schemaBody(["alpha"]);
    const live = schemaBody(["alpha", "beta"]);
    await writeFile(schemaPath, "previous snapshot\n");
    await writeFile(blockedDirectory, "blocks mkdir\n");

    await expect(
      runProviderMaintenance(root, "update", {
        destinationSnapshots: [],
        fetcher: fetchMap({ [url]: live }),
        schemaBodyDirectory: blockedDirectory,
        schemaSnapshotPath: schemaPath,
        schemaSnapshots: [schemaSnapshot(adopted, url)],
        write: true,
      })
    ).rejects.toThrow();

    expect(await readFile(schemaPath, "utf8")).toBe("previous snapshot\n");
  });

  test("body file names come from the URL path and reject anything but a plain name", () => {
    expect(providerSchemaBodyFile("https://json.schemastore.org/claude-code-settings.json")).toBe(
      "claude-code-settings.json"
    );
    expect(providerSchemaBodyFile("stop.command.input.schema.json")).toBe("stop.command.input.schema.json");
    expect(() => providerSchemaBodyFile("https://example.com/")).toThrow("plain file name");
    expect(() => providerSchemaBodyFile("..")).toThrow("plain file name");
  });
});

function schemaBody(properties: readonly string[]): string {
  return `${JSON.stringify({
    $schema: "http://json-schema.org/draft-07/schema#",
    properties: Object.fromEntries(properties.map((property) => [property, { type: "string" }])),
    required: ["alpha"],
    title: "Codex hooks configuration",
    type: "object",
  })}\n`;
}

function schemaSnapshot(body: string, url: string): ProviderSchemaSnapshot {
  const input = {
    destination: "hooks",
    id: "codex-hooks-schema",
    provenance: {
      contentHash: "",
      fetchedAt: "2026-06-22T12:00:00.000Z",
      rollingLatest: true,
      sources: [{ contentHash: hashText(body), url }],
    },
    schema: PROVIDER_SCHEMA_SNAPSHOT_SCHEMA,
    summary: {
      properties: Object.keys((JSON.parse(body) as { properties: Record<string, unknown> }).properties),
      required: ["alpha"],
      schemaUri: "http://json-schema.org/draft-07/schema#",
      title: "Codex hooks configuration",
      topLevelType: "object",
    },
    target: "codex",
    title: "Codex Hooks JSON Schema",
  } as const satisfies ProviderSchemaSnapshot;
  return { ...input, provenance: { ...input.provenance, contentHash: hashProviderSchemaSnapshot(input) } };
}

function fetchMap(responses: Record<string, string>): ProviderFetch {
  return async (url) => {
    const body = responses[url];
    if (body === undefined) return new Response("missing", { status: 404, statusText: "Not Found" });
    return new Response(body);
  };
}

function hashText(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}
