import { expect, test } from "bun:test";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import { fixture, release, serveArgs, workspaceRoot } from "./fixture";

test("legacy stdio carries the release on resource results after initialization", async () => {
  const built = await fixture();
  const client = new Client(
    { name: "skillset-legacy", version: "1" },
    { versionNegotiation: { mode: "legacy" } }
  );
  try {
    await client.connect(
      new StdioClientTransport({
        args: [...serveArgs, built.file],
        command: process.execPath,
        cwd: workspaceRoot,
        stderr: "pipe",
      })
    );
    expect(client.getNegotiatedProtocolVersion()).toBe("2025-11-25");
    const listing = await client.listResources();
    const metadata = { "sh.skillset/release": release };
    expect(listing._meta).toMatchObject(metadata);
    expect(listing.resources.map(({ uri }) => uri)).toEqual(
      built.manifest.skills.map(({ uri }) => uri)
    );
    const result = await client.readResource({
      uri: "skill://skills/record/SKILL.md",
    });
    expect(result._meta).toMatchObject(metadata);
    expect(result.contents[0]).toMatchObject({
      text: expect.stringContaining("Record a note"),
    });
  } finally {
    await client.close();
  }
});

test("the CLI requires one explicit manifest and never silently binds an invalid HTTP route", async () => {
  const built = await fixture();
  for (const args of [
    [],
    [built.file, "--port", "8080"],
    [built.file, "--http", "/gh/example"],
    [built.file, "--http", "/gh/example/notes", "--port", "65536"],
    [built.file, "--http", "/gh/example/notes", "--host", "0.0.0.0"],
    [built.file, built.file],
  ]) {
    const child = Bun.spawnSync([process.execPath, ...serveArgs, ...args], {
      cwd: workspaceRoot,
      stderr: "pipe",
      stdout: "pipe",
      timeout: 3000,
    });
    expect(child.exitCode).toBe(1);
    expect(child.stdout.byteLength).toBe(0);
    expect(child.stderr.byteLength).toBeGreaterThan(0);
  }
});
