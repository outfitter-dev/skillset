import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

import {
  extractGrokInspectFacts,
  grokInspectVersion,
  parseGrokVersion,
} from "../grok";
import {
  diffSnapshots,
  isEmptyDiff,
  sortFacts,
  type SourcedSnapshot,
} from "../snapshot";
import {
  extractAntigravityCliFacts,
  extractAntigravityHookFacts,
  parseAntigravityVersion,
} from "../antigravity";
import { parseChangelog, releasesMentioning } from "../changelog";
import { resolveReleaseVersion, type SourcingFetch } from "../version";
import { watchProviderVersions } from "../watch";

const readJson = async (url: URL): Promise<unknown> =>
  JSON.parse(await readFile(url, "utf8"));

const serve =
  (bodies: Readonly<Record<string, string>>): SourcingFetch =>
  async (url) => {
    const body = bodies[url];
    return {
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      text: async () => body ?? "",
    };
  };

describe("release version", () => {
  test("reads each kind of pointer", async () => {
    const fetcher = serve({
      "https://example.test/install": "curl https://downloads.example.test/lab/2026.12.04-3564be9/linux",
      "https://example.test/manifest.json": '{"version":"2.4.0","url":"x"}',
      "https://example.test/stable": "1.0.104\n",
      "https://registry.npmjs.org/@scope/app/latest": '{"version":"0.72.1"}',
    });
    expect(
      await resolveReleaseVersion({ locator: "@scope/app", via: "npm" }, fetcher)
    ).toBe("0.72.1");
    expect(
      await resolveReleaseVersion(
        { locator: "https://example.test/stable", via: "text" },
        fetcher
      )
    ).toBe("1.0.104");
    expect(
      await resolveReleaseVersion(
        { field: "version", locator: "https://example.test/manifest.json", via: "json" },
        fetcher
      )
    ).toBe("2.4.0");
    expect(
      await resolveReleaseVersion(
        { locator: "https://example.test/install", via: "script" },
        fetcher,
        /downloads\.example\.test\/lab\/([^/]+)\//
      )
    ).toBe("2026.12.04-3564be9");
  });

  test("rejects a body that is not a version, a failed fetch and a bad package name", async () => {
    const fetcher = serve({
      "https://example.test/stable": "<html>Sign in</html>",
      "https://registry.npmjs.org/app/latest": '{"version":{"nested":true}}',
    });
    const text = { locator: "https://example.test/stable", via: "text" } as const;
    await expect(resolveReleaseVersion(text, fetcher)).rejects.toThrow("did not yield a version");
    await expect(
      resolveReleaseVersion({ locator: "app", via: "npm" }, fetcher)
    ).rejects.toThrow("did not yield a version");
    await expect(
      resolveReleaseVersion({ locator: "https://example.test/gone", via: "text" }, fetcher)
    ).rejects.toThrow("answered 404");
    await expect(
      resolveReleaseVersion({ locator: "../evil", via: "npm" }, fetcher)
    ).rejects.toThrow("not an npm package name");
    await expect(
      resolveReleaseVersion({ locator: "https://example.test/stable", via: "script" }, fetcher)
    ).rejects.toThrow("needs an adapter pattern");
  });
});

describe("watch", () => {
  test("reports new, unchanged, changed and failed providers", async () => {
    const pointer = (name: string) =>
      ({ locator: `https://example.test/${name}`, via: "text" }) as const;
    const statuses = await watchProviderVersions(
      ["fresh", "same", "moved", "down"].map((id) => ({ id, version: pointer(id) })),
      { down: "1.0.0", moved: "1.0.0", same: "1.0.0" },
      serve({
        "https://example.test/fresh": "0.1.0",
        "https://example.test/moved": "1.1.0",
        "https://example.test/same": "1.0.0",
      })
    );
    expect(statuses).toEqual([
      { id: "fresh", status: "new", version: "0.1.0" },
      { id: "same", status: "unchanged", version: "1.0.0" },
      { id: "moved", recorded: "1.0.0", status: "changed", version: "1.1.0" },
      {
        error: "https://example.test/down answered 404",
        id: "down",
        recorded: "1.0.0",
        status: "error",
      },
    ]);
  });
});

