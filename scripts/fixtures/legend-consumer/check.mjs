import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { hooks, readHookPayload } from "@skillset/legend/hooks";
import { payloads } from "@skillset/legend/payloads";
import { sessions } from "@skillset/legend/sessions";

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
  ["payloads", payloads],
  ["sessions", sessions],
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

const reading = readHookPayload("cursor", {
  conversation_id: "conv",
  hook_event_name: "beforeSubmitPrompt",
  prompt: "hello",
  session_id: "not-a-cursor-field",
});
assert.equal(reading.ok, true);
assert.deepEqual(reading.events, ["BeforeSubmitPrompt", "UserPromptSubmit"]);
assert.deepEqual(reading.fields.conversationId, {
  fidelity: "equivalent",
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
  "",
  "/dist/hooks.js",
  "/dist/hooks.json",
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
