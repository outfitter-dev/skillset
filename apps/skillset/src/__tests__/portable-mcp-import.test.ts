import { describe, expect, test } from "bun:test";
import { lstat, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import { importSource } from "../import";

async function roots(): Promise<{ external: string; root: string }> {
  return {
    external: await createTestFixtureRoot("skillset-mcp-import-source-"),
    root: await createTestFixtureRoot("skillset-mcp-import-root-"),
  };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(value, null, 2)}\n`);
}

describe("portable MCP import", () => {
  test.each(["claude", "cursor"] as const)(
    "%s import refuses ambiguous or unsupported transport without claiming source",
    async (provider) => {
      for (const type of [undefined, "streamableHttp", "streamable_http", "http-extra"]) {
        const { external, root } = await roots();
        await writeJson(join(external, `.${provider}-plugin/plugin.json`), { name: "demo", description: "Demo" });
        const sourceName = provider === "claude" ? ".mcp.json" : "mcp.json";
        await writeJson(join(external, sourceName), {
          mcpServers: { remote: { ...(type === undefined ? {} : { type }), url: "https://example.invalid/sse" } },
        });
        const original = await readFile(join(external, sourceName), "utf8");
        await expect(importSource({ kind: "plugin", provider, rootPath: root, sourcePath: external })).rejects.toThrow(/declare type|transport/);
        expect(await readFile(join(external, sourceName), "utf8")).toBe(original);
        await expect(lstat(join(root, ".skillset/plugins"))).rejects.toMatchObject({ code: "ENOENT" });
      }
    }
  );

  test("rewrites Claude placeholders and transport spelling", async () => {
    const { external, root } = await roots();
    await writeJson(join(external, ".claude-plugin/plugin.json"), {
      description: "Demo",
      name: "demo",
    });
    await writeJson(join(external, ".mcp.json"), {
      mcpServers: {
        local: {
          args: [
            "${CLAUDE_PLUGIN_ROOT}/scripts/server.js",
            "${CLAUDE_PLUGIN_DATA}/state",
          ],
          command: "node",
          env: { CACHE: "${CLAUDE_PLUGIN_DATA}/cache" },
        },
        remote: {
          type: "http",
          url: "https://example.com/mcp",
        },
      },
    });
    await mkdir(join(external, "scripts"), { recursive: true });
    await Bun.write(join(external, "scripts/server.js"), "export {};\n");

    const report = await importSource({
      kind: "plugin",
      provider: "claude",
      rootPath: root,
      sourcePath: external,
    });

    const source = JSON.parse(
      await readFile(join(report.targetPath, ".mcp.json"), "utf-8")
    );
    expect(source).toEqual({
      mcpServers: {
        local: {
          args: ["${PLUGIN_ROOT}/scripts/server.js", "${PLUGIN_DATA}/state"],
          command: "node",
          env: { CACHE: "${PLUGIN_DATA}/cache" },
        },
        remote: {
          type: "streamable-http",
          url: "https://example.com/mcp",
        },
      },
    });
    expect(report.copiedFiles).toContain(".mcp.json");
  });

  test.each([
    {
      expected: {
        mcpServers: {
          remote: {
            headers: { "X-Tenant": "public" },
            type: "streamable-http",
            url: "https://example.com/mcp",
          },
        },
      },
      manifest: ".codex-plugin/plugin.json",
      provider: "codex" as const,
      sourceName: ".mcp.json",
      value: {
        mcpServers: {
          remote: {
            http_headers: { "X-Tenant": "public" },
            url: "https://example.com/mcp",
          },
        },
      },
    },
    {
      expected: {
        mcpServers: {
          remote: {
            type: "sse",
            url: "https://example.com/mcp",
          },
        },
      },
      manifest: ".cursor-plugin/plugin.json",
      provider: "cursor" as const,
      sourceName: "mcp.json",
      value: {
        mcpServers: {
          remote: { type: "sse", url: "https://example.com/mcp" },
        },
      },
    },
  ])(
    "rewrites $provider native MCP into .mcp.json",
    async ({ expected, manifest, provider, sourceName, value }) => {
      const { external, root } = await roots();
      await writeJson(join(external, manifest), {
        description: "Demo",
        name: "demo",
      });
      await writeJson(join(external, sourceName), value);

      const report = await importSource({
        kind: "plugin",
        provider,
        rootPath: root,
        sourcePath: external,
      });

      expect(
        JSON.parse(
          await readFile(join(report.targetPath, ".mcp.json"), "utf-8")
        )
      ).toEqual(expected);
      expect(await Bun.file(join(report.targetPath, "mcp.json")).exists()).toBe(
        false
      );
    }
  );

  test("commits longer variable names that share a Claude placeholder prefix", async () => {
    const { external, root } = await roots();
    await writeJson(join(external, ".claude-plugin/plugin.json"), {
      description: "Demo",
      name: "demo",
    });
    const local = {
      args: ["$CLAUDE_PLUGIN_DATASET", "$CLAUDE_PLUGIN_ROOTED/x"],
      command: "node",
      env: { DATASET: "$CLAUDE_PLUGIN_DATASET", ROOTED: "$CLAUDE_PLUGIN_ROOTED" },
    };
    await writeJson(join(external, ".mcp.json"), { mcpServers: { local } });

    const report = await importSource({
      kind: "plugin",
      provider: "claude",
      rootPath: root,
      sourcePath: external,
    });

    const source = JSON.parse(
      await readFile(join(report.targetPath, ".mcp.json"), "utf-8")
    );
    expect(source).toEqual({ mcpServers: { local } });
  });

  test("relocates a provider manifest's custom local MCP source", async () => {
    const { external, root } = await roots();
    await writeJson(join(external, ".cursor-plugin/plugin.json"), {
      description: "Demo",
      mcpServers: "./config/tools.json",
      name: "demo",
    });
    await writeJson(join(external, "config/tools.json"), {
      mcpServers: {
        remote: { type: "streamable-http", url: "https://example.com/mcp" },
      },
    });

    const report = await importSource({
      kind: "plugin",
      provider: "cursor",
      rootPath: root,
      sourcePath: external,
    });

    expect(
      JSON.parse(await readFile(join(report.targetPath, ".mcp.json"), "utf-8"))
    ).toEqual({
      mcpServers: {
        remote: {
          type: "streamable-http",
          url: "https://example.com/mcp",
        },
      },
    });
    expect(report.copiedFiles).not.toContain("config/tools.json");
    expect(
      await Bun.file(join(report.targetPath, "config/tools.json")).exists()
    ).toBe(false);
  });

  test("preserves provider credential placeholders as whole unsupported entries", async () => {
    const { external, root } = await roots();
    await writeJson(join(external, ".cursor-plugin/plugin.json"), {
      description: "Demo",
      name: "demo",
    });
    await writeJson(join(external, "mcp.json"), {
      mcpServers: {
        authenticated: {
          headers: { Authorization: "Bearer ${API_TOKEN}" },
          type: "streamable-http",
          url: "https://secure.example.com/mcp",
        },
      },
    });

    const report = await importSource({
      kind: "plugin",
      provider: "cursor",
      rootPath: root,
      sourcePath: external,
    });

    expect(
      JSON.parse(await readFile(join(report.targetPath, ".mcp.json"), "utf-8"))
    ).toEqual({
      mcpServers: {
        authenticated: {
          headers: { Authorization: "Bearer ${API_TOKEN}" },
          type: "streamable-http",
          url: "https://secure.example.com/mcp",
        },
      },
    });
  });

  test("fails atomically when a native MCP manifest reference is not local", async () => {
    const { external, root } = await roots();
    await writeJson(join(external, ".cursor-plugin/plugin.json"), {
      description: "Demo",
      mcpServers: "https://example.com/mcp.json",
      name: "demo",
    });

    await expect(
      importSource({
        kind: "plugin",
        provider: "cursor",
        rootPath: root,
        sourcePath: external,
      })
    ).rejects.toThrow("must be one local ./ path");
    expect(await Bun.file(join(root, ".skillset/plugins/demo")).exists()).toBe(
      false
    );
  });

  test("does not rewrite provider vocabulary when importing canonical Agent Plugins MCP", async () => {
    const { external, root } = await roots();
    await writeJson(join(external, "skillset.yaml"), {
      skillset: { name: "demo" },
    });
    await writeJson(join(external, ".mcp.json"), {
      mcpServers: {
        remote: { type: "http", url: "https://example.com/mcp" },
      },
    });

    await expect(
      importSource({
        kind: "plugin",
        provider: "agents",
        rootPath: root,
        sourcePath: external,
      })
    ).rejects.toThrow('replace provider transport "http"');
    expect(await Bun.file(join(root, ".skillset/plugins/demo")).exists()).toBe(
      false
    );
  });

  test("fails visibly on unmappable root extensions without committing", async () => {
    const { external, root } = await roots();
    await writeJson(join(external, ".claude-plugin/plugin.json"), {
      description: "Demo",
      name: "demo",
    });
    await writeJson(join(external, ".mcp.json"), {
      extension: { provider: true },
      mcpServers: {},
    });

    await expect(
      importSource({
        kind: "plugin",
        provider: "claude",
        rootPath: root,
        sourcePath: external,
      })
    ).rejects.toThrow("unmappable root fields: extension");
    expect(await Bun.file(join(root, ".skillset/plugins/demo")).exists()).toBe(
      false
    );
  });
});


test.each([
  { command: "node", args: ["$CLAUDE_PLUGIN_ROOT"] },
  { command: "node", env: { CACHE: "$CLAUDE_PLUGIN_DATA" } },
  { command: "sh", args: ["-c", 'printf %s "$CLAUDE_PLUGIN_ROOT"'] },
  { command: "node", cwd: "${CLAUDE_PLUGIN_ROOT}/work" },
  { command: "node", cwd: "./work" },
])("Claude MCP import preserves originals when field meaning cannot be mapped: %j", async (server) => {
  const { external, root } = await roots();
  await writeJson(join(external, ".claude-plugin/plugin.json"), { name: "demo", description: "Demo" });
  const path = join(external, ".mcp.json");
  await writeJson(path, { mcpServers: { local: server } });
  const original = await readFile(path, "utf8");
  await expect(importSource({ kind: "plugin", provider: "claude", rootPath: root, sourcePath: external })).rejects.toThrow("cwd" in server ? "unmappable field cwd" : "literal or shell meaning cannot be mapped automatically; review the source before importing");
  expect(await readFile(path, "utf8")).toBe(original);
  await expect(lstat(join(root, ".skillset/plugins"))).rejects.toMatchObject({ code: "ENOENT" });
});

 test.each(["$CLAUDE_PLUGIN_ROOTED", "$CLAUDE_PLUGIN_DATASET", "$CLAUDE_PLUGIN_ROOT_OLD", "$CLAUDE_PLUGIN_DATA2"])(
  "Claude MCP import preserves longer literal identifiers through validation: %s", async (value) => {
    const { external, root } = await roots();
    await writeJson(join(external, ".claude-plugin/plugin.json"), { name: "demo", description: "Demo" });
    const path = join(external, ".mcp.json");
    const input = { mcpServers: { local: { command: "node", args: [value], env: { VALUE: value } } } };
    await writeJson(path, input);
    const original = await readFile(path, "utf8");
    const report = await importSource({ kind: "plugin", provider: "claude", rootPath: root, sourcePath: external });
    expect(JSON.parse(await readFile(join(report.targetPath, ".mcp.json"), "utf8"))).toEqual(input);
    expect(await readFile(path, "utf8")).toBe(original);
  }
);