describe("snapshot diff", () => {
  const snapshot = (facts: SourcedSnapshot["facts"]): SourcedSnapshot => ({
    facts,
    provider: "grok",
    release: { version: "1" },
  });
  const fact = (key: string, value: boolean) => ({
    key,
    source: "inspect",
    subject: "compat",
    value: { enabledByDefault: value },
  });

  test("names added, removed and changed facts and ignores key order in values", () => {
    const before = snapshot([fact("a", true), fact("b", true), fact("c", true)]);
    const after = snapshot([fact("b", false), fact("c", true), fact("d", true)]);
    const diff = diffSnapshots(before, after);
    expect(diff.added.map(({ key }) => key)).toEqual(["d"]);
    expect(diff.removed.map(({ key }) => key)).toEqual(["a"]);
    expect(diff.changed).toEqual([
      {
        after: { enabledByDefault: false },
        before: { enabledByDefault: true },
        key: "b",
        subject: "compat",
      },
    ]);
    const reordered = snapshot([
      { key: "k", source: "s", subject: "x", value: { one: 1, two: 2 } },
    ]);
    const original = snapshot([
      { key: "k", source: "s", subject: "x", value: { two: 2, one: 1 } },
    ]);
    expect(isEmptyDiff(diffSnapshots(original, reordered))).toBe(true);
  });

  test("refuses two facts with one subject and key", () => {
    expect(() => sortFacts([fact("a", true), fact("a", false)])).toThrow(
      "duplicate fact compat/a"
    );
  });
});

describe("grok", () => {
  const fixture = new URL("fixtures/grok-inspect-2.0.13.json", import.meta.url);

  test("parses the version line", () => {
    expect(parseGrokVersion("grok 1.0.104 (c886b8920efa)\n")).toEqual({
      build: "c886b8920efa",
      version: "1.0.104",
    });
    expect(
      parseGrokVersion("grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]\n")
    ).toEqual({ build: "c886b8920efa", version: "2.0.13" });
    expect(() => parseGrokVersion("grok: command not found")).toThrow();
  });

  test("reads facts about the app from inspect and none about the machine", async () => {
    const inspect = await readJson(fixture);
    expect(grokInspectVersion(inspect)).toBe("2.0.13");
    const facts = extractGrokInspectFacts(inspect, "/home/fixture");
    expect(facts.map(({ subject, key }) => `${subject}/${key}`)).toEqual([
      "agents/builtin.explore",
      "agents/builtin.general-purpose",
      "agents/builtin.plan",
      "compat/claude.agents",
      "compat/claude.hooks",
      "compat/claude.mcps",
      "compat/claude.rules",
      "compat/claude.sessions",
      "compat/claude.skills",
      "compat/codex.sessions",
      "compat/cursor.agents",
      "compat/cursor.hooks",
      "compat/cursor.mcps",
      "compat/cursor.rules",
      "compat/cursor.sessions",
      "compat/cursor.skills",
      "settings/config.managed",
    ]);
    expect(JSON.stringify(facts)).not.toContain("/home/fixture");
  });

  test("rewrites the home directory in a user config layer", async () => {
    const inspect = await readJson(fixture);
    const facts = extractGrokInspectFacts(
      {
        ...(inspect as object),
        configSources: {
          layers: [{ path: "/home/fixture/.grok/config.toml", role: "user" }],
        },
      },
      "/home/fixture"
    );
    expect(facts.find(({ key }) => key === "config.user")?.value).toEqual({
      path: "~/.grok/config.toml",
    });
  });

  test("leaves out a compatibility cell the machine's config set", async () => {
    const inspect = await readJson(fixture);
    const facts = extractGrokInspectFacts(
      {
        ...(inspect as object),
        externalCompat: {
          cells: [
            { enabled: false, source: "user", surface: "skills", vendor: "claude" },
          ],
        },
      },
      "/home/fixture"
    );
    expect(facts.filter(({ subject }) => subject === "compat")).toEqual([]);
  });

  test("fails loudly when inspect changes shape", async () => {
    const inspect = await readJson(fixture);
    expect(() =>
      extractGrokInspectFacts({ ...(inspect as object), agents: "none" }, "/home/fixture")
    ).toThrow("agents is not a list of objects");
    expect(() => extractGrokInspectFacts([], "/home/fixture")).toThrow("not an object");
  });
});

