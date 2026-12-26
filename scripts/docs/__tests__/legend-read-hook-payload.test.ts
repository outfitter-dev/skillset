import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

import { readHookPayloadWith } from "../../../packages/legend/src/read-hook-payload";
import type { HookReaderLegends, HookPayloadReading } from "../../../packages/legend/src/read-hook-payload";

const LEGEND = new URL("../../../docs/reference/legend/v1/", import.meta.url);
const readJson = async (name: string) => JSON.parse(await readFile(new URL(name, LEGEND), "utf8"));
const legends: HookReaderLegends = {
  hooks: await readJson("hooks.json"),
  payloads: await readJson("payloads.json"),
};

const read = (target: string, payload: unknown, content = false): HookPayloadReading => {
  const result = readHookPayloadWith(legends, target, payload, { content });
  if (!result.ok) throw new Error(result.error);
  return result;
};

test("reads a Claude tool event into legend field names", () => {
  const { events, fields, nativeEvent } = read("claude", {
    agent_id: "agent-7",
    cwd: "/repo",
    hook_event_name: "PreToolUse",
    session_id: "c1",
    tool_name: "Bash",
    tool_use_id: "toolu_1",
    transcript_path: "/home/u/.claude/projects/x.jsonl",
  });
  expect(nativeEvent).toBe("PreToolUse");
  expect(events).toEqual(["PreToolUse"]);
  expect(fields.conversationId).toEqual({
    fidelity: "equivalent",
    nativeField: "session_id",
    status: "read",
    value: "c1",
  });
  expect(fields.agentId).toMatchObject({ status: "read", value: "agent-7" });
  expect(fields.toolName).toMatchObject({ status: "read", value: "Bash" });
  expect(fields.cwd).toMatchObject({ status: "read", value: "/repo" });
  expect(fields.turnId).toMatchObject({ status: "absent" });
  expect(fields.parentConversationId?.status).toBe("unavailable");
  expect(fields.prompt).toEqual({ present: false, status: "outOfScope" });
});

test("reads Codex and Cursor identity from their own field names", () => {
  const codex = read("codex", {
    hook_event_name: "PostToolUse",
    session_id: "s1",
    tool_name: "shell",
    turn_id: "t1",
  });
  expect(codex.fields.conversationId).toMatchObject({ nativeField: "session_id", value: "s1" });
  expect(codex.fields.turnId).toMatchObject({ nativeField: "turn_id", value: "t1" });

  const cursor = read("cursor", {
    conversation_id: "conv",
    generation_id: "gen",
    hook_event_name: "beforeSubmitPrompt",
    prompt: "hello",
  });
  expect(cursor.fields.conversationId).toMatchObject({ nativeField: "conversation_id", value: "conv" });
  expect(cursor.fields.turnId).toMatchObject({ nativeField: "generation_id", value: "gen" });
  // Cursor uses one native event for two legend events.
  expect(cursor.events).toEqual(["BeforeSubmitPrompt", "UserPromptSubmit"]);
  // A Codex or Claude field name means nothing on Cursor.
  expect(read("cursor", { hook_event_name: "stop", session_id: "s1" }).fields.conversationId?.status).toBe("absent");
});

test("never reads a near-miss key as the mapped field", () => {
  const { fields } = read("claude", {
    "conversation-id": "c",
    hook_event_name: "Stop",
    SESSION_ID: "c",
    sessionId: "c",
  });
  expect(fields.conversationId).toEqual({ fidelity: "equivalent", status: "absent" });
});

test("does not read a field on an event the legend scopes it out of", () => {
  const { fields } = read(
    "claude",
    { hook_event_name: "StopFailure", last_assistant_message: "API Error", session_id: "c1" },
    true
  );
  expect(fields.lastAssistantMessage).toEqual({ present: true, status: "outOfScope" });
  expect(fields.conversationId?.status).toBe("read");
});

