import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

import { readSessionEnvWith } from "../../../packages/legend/src/read-session-env";
import type { SessionsLegendInput } from "../../../packages/legend/src/read-session-env";

const legend: SessionsLegendInput = JSON.parse(
  await readFile(new URL("../../../docs/reference/legend/v1/sessions.json", import.meta.url), "utf8")
);
const read = (env: Record<string, string | undefined>, personal = false) =>
  readSessionEnvWith(legend, env, { personal }).providers;

test("reads the variables the legend lists and leaves the rest out", () => {
  const { claude, codex, cursor } = read({
    CLAUDECODE: "1",
    CLAUDE_CODE_SESSION_ID: "c1",
    HOME: "/home/u",
    claude_code_remote: "true",
  });
  expect(Object.keys(claude?.vars ?? {})).toEqual(["CLAUDECODE", "CLAUDE_CODE_SESSION_ID"]);
  expect(claude?.vars.CLAUDE_CODE_SESSION_ID).toEqual({
    evidence: "documented",
    hookField: "session_id",
    role: "session-id",
    sharedWith: [],
    status: "read",
    value: "c1",
  });
  expect(claude?.vars.CLAUDECODE).toMatchObject({ matchesRecordedValue: true, value: "1" });
  expect(claude?.distinctive).toBe(true);
  expect(codex).toEqual({ distinctive: false, vars: {} });
  expect(cursor).toEqual({ distinctive: false, vars: {} });
});

test("reports a value that differs from the one the legend records", () => {
  const reading = read({ CLAUDECODE: "yes" }).claude?.vars.CLAUDECODE;
  expect(reading).toMatchObject({ matchesRecordedValue: false, status: "read", value: "yes" });
});

test("a name two providers share is reported for both and is not distinctive", () => {
  const { claude, codex, cursor } = read({ CLAUDE_PLUGIN_ROOT: "/plugin", CLAUDE_PROJECT_DIR: "/repo" });
  expect(claude?.vars.CLAUDE_PLUGIN_ROOT?.sharedWith).toEqual(["codex"]);
  expect(codex?.vars.CLAUDE_PLUGIN_ROOT?.sharedWith).toEqual(["claude"]);
  expect(cursor?.vars.CLAUDE_PROJECT_DIR?.sharedWith).toEqual(["claude"]);
  expect([claude?.distinctive, codex?.distinctive, cursor?.distinctive]).toEqual([false, false, false]);
});

test("unverified variables and ones the provider only reads are not distinctive", () => {
  const { codex, cursor } = read({ CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "x", CURSOR_CONVERSATION_ID: "k1" });
  expect(cursor?.vars.CURSOR_CONVERSATION_ID).toMatchObject({ evidence: "unverified", status: "read" });
  expect(cursor?.distinctive).toBe(false);
  expect(codex?.vars.CODEX_INTERNAL_ORIGINATOR_OVERRIDE?.status).toBe("read");
  expect(codex?.distinctive).toBe(false);
});

test("withholds personal data unless it is requested", () => {
  const env = { CURSOR_USER_EMAIL: "someone@example.com" };
  const withheld = read(env).cursor;
  expect(withheld?.vars.CURSOR_USER_EMAIL).toEqual({
    evidence: "documented",
    role: "user-email",
    sharedWith: [],
    status: "withheld",
  });
  expect(withheld?.distinctive).toBe(false);
  expect(JSON.stringify(read(env))).not.toContain("someone@example.com");
  expect(read(env, true).cursor?.vars.CURSOR_USER_EMAIL).toMatchObject({ status: "read", value: "someone@example.com" });
});

test("rejects empty, multi-line, control-character and oversized values", () => {
  for (const value of ["", "a\nb", "a\u0000b", "a\u2028b", "a\u0085b", "x".repeat(4097)]) {
    const { codex } = read({ CODEX_THREAD_ID: value });
    expect(codex?.vars.CODEX_THREAD_ID).toEqual({
      evidence: "source",
      role: "thread-id",
      sharedWith: [],
      status: "invalid",
    });
    expect(codex?.distinctive).toBe(false);
  }
});

test("reads only own string properties", () => {
  const inherited: Record<string, string | undefined> = Object.create({ CODEX_THREAD_ID: "t1" });
  inherited.CODEX_SESSION_ID = undefined;
  expect(read(inherited).codex?.vars).toEqual({});
});

test("ignores a differently cased name in an environment that resolves names without regard to case", () => {
  const stored: Record<string, string> = { claude_code_session_id: "c1", CODEX_THREAD_ID: "t1" };
  const find = (key: string | symbol) =>
    typeof key === "string" ? Object.keys(stored).find((name) => name.toUpperCase() === key.toUpperCase()) : undefined;
  const env = new Proxy(stored, {
    get: (target, key) => {
      const name = find(key);
      return name === undefined ? undefined : target[name];
    },
    getOwnPropertyDescriptor: (target, key) => {
      const name = find(key);
      return name === undefined ? undefined : { configurable: true, enumerable: true, value: target[name], writable: true };
    },
    has: (_target, key) => find(key) !== undefined,
  });
  expect(Object.hasOwn(env, "CLAUDE_CODE_SESSION_ID")).toBe(true);
  const { claude, codex } = read(env);
  expect(claude).toEqual({ distinctive: false, vars: {} });
  expect(codex?.vars.CODEX_THREAD_ID).toMatchObject({ status: "read", value: "t1" });
});

test("every personal role in the legend is withheld by default", () => {
  const personal = legend.targets.flatMap((target) =>
    Object.entries(legend.providers[target]?.envVars ?? {})
      .filter(([name]) => /EMAIL|USER(?:NAME)?$/.test(name))
      .map(([name]) => [target, name] as const)
  );
  expect(personal.length).toBeGreaterThan(0);
  for (const [target, name] of personal) {
    expect(read({ [name]: "v" })[target]?.vars[name]?.status).toBe("withheld");
  }
});