describe("history", () => {
  const at = (version: string, keys: readonly string[]) => ({
    released: "2026-12-01",
    snapshot: {
      facts: keys.map((key) => ({ key, source: "inspect", subject: "hooks", value: true })),
      provider: "grok",
      release: { version },
    },
  });

  test("ties each change to the release it was read from, oldest first", async () => {
    const { rebuildHistory, firstSeen } = await import("../history");
    const history = rebuildHistory(
      "grok",
      [at("1.0.10", ["Stop", "SubagentEnd"]), at("1.0.9", ["Stop"]), at("1.0.11", ["SubagentEnd"])],
      ["1.0.9", "1.0.10", "1.0.11"]
    );
    expect(history.entries.map(({ release }) => release.version)).toEqual(["1.0.9", "1.0.10", "1.0.11"]);
    expect(history.entries.map(({ gap }) => gap)).toEqual([false, false, false]);
    expect(history.entries[1]?.previous).toBe("1.0.9");
    expect(history.entries[1]?.added.map(({ key }) => key)).toEqual(["SubagentEnd"]);
    expect(history.entries[2]?.removed.map(({ key }) => key)).toEqual(["Stop"]);
    expect(firstSeen(history, "hooks", "SubagentEnd")).toEqual({ version: "1.0.10" });
    expect(firstSeen(history, "hooks", "Stop")).toBeUndefined();
  });

  test("marks a gap when releases in between were not read, and a backfill closes it", async () => {
    const { rebuildHistory } = await import("../history");
    const known = ["2.0.1", "2.0.5", "2.0.13"];
    const sparse = rebuildHistory("grok", [at("2.0.1", ["a"]), at("2.0.13", ["a", "b"])], known);
    expect(sparse.entries[1]).toMatchObject({ gap: true, previous: "2.0.1" });
    const filled = rebuildHistory(
      "grok",
      [at("2.0.1", ["a"]), at("2.0.13", ["a", "b"]), at("2.0.5", ["a", "b"])],
      known
    );
    expect(filled.entries.map(({ gap }) => gap)).toEqual([false, false, false]);
    expect(filled.entries[1]?.added.map(({ key }) => key)).toEqual(["b"]);
    expect(filled.entries[2]?.added).toEqual([]);
    const unlisted = rebuildHistory("grok", [at("2.0.1", ["a"]), at("2.0.13", ["a"])]);
    expect(unlisted.entries[1]?.gap).toBe(true);
  });

  test("refuses a second snapshot of one release and another provider's snapshot", async () => {
    const { rebuildHistory } = await import("../history");
    expect(() => rebuildHistory("grok", [at("1", []), at("1", ["a"])])).toThrow("two snapshots");
    expect(() => rebuildHistory("codex", [at("1", [])])).toThrow("in codex history");
  });
});

describe("changelog", () => {
  const markdown = [
    "# Example CLI Changelog",
    "",
    "Intro text with a `name` that belongs to no release.",
    "",
    "## 1.0.10",
    "",
    "- Changed `PreToolUse` hooks in `hooks.json` to fail open.",
    "- Fixed a crash.",
    "",
    "```",
    "## 9.9.9",
    "- not a release",
    "```",
    "",
    "## [1.0.9] - 2026-11-30",
    "",
    "- Added `hooks.json` support,",
    "  with `PostToolUse` too.",
    "Loose prose is ignored.",
    "",
  ].join("\n");

  test("reads one release per heading, newest first", () => {
    const releases = parseChangelog(markdown);

    expect(releases.map(({ version }) => version)).toEqual(["1.0.10", "1.0.9"]);
    expect(releases[0]?.notes).toEqual([
      {
        mentions: ["PreToolUse", "hooks.json"],
        text: "Changed `PreToolUse` hooks in `hooks.json` to fail open.",
      },
      { mentions: [], text: "Fixed a crash." },
    ]);
    expect(releases[1]).toEqual({
      notes: [
        {
          mentions: ["hooks.json", "PostToolUse"],
          text: "Added `hooks.json` support, with `PostToolUse` too.",
        },
      ],
      released: "2026-11-30",
      version: "1.0.9",
    });
  });

  test("finds the releases that mention a name, oldest first", () => {
    const found = releasesMentioning(parseChangelog(markdown), "hooks.json");

    expect(found.map(({ version }) => version)).toEqual(["1.0.9", "1.0.10"]);
  });

  test("reads a heading indented by up to three spaces", () => {
    const releases = parseChangelog(
      "## 1.1.5\n- five `a`\n ## 1.1.4\n- four `b`\n    ## 1.1.3\n"
    );

    expect(releases.map(({ version }) => version)).toEqual(["1.1.5", "1.1.4"]);
    expect(
      releasesMentioning(releases, "b").map(({ version }) => version)
    ).toEqual(["1.1.4"]);
    expect(() => parseChangelog("## 1.0.0\n- a\n  ## Unreleased\n")).toThrow(
      "unreadable release heading"
    );
  });

  test("rejects a release listed twice", () => {
    expect(() => parseChangelog("## 1.0.0\n- a\n## 1.0.0\n- b\n")).toThrow(
      "release 1.0.0 appears twice"
    );
  });

  test("rejects a heading it cannot read as a release", () => {
    expect(() => parseChangelog("## 1.0.0\n- a\n## Unreleased\n- b\n")).toThrow(
      "unreadable release heading"
    );
  });
});

