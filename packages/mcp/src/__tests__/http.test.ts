import { expect, test } from "bun:test";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
} from "@modelcontextprotocol/server";

import { filesystemCatalog } from "../filesystem";
import { createSkillsetHandler } from "../index";
import { serveCatalogStdio } from "../stdio";
import { collection, fixture, release } from "./fixture";

const deny = () => Promise.resolve(false);
const address = `https://example.invalid${collection}`;
const clientInfo = { name: "skillset-wire-test", version: "1.0" };
const revision = "2026-07-28";
const rpc = (method: string, uri?: string) =>
  new Request(address, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method,
      params: {
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: revision,
          [CLIENT_INFO_META_KEY]: clientInfo,
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
        uri,
      },
    }),
    headers: {
      accept: "application/json, text/event-stream, text/html",
      "content-type": "application/json",
      "mcp-method": method,
      "mcp-protocol-version": revision,
      ...(method === "resources/read" && uri ? { "mcp-name": uri } : {}),
    },
    method: "POST",
  });
const setup = async () => {
  const built = await fixture();
  const catalog = await filesystemCatalog(built.file);
  const source = (path: string) =>
    Promise.resolve(path === collection ? catalog : undefined);
  return { catalog, source };
};

test("wire metadata identifies the release on discovery, listing, getting, reading and failures", async () => {
  const { source } = await setup();
  const handler = createSkillsetHandler({ source });
  const skill = "skill://skills/record/SKILL.md";
  const requests = [
    rpc("server/discover"),
    rpc("skills/list"),
    rpc("skills/get", skill),
    rpc("resources/list"),
    rpc("resources/read", skill),
  ];
  const results = await Promise.all(
    requests.map(async (request) => {
      const response = await handler.fetch(request);
      expect(response.status).toBe(200);
      expect(response.headers.get("vary")).toContain("Accept");
      expect(response.headers.get("content-type")).toContain(
        "application/json"
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("skillset-version")).toBe(release.version);
      expect(response.headers.get("skillset-commit")).toBe(release.commit);
      const { result } = (await response.json()) as { result: unknown };
      expect(result).toMatchObject({
        _meta: {
          [SERVER_INFO_META_KEY]: {
            version: `${release.version}+${release.commit}`,
          },
        },
        resultType: "complete",
        ttlMs: 0,
      });
      return result;
    })
  );
  expect(results[0]).toMatchObject({
    capabilities: { extensions: { "io.modelcontextprotocol/skills": {} } },
    instructions: expect.stringContaining("skill://"),
  });
  expect(results[0]).not.toHaveProperty([
    "capabilities",
    "extensions",
    "io.modelcontextprotocol/skills",
    "directoryRead",
  ]);
  expect(results[0]).not.toHaveProperty("capabilities.tools");
  for (const result of [results[1], results[2], results[4]]) {
    expect(result).toMatchObject({ cacheScope: "public" });
  }
  const missing = await handler.fetch(
    rpc("resources/read", "skill://skills/record/secret")
  );
  expect(missing.headers.get("skillset-commit")).toBe(release.commit);
  const payload = await missing.json();
  expect(payload).toHaveProperty("error");
});

test.each(["browser", "client"] as const)(
  "one collection URL keeps HTML, probes and MCP separate with the %s first",
  async (first) => {
    const { catalog, source } = await setup();
    const handler = createSkillsetHandler({ source });
    const request = async (input: Request) => {
      const response = await handler.fetch(input);
      expect(response.headers.get("vary")).toContain("Accept");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("skillset-version")).toBe(release.version);
      expect(response.headers.get("skillset-commit")).toBe(release.commit);
      return response;
    };
    const get = (accept: string, extra: Record<string, string> = {}) =>
      request(new Request(address, { headers: { accept, ...extra } }));
    const visit = async () => {
      const browser = await get("text/html,application/xhtml+xml");
      expect(browser.status).toBe(200);
      expect(browser.headers.get("content-type")).toContain("text/html");
      expect(browser.headers.get("content-security-policy")).toContain(
        "default-src 'none'"
      );
      const html = await browser.text();
      expect(html).toContain(collection);
      expect(html).toContain(`Version <code>${release.version}</code>`);
      expect(html.indexOf(release.version)).toBeLessThan(html.indexOf("<h3>"));
      expect(html).toContain(release.commit);
      expect(html).toContain("Streamable HTTP");
      for (const skill of catalog.skills) {
        expect(html).toContain(skill.frontmatter.name);
        expect(html).toContain(skill.frontmatter.description);
        expect(html).toContain(skill.uri);
      }
    };
    const connect = async () => {
      const probes = await Promise.all([
        get("text/event-stream"),
        get("text/html, text/event-stream"),
        get("text/event-stream, text/html;q=0.8"),
        get("*/*"),
        get("text/html;q=0.0, application/json"),
        get("text/html", { "mcp-protocol-version": revision }),
        get("text/html", { "mcp-method": "skills/list" }),
        get("text/html", { "last-event-id": "1" }),
        get("text/html", { "mcp-session-id": "1" }),
      ]);
      for (const probe of probes) {
        expect(probe.status).toBe(405);
        expect(probe.headers.get("allow")).toContain("POST");
        expect(probe.headers.get("content-type")).toContain("text/plain");
      }
      const listing = await request(rpc("skills/list"));
      expect(listing.status).toBe(200);
      expect(listing.headers.get("content-type")).toContain("application/json");
      expect(await listing.json()).toMatchObject({
        result: { skills: catalog.skills },
      });
    };
    const [start, alternate] =
      first === "browser" ? [visit, connect] : [connect, visit];
    await start();
    await alternate();
    await start();
  }
);

