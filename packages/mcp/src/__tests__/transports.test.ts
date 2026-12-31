import { expect, test } from "bun:test";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import {
  collection,
  digest,
  fixture,
  release,
  serveArgs,
  workspaceRoot,
} from "./fixture";

type Compiled = Awaited<ReturnType<typeof fixture>>;
const protocol = "2026-07-28";

const runConformance = async (
  built: Compiled,
  transport: StdioClientTransport | StreamableHTTPClientTransport
) => {
  const client = new Client(
    { name: "skillset-conformance", version: "1" },
    { versionNegotiation: { mode: { pin: protocol } } }
  );
  try {
    await client.connect(transport);
    expect(client.getNegotiatedProtocolVersion()).toBe(protocol);
    expect(client.getServerVersion()?.version).toBe(
      `${release.version}+${release.commit}`
    );
    expect(client.getInstructions()).toContain("skill://");
    const skills = new SkillsClient(client);
    expect(skills.supported).toBe(true);
    expect(skills.directoryRead).toBe(false);
    const listing = await skills.list();
    const expected = built.manifest.skills;
    expect(expected).toHaveLength(3);
    expect(listing).toMatchObject({
      cacheScope: "public",
      invalid: [],
      ttlMs: 0,
    });
    expect(listing.skills).toEqual(expected);
    const fallback = await client.listResources();
    expect(fallback.resources.map(({ uri }) => uri)).toEqual(
      expected.map(({ uri }) => uri)
    );
    await Promise.all(
      expected.map(async (entry) => {
        const single = await skills.get(entry.uri);
        expect(single).toMatchObject({
          cacheScope: "public",
          skill: entry,
          ttlMs: 0,
        });
        const markdown = await skills.read(single.skill);
        expect(markdown.verified).toBe(true);
        expect(markdown.bytes).toEqual(await built.bytes(entry.uri));
        await Promise.all(
          entry.resources.map(async (file) => {
            const result = await client.readResource({ uri: file.uri });
            expect(result).toMatchObject({ cacheScope: "public", ttlMs: 0 });
            expect(result.contents).toHaveLength(1);
            const [resource] = result.contents;
            if (!resource || resource.uri !== file.uri) {
              throw new Error("Resource identity changed");
            }
            const bytes =
              "text" in resource
                ? new TextEncoder().encode(resource.text)
                : Uint8Array.fromBase64(resource.blob);
            expect(bytes.byteLength).toBe(file.size);
            expect(digest(bytes)).toBe(file.digest);
            expect(bytes).toEqual(await built.bytes(file.uri));
          })
        );
      })
    );
    await expect(
      skills.get("skill://skills/unknown/SKILL.md")
    ).rejects.toThrow();
    await expect(
      client.readResource({
        uri: "skill://skills/record/../../../skillset.yaml",
      })
    ).rejects.toThrow();
    await expect(
      client.readResource({ uri: "skill://skills/record/private.txt" })
    ).rejects.toThrow();
    expect(await Bun.file(built.file).text()).toBe(built.text);
  } finally {
    await client.close();
  }
};

test("the workspace stdio command lists and fetches every compiled resource with the SDK", async () => {
  const built = await fixture();
  await runConformance(
    built,
    new StdioClientTransport({
      args: [...serveArgs, built.file],
      command: process.execPath,
      cwd: workspaceRoot,
      stderr: "pipe",
    })
  );
});

test("the local HTTP entry serves the same inventory to the official Streamable HTTP client", async () => {
  const built = await fixture();
  const child = Bun.spawn(
    [
      process.execPath,
      ...serveArgs,
      built.file,
      "--http",
      collection,
      "--port",
      "0",
    ],
    { cwd: workspaceRoot, stderr: "pipe", stdout: "pipe" }
  );
  try {
    const { value } = await child.stderr.getReader().read();
    const address = new TextDecoder().decode(value).trim();
    expect(address).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/gh\/example\/field-notes$/u
    );
    const url = new URL(address);
    const page = await fetch(`${address}?filter=omit-me`, {
      headers: { accept: "text/html", "x-forwarded-host": "forwarded.invalid" },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("skillset-version")).toBe(release.version);
    expect(page.headers.get("skillset-commit")).toBe(release.commit);
    const html = await page.text();
    expect(html).toContain(address);
    expect(html).toContain("Record field notes.");
    expect(html).toContain("Streamable HTTP");
    expect(html).not.toMatch(/omit-me|forwarded\.invalid/u);
    await runConformance(built, new StreamableHTTPClientTransport(url));
    const probe = await fetch(url, {
      headers: { accept: "text/event-stream" },
    });
    expect(probe.status).toBe(405);
    expect(probe.headers.get("allow")).toContain("POST");
    expect(probe.headers.get("vary")).toContain("Accept");
    expect(probe.headers.get("skillset-version")).toBe(release.version);
    expect(probe.headers.get("skillset-commit")).toBe(release.commit);
    const unknown = await fetch(new URL("/gh/example/missing", url));
    expect(unknown.status).toBe(404);
    const denied = await fetch(url, {
      headers: { Origin: "https://foreign.invalid" },
    });
    expect(denied.status).toBe(403);
  } finally {
    child.kill();
    await child.exited;
  }
});
