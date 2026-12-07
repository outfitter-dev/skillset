import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

import { readDeclarations } from "../declarations";
import { extractGeminiHookFacts } from "../gemini";

const released = () =>
  readFile(
    new URL("fixtures/gemini-hook-types-0.72.1.d.ts.txt", import.meta.url),
    "utf8"
  );

describe("declarations", () => {
  test("reads exported enums, interfaces and literal unions only", () => {
    const declared = readDeclarations(`
      export declare enum Kind { A = "a", B = "b" }
      declare enum Hidden { X = "x" }
      export interface Base { id: string; }
      export interface Thing extends Base {
        name?: string;
        nested: { deep: number;
          more: string };
        method(): void;
      }
      export type Choice = 'yes' | 'no' | undefined;
      export type Other = string | number;
    `);

    expect([...declared.enums]).toEqual([["Kind", ["a", "b"]]]);
    expect(declared.interfaces.get("Thing")).toEqual({
      extends: ["Base"],
      fields: [
        { name: "name", optional: true, type: "string" },
        { name: "nested", optional: false, type: "{ deep: number; more: string }" },
      ],
    });
    expect([...declared.literalUnions]).toEqual([["Choice", ["yes", "no"]]]);
  });

  test("rejects an enum member that is not a string", () => {
    expect(() => readDeclarations("export declare enum N { A = 1 }")).toThrow(
      "not a string"
    );
  });
});

describe("gemini hook types", () => {
  test("reads the events and payloads of the 0.72.1 release", async () => {
    const facts = extractGeminiHookFacts(await released());
    const events = facts
      .filter(({ key }) => key.startsWith("event."))
      .map(({ key }) => key.slice("event.".length));

    expect(events).toEqual([
      "AfterAgent",
      "AfterModel",
      "AfterTool",
      "BeforeAgent",
      "BeforeModel",
      "BeforeTool",
      "BeforeToolSelection",
      "Notification",
      "PreCompress",
      "SessionEnd",
      "SessionStart",
    ]);
    expect(facts.every(({ source }) => source === "core-hook-types")).toBe(true);
    expect(facts.find(({ key }) => key === "payload.common")?.value).toEqual([
      { name: "cwd", optional: false, type: "string" },
      { name: "hook_event_name", optional: false, type: "string" },
      { name: "session_id", optional: false, type: "string" },
      { name: "timestamp", optional: false, type: "string" },
      { name: "transcript_path", optional: false, type: "string" },
    ]);
    expect(facts.find(({ key }) => key === "payload.SessionEnd")?.value).toEqual(
      [{ name: "reason", optional: false, type: "SessionEndReason" }]
    );
    expect(
      facts.find(({ key }) => key === "values.sessionEndReason")?.value
    ).toEqual(["exit", "clear", "logout", "prompt_input_exit", "other"]);
    expect(facts.find(({ key }) => key === "event.SessionEnd")?.value).toEqual({
      hasOwnOutput: false,
    });
  });

  test("fails when an event has no input declaration", async () => {
    const text = (await released()).replace(
      "export interface SessionEndInput",
      "export interface SessionEndedInput"
    );

    expect(() => extractGeminiHookFacts(text)).toThrow(
      "SessionEndInput is not declared"
    );
  });

  test("fails when the events enum is missing", () => {
    expect(() => extractGeminiHookFacts("export interface HookInput {}")).toThrow(
      "HookEventName is not declared"
    );
  });
});
