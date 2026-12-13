import { expect, test } from "bun:test";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { buildSkillsetResult, verifySkillsetResult } from "../build";
import { validateHookDefinition } from "../hooks";
import type { JsonRecord } from "../types";

const sourcePath = "hooks/hooks.json";
const handler = { server: "workspace", tool: "annotate", type: "mcp_tool" };
const commandHandler = { command: "echo checking", type: "command" };
const group = (event: string, value: JsonRecord) => ({
  hooks: { [event]: [{ hooks: [value] }] },
});

const validate = (source: JsonRecord) =>
  validateHookDefinition(source, { sourcePath, target: "codex" });

test("native Codex plugin hooks preserve MCP input without treating data as a shell command", async () => {
  const root = await createTestFixtureRoot("skillset-codex-mcp-hook-");
  const plugin = path.join(root, ".skillset/plugins/demo");
  const source = group("PreToolUse", {
    ...handler,
    additionalContextLimit: 10_000,
    input: { arguments: [{ flag: false }, 1, "ok"], command: "data only" },
    onFailure: "block",
    statusMessage: "Checking",
    timeout: 8,
  });
  await Bun.write(
    path.join(root, "skillset.yaml"),
    "compile:\n  targets: [codex]\n"
  );
  await Bun.write(
    path.join(plugin, "skillset.yaml"),
    "skillset:\n  name: demo\n"
  );
  await Bun.write(path.join(plugin, sourcePath), JSON.stringify(source));
  const build = await buildSkillsetResult(root);
  expect(build.ok).toBe(true);
  expect(
    await Bun.file(path.join(root, "plugins/demo", sourcePath)).json()
  ).toEqual(source);
  const verified = await verifySkillsetResult(root);
  expect(verified.ok).toBe(true);
});

test("native Codex MCP handlers can omit input and do not allow the SessionEnd event", () => {
  expect(() => validate(group("SessionStart", handler))).not.toThrow();
  expect(() =>
    validate(group("Interrupt", { ...handler, timeout: 3 }))
  ).not.toThrow();
  expect(() => validate(group("SessionEnd", handler))).toThrow(
    /SessionEnd.*only runs type: command/u
  );
  expect(() => validate({ hooks: { SessionStart: [handler] } })).toThrow(
    /group/u
  );
});

const forMatcher = (matcher: JsonRecord | string) => ({
  hooks: { PreToolUse: [{ hooks: [handler], matcher }] },
});

test("Codex MCP handlers require string group matchers", () => {
  expect(() => validate(forMatcher("Bash"))).not.toThrow();
  expect(() => validate(forMatcher({ tool: "Bash" }))).toThrow(
    /mcp_tool.*matcher/u
  );
});

test("Codex rejects unsupported matcher syntax without guessing escaped, class or commented text", () => {
  for (const matcher of [
    "(?=Bash)Bash",
    "(?!Write)Bash",
    "(?<=run)Bash",
    "(?<!run)Bash",
    "[]x](?=Bash)",
    "(?x:ignored)#(?=Write)",
    "(?x)(?-x:#(?=Write))",
  ]) {
    expect(() => validate(forMatcher(matcher))).toThrow(/invalid.*matcher/iu);
    expect(() =>
      validate({
        hooks: { PreToolUse: [{ hooks: [commandHandler], matcher }] },
      })
    ).toThrow(/invalid.*matcher/iu);
  }
  for (const matcher of [
    String.raw`\(\?=Bash\)`,
    "[(?=)]",
    "[a[b](?=)]",
    "[](?=)]",
    "[^](?=)]",
    "(?Rx)# (?= ignored)\nBash",
    "(?x)[a#](?= ignored)\nb]",
    "(?x)# (?= ignored)\nBash",
    "(?x:# (?= ignored)\nBash)",
    "(?P<tool>Bash)",
  ]) {
    expect(() => validate(forMatcher(matcher))).not.toThrow();
  }
});

test("Codex command handlers require command even beside a valid MCP handler", () => {
  expect(() => validate(group("PreToolUse", { type: "command" }))).toThrow(
    /command.*requires.*command/iu
  );
  expect(() =>
    validate({
      hooks: {
        PreToolUse: [{ hooks: [handler, { type: "command" }] }],
      },
    })
  ).toThrow(/command.*requires.*command/iu);
});