test("the directory treats catalog text as data and keeps request details out of the page", async () => {
  const { catalog } = await setup();
  const description = '</summary><img src=x onerror="alert(1)"> & notes';
  const handler = createSkillsetHandler({
    source: () =>
      Promise.resolve({
        ...catalog,
        read: () => {
          throw new Error("A page must not open skill content");
        },
        skills: catalog.skills.map((skill) => ({
          ...skill,
          frontmatter: { ...skill.frontmatter, description },
        })),
      }),
  });
  const response = await handler.fetch(
    new Request(`https://untrusted.invalid${collection}?session=omit-me`, {
      headers: {
        accept: "text/html",
        host: "other.invalid",
        "x-forwarded-host": "forwarded.invalid",
      },
    })
  );
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("&lt;/summary&gt;&lt;img");
  expect(html).toContain("&amp; notes");
  expect(html).not.toMatch(/<img|<script|\.invalid|omit-me/iu);
});

test("the authorization hook gates both transports before discovery, reads or a page", async () => {
  const { catalog, source } = await setup();
  let lookups = 0;
  const handler = createSkillsetHandler({
    authorize: deny,
    source: (path) => {
      lookups += 1;
      return source(path);
    },
  });
  const responses = await Promise.all(
    [
      rpc("skills/list"),
      rpc("resources/read", "skill://skills/record/SKILL.md"),
      new Request(address, { headers: { accept: "text/html" } }),
    ].map(handler.fetch)
  );
  expect(lookups).toBe(0);
  for (const response of responses) {
    expect(response.status).toBe(403);
    expect(response.headers.has("skillset-version")).toBe(false);
  }
  const admitted = createSkillsetHandler({
    authorize: (_request, path) => Promise.resolve(path === collection),
    source,
  });
  const listing = await admitted.fetch(rpc("skills/list"));
  const content = await listing.json();
  expect(content).toMatchObject({ result: { cacheScope: "private" } });
  const broken = createSkillsetHandler({
    authorize: () => Promise.reject(new Error("internal")),
    source,
  });
  const closed = await broken.fetch(rpc("server/discover"));
  expect(closed.status).toBe(503);
  expect(await closed.text()).not.toContain("internal");
  await expect(serveCatalogStdio(catalog, deny)).rejects.toThrow("denied");
});

test("a 2025 client can inspect the fallback resources on the same URL without the extension", async () => {
  const { catalog, source } = await setup();
  const handler = createSkillsetHandler({ source });
  const client = new Client(clientInfo, {
    versionNegotiation: { mode: "legacy" },
  });
  const transport = new StreamableHTTPClientTransport(new URL(address), {
    fetch: (input, init) => handler.fetch(new Request(String(input), init)),
  });
  try {
    await client.connect(transport);
    expect(client.getNegotiatedProtocolVersion()).toBe("2025-11-25");
    expect(client.getInstructions()).toContain("skill://");
    expect(client.getServerVersion()?.version).toContain(release.commit);
    const { resources } = await client.listResources();
    expect(resources.map(({ uri }) => uri)).toEqual(
      catalog.skills.map(({ uri }) => uri)
    );
    const read = await client.readResource({
      uri: "skill://skills/record/SKILL.md",
    });
    expect(read.contents[0]).toMatchObject({
      text: expect.stringContaining("Record a note"),
    });
  } finally {
    await client.close();
  }
});
