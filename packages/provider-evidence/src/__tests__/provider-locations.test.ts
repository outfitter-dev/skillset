import { describe, expect, test } from "bun:test";

import {
  defineProviderLocationEvidence,
  getProviderRuntimeHookDestination,
  listProviderLocationEvidence,
  PROVIDER_LOCATION_CONSUMERS,
  selectProviderLocationEvidence,
  type ProviderLocationEvidence,
} from "../provider-locations";
import { PROVIDER_SCHEMA_TARGETS } from "../schema-snapshots";

describe("SET-524 provider-location evidence", () => {
  test("selects exact provider versions and exposes provenance", () => {
    const selection = selectProviderLocationEvidence({
      providerVersion: "0.154.0",
      surface: "codex-cli",
      target: "codex",
    });

    expect(selection).toMatchObject({
      evidence: {
        providerVersion: "0.154.0",
        surface: "codex-cli",
        verifiedAt: "2026-09-11",
      },
      kind: "matched",
    });
    if (selection.kind !== "matched")
      throw new Error("expected matched evidence");
    expect(selection.evidence.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: expect.stringContaining("/core-plugins/src/store.rs"),
        }),
      ])
    );
    expect(selection.evidence.facts).toContainEqual({
      kind: "plugin-storage",
      path: "${CODEX_HOME}/plugins/cache/<marketplace>/<plugin>/<version>",
      status: "verified",
    });
  });

  test("returns an explicit unknown for an unregistered version", () => {
    expect(
      selectProviderLocationEvidence({
        providerVersion: "0.148.0",
        surface: "codex-cli",
        target: "codex",
      })
    ).toEqual({
      kind: "unknown",
      providerVersion: "0.148.0",
      reason:
        "No provider-location evidence is registered for codex codex-cli at version 0.148.0.",
      surface: "codex-cli",
      target: "codex",
    });
  });

  test("keeps CLI, IDE, desktop, web, and cloud surfaces distinct", () => {
    const entries = listProviderLocationEvidence();
    const surfaces = entries.map((entry) => entry.surface);

    expect(surfaces).toEqual(
      expect.arrayContaining([
        "chatgpt-desktop",
        "chatgpt-web",
        "claude-code-cli",
        "claude-code-cloud",
        "codex-cli",
        "codex-cloud",
        "codex-ide",
        "cursor-agent-cli",
        "cursor-cloud",
        "cursor-ide",
      ])
    );
    expect(
      new Set(
        entries.map(
          (entry) => `${entry.target}:${entry.surface}:${entry.providerVersion}`
        )
      ).size
    ).toBe(entries.length);
  });

  test("names the future read-only consumers without implementing them", () => {
    expect(PROVIDER_LOCATION_CONSUMERS).toEqual([
      "doctor",
      "install-verification",
      "router-preflight",
    ]);
  });

  test("records unknown locations instead of inventing provider paths", () => {
    const cursorIde = selectProviderLocationEvidence({
      providerVersion: "3.17.8",
      surface: "cursor-ide",
      target: "cursor",
    });
    const chatgpt = selectProviderLocationEvidence({
      providerVersion: "unversioned@2026-09-11",
      surface: "chatgpt-web",
      target: "codex",
    });
    const codexIde = selectProviderLocationEvidence({
      providerVersion: "unversioned@2026-09-11",
      surface: "codex-ide",
      target: "codex",
    });

    expect(cursorIde).toMatchObject({ kind: "matched" });
    expect(chatgpt).toMatchObject({ kind: "matched" });
    expect(codexIde).toMatchObject({ kind: "matched" });
    if (
      cursorIde.kind !== "matched" ||
      chatgpt.kind !== "matched" ||
      codexIde.kind !== "matched"
    )
      throw new Error("expected matched evidence rows");
    expect(cursorIde.evidence.facts).toContainEqual(
      expect.objectContaining({
        kind: "marketplace",
        status: "unknown",
      })
    );
    expect(
      chatgpt.evidence.facts.every((fact) => fact.status === "unknown")
    ).toBe(true);
    expect(
      codexIde.evidence.facts.every((fact) => fact.status === "unknown")
    ).toBe(true);
  });

  test("rejects unsupported and cross-provider surfaces", () => {
    expect(() =>
      defineProviderLocationEvidence([
        validEvidence({
          surface: "not-a-surface" as ProviderLocationEvidence["surface"],
        }),
      ])
    ).toThrow("unsupported provider-location surface not-a-surface");

    expect(() =>
      defineProviderLocationEvidence([
        validEvidence({ surface: "cursor-ide", target: "claude" }),
      ])
    ).toThrow(
      "provider-location surface cursor-ide belongs to cursor, not claude"
    );
  });

  test("rejects unknown status vocabulary and impossible calendar dates", () => {
    expect(() =>
      defineProviderLocationEvidence([
        validEvidence({
          facts: [
            {
              kind: "config",
              status: "bogus",
            } as unknown as ProviderLocationEvidence["facts"][number],
          ],
        }),
      ])
    ).toThrow("unsupported provider-location status bogus");

    expect(() =>
      defineProviderLocationEvidence([
        validEvidence({ verifiedAt: "2026-99-99" }),
      ])
    ).toThrow("invalid verification date 2026-99-99");
  });

  test("ties Cursor 3.17.8 paths to installed-app metadata and rolling docs", () => {
    const selection = selectProviderLocationEvidence({
      providerVersion: "3.17.8",
      surface: "cursor-ide",
      target: "cursor",
    });

    if (selection.kind !== "matched")
      throw new Error("expected matched evidence");
    expect(selection.evidence.observations).toContainEqual({
      fields: {
        CFBundleShortVersionString: "3.17.8",
        CFBundleVersion: "3.17.8",
      },
      kind: "installed-app-metadata",
      observedAt: "2026-09-11",
      path: "/Applications/Cursor.app/Contents/Info.plist",
    });
    expect(
      selection.evidence.sources.every((source) =>
        source.note?.includes("does not pin Cursor 3.17.8")
      )
    ).toBe(true);
    expect(selection.evidence.facts).toEqual(expect.arrayContaining([
      { kind: "config", path: "~/.cursor/permissions.json", status: "verified" },
      {
        kind: "config",
        path: "<project>/.cursor/permissions.json",
        status: "verified",
      },
    ]));
  });
});