test.each([
  ["unknownOption", true],
  ["onFailure", "abort"],
  ["additionalContextLimit", -1],
  ["additionalContextLimit", 1.5],
  ["commandWindows", 42],
  ["command_windows", "  "],
] as const)(
  "Codex checks command option %s in single and mixed groups",
  (field, value) => {
    const command = { ...commandHandler, [field]: value };
    for (const hooks of [[command], [handler, command]]) {
      expect(() => validate({ hooks: { PreToolUse: [{ hooks }] } })).toThrow(
        field
      );
    }
  }
);

test("Codex commands and MCP tools have different context spilling rules", () => {
  for (const additionalContextLimit of [0, 10_001]) {
    expect(() =>
      validate(
        group("PreToolUse", { ...commandHandler, additionalContextLimit })
      )
    ).not.toThrow();
    expect(() =>
      validate(group("PreToolUse", { ...handler, additionalContextLimit }))
    ).toThrow(/additionalContextLimit/u);
  }
  expect(() =>
    validate(group("Stop", { ...commandHandler, additionalContextLimit: 32 }))
  ).toThrow(/additionalContextLimit/u);
});

test("Codex command hooks retain Windows aliases and honor event constraints", () => {
  for (const key of ["commandWindows", "command_windows"]) {
    expect(() =>
      validate(
        group("SessionEnd", {
          ...commandHandler,
          [key]: "echo end",
          timeout: 3,
        })
      )
    ).not.toThrow();
  }
  expect(() =>
    validate(
      group("SessionStart", {
        ...commandHandler,
        commandWindows: "echo a",
        command_windows: "echo b",
      })
    )
  ).toThrow(/commandWindows/u);
  expect(() =>
    validate(group("SessionEnd", { ...commandHandler, timeout: 4 }))
  ).toThrow(/timeout/u);
  for (const event of ["SessionEnd", "PreModelRequest", "PostModelRequest"]) {
    expect(() =>
      validate(group(event, { ...commandHandler, onFailure: "block" }))
    ).toThrow(/onFailure/u);
  }
});

test("Codex MCP status belongs on the handler and follows Skillset's non-empty string contract", () => {
  for (const statusMessage of [false, "", "  "]) {
    expect(() =>
      validate(group("PreToolUse", { ...handler, statusMessage }))
    ).toThrow(/statusMessage/u);
  }
  const wrongLevel = { hooks: [handler], statusMessage: "Checking" };
  expect(() => validate({ hooks: { PreToolUse: [wrongLevel] } })).toThrow(
    "group statusMessage must be set on each handler"
  );
});

test("a malformed native group cannot bypass Codex handler validation", () => {
  expect(() =>
    validate({ hooks: { PreToolUse: { hooks: [handler] } } })
  ).toThrow(/PreToolUse.*array/u);
  expect(() =>
    validate({ hooks: { PreToolUse: [{ hooks: [handler, null] }] } })
  ).toThrow(/handlers must be objects/u);
});

test.each([
  ["server", ""],
  ["tool", "  "],
  ["tool", 3],
  ["input", []],
  ["input", { nested: [null] }],
  ["input", { unsafe: Number.MAX_SAFE_INTEGER + 1 }],
  ["async", true],
  ["command", "echo unused"],
  ["timeout", 0],
  ["timeout", 1.5],
  ["onFailure", "abort"],
  ["additionalContextLimit", 0],
  ["additionalContextLimit", 10_001],
] as const)(
  "rejects invalid Codex MCP handler field %s (%j)",
  (field, value) => {
    expect(() =>
      validate(group("PreToolUse", { ...handler, [field]: value }))
    ).toThrow(new RegExp(`mcp_tool.*${field}`, "u"));
  }
);

test("rejects Codex MCP options that discovery would skip, clamp or ignore", () => {
  for (const event of ["PreModelRequest", "PostModelRequest"]) {
    expect(() =>
      validate(group(event, { ...handler, onFailure: "block" }))
    ).toThrow(/onFailure/u);
    expect(() =>
      validate(group(event, { ...handler, onFailure: "continue" }))
    ).not.toThrow();
  }
  expect(() =>
    validate(group("Interrupt", { ...handler, timeout: 4 }))
  ).toThrow(/timeout/u);
  expect(() =>
    validate(group("Stop", { ...handler, additionalContextLimit: 30 }))
  ).toThrow(/additionalContextLimit/u);
});
