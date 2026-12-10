import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { claude, codex, cursor } from "@skillset/legend";
import * as cursorModule from "@skillset/legend/cursor";
import { hooks, readHookPayload } from "@skillset/legend/hooks";
import { hosts, readHostEnv } from "@skillset/legend/hosts";
import { payloads } from "@skillset/legend/payloads";
import { placements } from "@skillset/legend/placements";
import { providers } from "@skillset/legend/providers";
import { readSessionEnv, sessions } from "@skillset/legend/sessions";
import { worktrees } from "@skillset/legend/worktrees";

const require = createRequire(import.meta.url);
const packedJson = (file) =>
  JSON.parse(
    readFileSync(require.resolve(`@skillset/legend/${file}`), "utf-8")
  );

assert.deepEqual(hooks, packedJson("hooks.json"));
assert.equal(
  packedJson("hooks.schema.json").properties.schemaVersion.const,
  hooks.schemaVersion
);
assert.equal(
  hooks.events.UserPromptSubmit.providers.cursor.nativeName,
  "beforeSubmitPrompt"
);
assert.equal(hooks.events["not-a-recorded-event"], undefined);

for (const [name, legend] of [
  ["hosts", hosts],
  ["payloads", payloads],
  ["placements", placements],
  ["providers", providers],
  ["sessions", sessions],
  ["worktrees", worktrees],
]) {
  assert.deepEqual(legend, packedJson(`${name}.json`));
  assert.equal(
    packedJson(`${name}.schema.json`).properties.schemaVersion.const,
    legend.schemaVersion
  );
}
assert.deepEqual(payloads.fields.turnId.providers.cursor.nativeFields, [
  "generation_id",
]);
assert.equal(payloads.fields["not-a-recorded-field"], undefined);
assert.equal(
  sessions.providers.claude.envVars.CLAUDE_CODE_SESSION_ID.hookField,
  "session_id"
);
assert.equal(
  sessions.providers.cursor.envVars.CURSOR_CONVERSATION_ID.status,
  "unverified"
);
assert.equal(
  placements.providers.cursor.pluginParity.workingDirectory.parity,
  "differs"
);
assert.equal(placements.providers["not-a-recorded-target"], undefined);
const t3Provider = providers.providers.find((provider) => provider.id === "t3code");
assert.ok(t3Provider);
assert.deepEqual(t3Provider.capabilities, ["host", "worktrees"]);
assert.equal(worktrees.providers.t3code.capabilities.setup.activatingSurface, "t3.json");

const reading = readHookPayload("cursor", {
  conversation_id: "conv",
  hook_event_name: "beforeSubmitPrompt",
  prompt: "hello",
  session_id: "not-a-cursor-field",
});
assert.equal(reading.ok, true);
assert.deepEqual(reading.events, ["BeforeSubmitPrompt", "UserPromptSubmit"]);
assert.deepEqual(reading.fields.conversationId, {
  fidelity: "partial",
  nativeField: "conversation_id",
  status: "read",
  value: "conv",
});
assert.deepEqual(reading.fields.prompt, {
  nativeField: "prompt",
  status: "withheld",
});
assert.equal(readHookPayload("cursor", "not an object").ok, false);

const blockedPaths = [
  "/dist/index.js",
  "/gemini",
  "/dist/hooks.js",
  "/dist/hooks.json",
  "/dist/hosts.js",
  "/dist/payloads.json",
  "/dist/sessions.js",
  "/provider-validation",
  "/src/index.ts",
];
// Bun resolves package metadata even when the exports map omits it.
if (!process.versions.bun) {
  blockedPaths.push("/package.json");
}
await Promise.all(
  blockedPaths.map((path) => {
    const specifier = `@skillset/legend${path}`;
    return assert.rejects(
      () => import(specifier),
      `${specifier} must not resolve`
    );
  })
);

const session = readSessionEnv({
  CLAUDECODE: "1",
  CLAUDE_CODE_SESSION_ID: "c1",
  CURSOR_USER_EMAIL: "someone@example.com",
});
assert.equal(session.providers.claude.distinctive, true);
assert.equal(session.providers.claude.vars.CLAUDE_CODE_SESSION_ID.value, "c1");
assert.equal(session.providers.cursor.vars.CURSOR_USER_EMAIL.status, "withheld");
assert.equal(session.providers.codex.distinctive, false);

const located = readHostEnv({
  TMUX: "/tmp/tmux-1/default,1,0",
  TMUX_PANE: "%3",
  ZED_TERM: "true",
});
assert.deepEqual(
  located.hosts.map(({ host }) => host),
  ["zed", "tmux"]
);
assert.equal(located.hosts[1].fields.pane, "%3");
assert.equal(located.hosts[1].sources.pane, "TMUX_PANE");
assert.equal(
  readHookPayload("claude", {
    hook_event_name: "Notification",
    notification_type: "idle_prompt",
    session_id: "c1",
  }).fields.notificationType.value,
  "idle_prompt"
);

assert.equal(cursorModule.cursor, cursor);
assert.equal(cursor.target, "cursor");
assert.equal(cursor.hooks, hooks.providers.cursor);
assert.equal(cursor.envVars, sessions.providers.cursor.envVars);
assert.equal(
  cursor.hookEvents.AfterAgentResponse,
  hooks.events.AfterAgentResponse.providers.cursor
);
assert.equal(
  codex.payloadFields.conversationId,
  payloads.fields.conversationId.providers.codex
);
assert.deepEqual(Object.keys(claude.hookEvents), Object.keys(hooks.events));
assert.deepEqual(Object.keys(claude.payloadFields), Object.keys(payloads.fields));
assert.deepEqual(
  Object.keys(cursorModule).sort(),
  ["cursor", "envVars", "hookEvents", "hooks", "payloadFields", "target"]
);