describe("SET-538 runtime-hook destinations", () => {
  test("refuses to choose an older destination when another evidence version exists", () => {
    const entries = defineProviderLocationEvidence([
      validEvidence({
        facts: [
          {
            kind: "runtime-hook",
            path: "<project>/.codex/old-hooks.json",
            status: "verified",
          },
        ],
      }),
      validEvidence({
        facts: [
          {
            kind: "runtime-hook",
            reason: "The current destination has not been verified.",
            status: "unknown",
          },
        ],
        providerVersion: "0.155.0",
      }),
    ]);

    expect(() => getProviderRuntimeHookDestination("codex", entries)).toThrow(
      "multiple provider-location evidence versions for codex codex-cli"
    );
  });

  test("refuses multiple runtime-hook facts within one evidence version", () => {
    const entries = defineProviderLocationEvidence([
      validEvidence({
        facts: [
          {
            kind: "runtime-hook",
            path: "<project>/.codex/old-hooks.json",
            status: "verified",
          },
          {
            kind: "runtime-hook",
            reason: "The current destination has not been verified.",
            status: "unknown",
          },
        ],
      }),
    ]);

    expect(() => getProviderRuntimeHookDestination("codex", entries)).toThrow(
      "multiple provider runtime-hook destinations for codex codex-cli at version 0.154.0"
    );
  });

  test("refuses evidence without a runtime-hook destination", () => {
    const entries = defineProviderLocationEvidence([validEvidence()]);

    expect(() => getProviderRuntimeHookDestination("codex", entries)).toThrow(
      "missing provider runtime-hook destination codex"
    );
  });

  test("exposes one project runtime-hook destination status for every target", () => {
    expect(
      Object.fromEntries(
        PROVIDER_SCHEMA_TARGETS.map((target) => [
          target,
          getProviderRuntimeHookDestination(target),
        ])
      )
    ).toEqual({
      claude: expect.objectContaining({
        hookScope: "project",
        kind: "runtime-hook",
        path: "<project>/.claude/settings.json",
        status: "verified",
      }),
      codex: {
        kind: "runtime-hook",
        path: "<project>/.codex/hooks.json",
        status: "verified",
      },
      cursor: expect.objectContaining({
        hookScope: "project",
        kind: "runtime-hook",
        path: "<project>/.cursor/hooks.json",
        status: "verified",
      }),
    });
  });

  test("records Cursor user and project hook files from the hooks docs", () => {
    const user = getProviderRuntimeHookDestination("cursor", undefined, "user");
    expect(user).toMatchObject({ hookScope: "user", path: "~/.cursor/hooks.json", status: "verified" });
    expect(() => getProviderRuntimeHookDestination("cursor", undefined, "local")).toThrow("missing provider runtime-hook destination");
    const evidence = listProviderLocationEvidence().find((entry) => entry.surface === "cursor-ide");
    for (const fact of evidence?.facts ?? []) {
      if (fact.kind === "runtime-hook") {
        expect(fact).toMatchObject({
          verification: { providerVersion: "unversioned@2026-12-26", verifiedAt: "2026-12-26" },
        });
      }
    }
    expect(evidence?.sources).toContainEqual(expect.objectContaining({ url: "https://cursor.com/docs/hooks" }));
  });

  test("keeps local Claude suggestions and user settings separate from shared hooks", () => {
    const local = getProviderRuntimeHookDestination("claude", undefined, "local");
    const user = getProviderRuntimeHookDestination("claude", undefined, "user");
    expect(local).toMatchObject({ hookScope: "local", path: "<project>/.claude/settings.local.json" });
    expect(user).toMatchObject({ hookScope: "user", path: "~/.claude/settings.json" });
    expect(() => getProviderRuntimeHookDestination("codex", undefined, "local")).toThrow("missing provider runtime-hook destination");
    const evidence = listProviderLocationEvidence().find((entry) => entry.surface === "claude-code-cli");
    expect(evidence?.facts).toContainEqual(local);
    expect(evidence?.facts).toContainEqual(user);
    for (const fact of evidence?.facts ?? []) {
      if (fact.kind === "runtime-hook") {
        expect(fact).toMatchObject({
          verification: { providerVersion: "2.1.346", verifiedAt: "2026-12-12" },
        });
      } else {
        expect(fact).not.toHaveProperty("verification");
      }
    }
    expect(evidence?.sources).toContainEqual(expect.objectContaining({
      url: "https://code.claude.com/docs/en/hooks",
    }));
  });

  test("rejects malformed fact verification metadata", () => {
    expect(() => defineProviderLocationEvidence([
      validEvidence({
        facts: [{
          kind: "runtime-hook",
          path: "<project>/.codex/hooks.json",
          status: "verified",
          verification: { providerVersion: "0.154.0", verifiedAt: "2026-99-99" },
        }],
      }),
    ])).toThrow("invalid fact verification");
  });

  test("ties the Codex runtime-hook destination to official provenance", () => {
    const selection = selectProviderLocationEvidence({
      providerVersion: "0.154.0",
      surface: "codex-cli",
      target: "codex",
    });

    if (selection.kind !== "matched")
      throw new Error("expected matched evidence");
    expect(selection.evidence.facts).toContainEqual(
      getProviderRuntimeHookDestination("codex")
    );
    expect(selection.evidence.sources).toContainEqual({
      note: "Official project runtime hook destination documentation.",
      url: "https://developers.openai.com/codex/hooks",
    });
  });
});

