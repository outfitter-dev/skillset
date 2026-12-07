import { describe, expect, test } from "bun:test";

import { readDeclarations } from "../declarations";
import { extractOpenCodeHookFacts } from "../opencode";

/** A small stand-in shaped like `Hooks` in `@opencode-ai/plugin`. */
const PLUGIN_TYPES = `
  export interface Hooks {
    dispose?: () => Promise<void>;
    event?: (input: { event: Event }) => Promise<void>;
    tool?: { [key: string]: ToolDefinition };
    "tool.execute.before"?: (input: {
      tool: string;
      sessionID: string;
      callID?: string;
    }, output: {
      args: any;
    }) => Promise<void>;
    "permission.ask"?: (input: Permission, output: {
      status: "ask" | "deny" | "allow";
    }) => Promise<void>;
    "experimental.text.complete"?: (input: {
      sessionID: string;
    }, output: {
      text: string;
    }) => Promise<void>;
  }
`;

describe("declarations: function fields", () => {
  test("reads parameter names and object parameter fields", () => {
    const hooks = readDeclarations(PLUGIN_TYPES).interfaces.get("Hooks");
    const before = hooks?.fields.find(({ name }) => name === "tool.execute.before");
    expect(before?.parameters).toEqual([
      {
        fields: [
          { name: "tool", optional: false, type: "string" },
          { name: "sessionID", optional: false, type: "string" },
          { name: "callID", optional: true, type: "string" },
        ],
        name: "input",
        type: "{ tool: string; sessionID: string; callID?: string; }",
      },
      {
        fields: [{ name: "args", optional: false, type: "any" }],
        name: "output",
        type: "{ args: any; }",
      },
    ]);
    const tool = hooks?.fields.find(({ name }) => name === "tool");
    expect(tool?.parameters).toBeUndefined();
  });
});

describe("opencode", () => {
  test("reads hooks and other extension points from the plugin types", () => {
    const facts = extractOpenCodeHookFacts(PLUGIN_TYPES);

    expect(facts.map(({ key }) => key)).toEqual([
      "event.experimental.text.complete",
      "event.permission.ask",
      "event.tool.execute.before",
      "extension.dispose",
      "extension.event",
      "extension.tool",
    ]);
    expect(facts.every(({ source, subject }) => source === "plugin-types" && subject === "hooks")).toBe(true);
    expect(facts.find(({ key }) => key === "event.tool.execute.before")?.value).toEqual({
      experimental: false,
      input: {
        fields: [
          { name: "callID", optional: true },
          { name: "sessionID", optional: false },
          { name: "tool", optional: false },
        ],
      },
      output: { fields: [{ name: "args", optional: false }] },
    });
    expect(facts.find(({ key }) => key === "event.permission.ask")?.value).toEqual({
      experimental: false,
      input: { type: "Permission" },
      output: { fields: [{ name: "status", optional: false }] },
    });
    expect(facts.find(({ key }) => key === "event.experimental.text.complete")?.value).toMatchObject({
      experimental: true,
    });
  });

  test("fails when the Hooks interface is missing or holds no hooks", () => {
    expect(() => extractOpenCodeHookFacts("export interface Other { a: string; }")).toThrow(
      "Hooks is not declared"
    );
    expect(() =>
      extractOpenCodeHookFacts("export interface Hooks { tool?: { [key: string]: unknown }; }")
    ).toThrow("no hooks were read");
  });
});