describe("antigravity", () => {
  const help = [
    "Usage of antigravity:",
    "  --add-dir   Add a directory to the workspace",
    "  -c          Short alias for --continue",
    "",
    "Available subcommands:",
    "  acp             Start the ACP stdio server",
    "  remote-control  Connect this machine",
    "",
  ].join("\n");

  const hooksDoc = [
    "# Lifecycle Hooks",
    "",
    "## Supported Event Types",
    "",
    "| Event          | When it fires   | Matcher target   | Structure     |",
    "| :------------- | :-------------- | :--------------- | :------------ |",
    "| `SessionStart` | Once when a new | N/A (ignored).   | Flat (list of |",
    ":                : session starts. :                  : handlers).    :",
    "| `PreToolUse`   | Before a tool   | Tool name (e.g., | Grouped.      |",
    ":                : step executes.  : `run_command`).  :               :",
    "",
    "## Input/Output Contract",
    "",
    "### Common Input Fields",
    "",
    "```json",
    '{ "cwd": "/somewhere", "conversationId": "abc" }',
    "```",
    "",
    "### 1. `PreToolUse` Contract",
    "",
  ].join("\n");

  test("reads the bare version", () => {
    expect(parseAntigravityVersion("1.5.25\n")).toEqual({ version: "1.5.25" });
    expect(() => parseAntigravityVersion("agy one")).toThrow("unrecognized");
  });

  test("reads flags and subcommands from the help text", () => {
    const facts = extractAntigravityCliFacts(help);

    expect(facts.map(({ key }) => key)).toEqual([
      "command.acp",
      "command.remote-control",
      "flag.--add-dir",
      "flag.-c",
    ]);
    expect(facts[0]).toEqual({
      key: "command.acp",
      source: "help",
      subject: "cli",
      value: { description: "Start the ACP stdio server" },
    });
  });

  test("rejects help text with no list of subcommands", () => {
    expect(() => extractAntigravityCliFacts("  --x   y\n")).toThrow(
      "no list of subcommands"
    );
  });

  test("reads hook events from the wrapped table and the common fields", () => {
    const facts = extractAntigravityHookFacts(hooksDoc);

    expect(facts).toEqual([
      {
        key: "event.PreToolUse",
        source: "bundled-docs",
        subject: "hooks",
        value: {
          matcher: "Tool name (e.g., `run_command`).",
          structure: "Grouped.",
          when: "Before a tool step executes.",
        },
      },
      {
        key: "event.SessionStart",
        source: "bundled-docs",
        subject: "hooks",
        value: {
          matcher: "N/A (ignored).",
          structure: "Flat (list of handlers).",
          when: "Once when a new session starts.",
        },
      },
      {
        key: "payload.common",
        source: "bundled-docs",
        subject: "hooks",
        value: { fields: ["conversationId", "cwd"] },
      },
    ]);
  });

  test("rejects a hook table whose columns changed", () => {
    const changed = hooksDoc.replace("Matcher target", "Matches on    ");

    expect(() => extractAntigravityHookFacts(changed)).toThrow("new columns");
  });

  test("rejects a document with no event section", () => {
    expect(() => extractAntigravityHookFacts("# Hooks\n")).toThrow(
      'no "## Supported Event Types" section'
    );
  });
});