function validEvidence(
  overrides: Partial<ProviderLocationEvidence> = {}
): ProviderLocationEvidence {
  return {
    facts: [{ kind: "config", path: "/tmp/config", status: "verified" }],
    providerName: "Codex",
    providerVersion: "0.154.0",
    sources: [{ url: "https://example.com/evidence" }],
    surface: "codex-cli",
    target: "codex",
    verifiedAt: "2026-09-11",
    ...overrides,
  };
}

describe("SET-468 Codex marketplace catalogs", () => {
  test("records the home, working-directory and Git-root catalogs Codex 0.154.0 reads, in order", () => {
    const evidence = listProviderLocationEvidence().find((entry) => entry.surface === "codex-cli");
    const catalogs = (evidence?.facts ?? []).flatMap((fact) =>
      fact.kind === "marketplace" && fact.status === "verified" && fact.path.endsWith(".json") ? [fact.path] : []
    );
    expect(catalogs).toEqual([
      "$HOME/.agents/plugins/marketplace.json",
      "$HOME/.agents/plugins/api_marketplace.json",
      "$HOME/.claude-plugin/marketplace.json",
      "$HOME/.cursor-plugin/marketplace.json",
      "<cwd>/.agents/plugins/marketplace.json",
      "<cwd>/.agents/plugins/api_marketplace.json",
      "<cwd>/.claude-plugin/marketplace.json",
      "<cwd>/.cursor-plugin/marketplace.json",
      "<repo-root>/.agents/plugins/marketplace.json",
      "<repo-root>/.agents/plugins/api_marketplace.json",
      "<repo-root>/.claude-plugin/marketplace.json",
      "<repo-root>/.cursor-plugin/marketplace.json",
    ]);
    expect(evidence?.sources).toContainEqual(expect.objectContaining({
      url: "https://github.com/openai/codex/blob/6b9826e3aa83b1a5947db50f4332cb9c65f1b340/codex-rs/core-plugins/src/marketplace.rs",
    }));
  });
});
