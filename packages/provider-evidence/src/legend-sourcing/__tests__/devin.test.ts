import { describe, expect, test } from "bun:test";

import {
  extractDevinCliFacts,
  extractDevinHookFacts,
  parseDevinVersion,
} from "../devin";
import { codeSpans, markdownTables } from "../markdown";

const OVERVIEW = `
## Hook Events

| Event | When it fires |
|-------|--------------|
| \`PreToolUse\` | Before a tool executes |
| \`SessionEnd\` | When a session ends |

## Hook Format

| Field | Description |
|-------|-------------|
| \`matcher\` | Regex matched against the tool name. |

### Command Hooks

| Field | Description |
|-------|-------------|
| \`session_id\` | Stable id for the session. |
| \`prompt_id\` | Per-turn id. |

## Where Hooks Live

### Project-Level

| Location | Description |
|----------|-------------|
| \`.devin/hooks.v1.json\` | Standalone hooks file |

### User-Level (Global)

| Location | Description |
|----------|-------------|
| \`~/.config/devin/config.json\` (\`%APPDATA%\\devin\\config.json\` on Windows) | User config |
`;

const LIFECYCLE = `
## PreToolUse

| Field | Description | Example |
|-------|-------------|---------|
| \`tool_name\` | Name of the tool | \`exec\`, \`edit\` |
| \`tool_input\` | Arguments | \`{}\` |

\`\`\`json
| Field | Not a table |
|-------|-------------|
\`\`\`

## SessionEnd

| Field | Description |
|-------|-------------|
| \`reason\` | Why the session ended |

## Using the Matcher

| Matcher | Matches |
|---------|---------|
| \`"^(exec\\|edit)$"\` | Only \`exec\` or \`edit\` |

### Tool names you can match

| Category | Tool names |
|----------|------------|
| Shell | \`exec\`, \`get_output\` |
| Web | \`webfetch\` |
`;

describe("markdown tables", () => {
  test("reads tables with the headings they sit under", () => {
    const tables = markdownTables(LIFECYCLE);

    expect(tables.map(({ headings }) => headings.join(" > "))).toEqual([
      "PreToolUse",
      "SessionEnd",
      "Using the Matcher",
      "Using the Matcher > Tool names you can match",
    ]);
    expect(tables[2]?.rows).toEqual([
      ['`"^(exec|edit)$"`', "Only `exec` or `edit`"],
    ]);
    expect(codeSpans("`a`, then `b`")).toEqual(["a", "b"]);
  });

  test("rejects a row whose cells do not match its header", () => {
    expect(() => markdownTables("## T\n\n| A | B |\n|---|---|\n| 1 |\n")).toThrow(
      "has 1 cells, its header has 2"
    );
  });
});

describe("devin", () => {
  test("parses the version line", () => {
    expect(parseDevinVersion("devin 3000.16.16 (37875ab7ce1e)\n")).toEqual({
      build: "37875ab7ce1e",
      version: "3000.16.16",
    });
    expect(() => parseDevinVersion("devin dev")).toThrow("unrecognized");
  });

  test("reads hook events, payloads, locations and tool names", () => {
    const facts = extractDevinHookFacts(OVERVIEW, LIFECYCLE);

    expect(facts.map(({ key }) => key)).toEqual([
      "event.PreToolUse",
      "event.SessionEnd",
      "location..devin/hooks.v1.json",
      "location.~/.config/devin/config.json",
      "payload.PreToolUse",
      "payload.SessionEnd",
      "payload.common",
      "tool.exec",
      "tool.get_output",
      "tool.webfetch",
    ]);
    expect(facts.find(({ key }) => key === "payload.PreToolUse")?.value).toEqual([
      { description: "Arguments", name: "tool_input" },
      { description: "Name of the tool", name: "tool_name" },
    ]);
    expect(
      facts.find(({ key }) => key === "location.~/.config/devin/config.json")
        ?.value
    ).toEqual({
      alternates: ["%APPDATA%\\devin\\config.json"],
      description: "User config",
      scope: "User-Level (Global)",
    });
    expect(facts.every(({ source }) => source === "bundled-docs")).toBe(true);
  });

  test("fails when a listed event has no fields table", () => {
    const lifecycle = LIFECYCLE.replace("## SessionEnd", "## SessionClosed");

    expect(() => extractDevinHookFacts(OVERVIEW, lifecycle)).toThrow(
      "expected one table for the fields of SessionEnd, found 0"
    );
  });

  test("reads commands from manual page names", () => {
    const facts = extractDevinCliFacts([
      "devin.1",
      "devin-auth.1",
      "devin-auth-login.1",
      "devin-auth-help-login.1",
      "devin-help.1",
    ]);

    expect(facts.map(({ key }) => key)).toEqual([
      "command.auth",
      "command.auth-login",
    ]);
    expect(() => extractDevinCliFacts(["README"])).toThrow("unexpected file");
  });
});