test("reads nothing scoped when the payload has no event name", () => {
  const reading = read("claude", { session_id: "c1", tool_name: "Bash" });
  expect(reading.nativeEvent).toBeUndefined();
  expect(reading.events).toEqual([]);
  expect(reading.fields.conversationId?.status).toBe("read");
  expect(reading.fields.toolName).toEqual({ present: true, status: "outOfScope" });
});

test("withholds conversation text unless content is requested", () => {
  const payload = { hook_event_name: "UserPromptSubmit", prompt: "line one\nline two", session_id: "c1" };
  expect(read("claude", payload).fields.prompt).toEqual({ nativeField: "prompt", status: "withheld" });
  expect(read("claude", payload, true).fields.prompt).toMatchObject({ status: "read", value: "line one\nline two" });
  expect(JSON.stringify(read("claude", payload))).not.toContain("line one");
});

test("reports a malformed value as invalid without returning it", () => {
  const { fields } = read("codex", {
    cwd: "/repo\n/elsewhere",
    hook_event_name: "Stop",
    session_id: 42,
    stop_hook_active: "yes",
    turn_id: "x".repeat(257),
  });
  expect(fields.conversationId).toEqual({ nativeField: "session_id", status: "invalid" });
  expect(fields.turnId).toEqual({ nativeField: "turn_id", status: "invalid" });
  expect(fields.cwd).toEqual({ nativeField: "cwd", status: "invalid" });
  expect(fields.stopHookActive).toEqual({ nativeField: "stop_hook_active", status: "invalid" });
  for (const separator of ["\u2028", "\u2029", "\u0085", "\u007f", "\t"]) {
    expect(read("codex", { cwd: `/repo${separator}x`, hook_event_name: "Stop" }).fields.cwd?.status).toBe("invalid");
  }
  expect(read("codex", { hook_event_name: "Stop", session_id: null }).fields.conversationId?.status).toBe("absent");
  expect(read("codex", { hook_event_name: "Stop", stop_hook_active: false }).fields.stopHookActive).toMatchObject({
    status: "read",
    value: false,
  });
});

test("reads a Codex session end against its recorded event", () => {
  const reading = read("codex", { hook_event_name: "SessionEnd", reason: "exit", session_id: "s1", turn_id: "t1" });
  expect(reading.events).toEqual(["SessionEnd"]);
  expect(reading.fields.sessionEndReason).toMatchObject({ status: "read", value: "exit" });
  expect(reading.fields.turnId).toEqual({ present: true, status: "outOfScope" });
});

test("resolves newer Claude CLI names without mapping a model switch to a model request", () => {
  for (const event of ["DirectoryAdded", "Interrupt", "PreModelSwitch", "PostModelSwitch", "PreSkillShellCommand"]) {
    expect(read("claude", { hook_event_name: event }).events).toEqual([event]);
  }
  expect(read("claude", { hook_event_name: "PreModelRequest" }).events).toEqual([]);
  expect(read("codex", { hook_event_name: "PreModelSwitch" }).events).toEqual([]);
});

test("a Claude injected shell command names its tool but has no transcript tool call", () => {
  const { fields } = read("claude", {
    hook_event_name: "PreSkillShellCommand",
    tool_name: "Bash",
    tool_use_id: "cmd-1",
  });
  expect(fields.toolName).toMatchObject({ status: "read", value: "Bash" });
  expect(fields.toolUseId).toEqual({ present: true, status: "outOfScope" });
});

test("a Codex model request carries no permission mode", () => {
  for (const event of ["PreModelRequest", "PostModelRequest"]) {
    const reading = read("codex", { hook_event_name: event, session_id: "s1", turn_id: "t1" });
    expect(reading.events).toEqual([event]);
    expect(reading.fields.permissionMode).toEqual({ present: false, status: "outOfScope" });
    expect(reading.fields.turnId).toMatchObject({ status: "read", value: "t1" });
  }
});

test("an event the hooks legend does not record still reads unscoped fields", () => {
  const reading = read("codex", { hook_event_name: "NotRecordedYet", session_id: "s1" });
  expect(reading.events).toEqual([]);
  expect(reading.fields.conversationId).toMatchObject({ status: "read", value: "s1" });
});

test("rejects a payload that is not an object and a target the legend does not cover", () => {
  for (const payload of [null, "text", 3, ["session_id"]]) {
    expect(readHookPayloadWith(legends, "claude", payload)).toEqual({ error: "payload is not a JSON object", ok: false });
  }
  expect(readHookPayloadWith(legends, "gemini", {})).toEqual({ error: "unknown target: gemini", ok: false });
  expect(readHookPayloadWith(legends, "__proto__", {}).ok).toBe(false);
});

test("returns a status for every legend field on every target", () => {
  const ids = Object.keys(legends.payloads.fields).sort();
  for (const target of ["claude", "codex", "cursor"]) {
    expect(Object.keys(read(target, {}).fields).sort()).toEqual(ids);
  }
});

test("reads a shell command from a nested native field, only for shell tools", () => {
  const bash = read("claude", {
    cwd: "/repo",
    hook_event_name: "PreToolUse",
    session_id: "c1",
    tool_input: { command: "bun run check" },
    tool_name: "Bash",
  }, true);
  expect(bash.fields.shellCommand).toMatchObject({
    nativeField: "tool_input.command",
    status: "read",
    value: "bun run check",
  });
  expect(bash.fields.shellWorkingDirectory).toMatchObject({ nativeField: "cwd", value: "/repo" });

  const readTool = read("claude", {
    hook_event_name: "PreToolUse",
    tool_input: { command: "not a shell command" },
    tool_name: "Read",
  }, true);
  expect(readTool.fields.shellCommand?.status).toBe("outOfScope");

  const unnamed = read("claude", { hook_event_name: "PreToolUse", tool_input: { command: "ls" } }, true);
  expect(unnamed.fields.shellCommand?.status).toBe("outOfScope");
});

test("reads a Cursor shell event that carries no tool name, but not an MCP launch string", () => {
  const shell = read("cursor", { command: "git status", cwd: "/repo", hook_event_name: "beforeShellExecution" }, true);
  expect(shell.fields.shellCommand).toMatchObject({ nativeField: "command", status: "read", value: "git status" });
  expect(shell.fields.shellWorkingDirectory).toMatchObject({ nativeField: "cwd", value: "/repo" });

  const tool = read("cursor", {
    hook_event_name: "preToolUse",
    tool_input: { command: "ls", working_directory: "/repo/sub" },
    tool_name: "Shell",
  }, true);
  expect(tool.fields.shellCommand).toMatchObject({ nativeField: "tool_input.command", value: "ls" });
  expect(tool.fields.shellWorkingDirectory).toMatchObject({ nativeField: "tool_input.working_directory", value: "/repo/sub" });

  const mcp = read("cursor", { command: "npx server", hook_event_name: "beforeMCPExecution" }, true);
  expect(mcp.fields.shellCommand?.status).toBe("outOfScope");
});

test("withholds a shell command unless content is requested", () => {
  const { fields } = read("codex", {
    hook_event_name: "PreToolUse",
    tool_input: { command: "echo secret" },
    tool_name: "Bash",
  });
  expect(fields.shellCommand).toEqual({ nativeField: "tool_input.command", status: "withheld" });
});

test("does not report the directory after a shell command as where it started", () => {
  // A successful `cd src` leaves the after-tool payload's cwd at the new directory.
  for (const [target, hookEventName] of [
    ["claude", "PostToolUse"],
    ["claude", "PostToolUseFailure"],
    ["codex", "PostToolUse"],
  ] as const) {
    const after = read(target, {
      cwd: "/repo/src",
      hook_event_name: hookEventName,
      tool_input: { command: "cd src" },
      tool_name: "Bash",
    }, true);
    expect(after.fields.shellWorkingDirectory?.status).toBe("outOfScope");
    expect(after.fields.shellCommand).toMatchObject({ status: "read", value: "cd src" });
  }
});
