import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020";

import { getProviderHookEvidence } from "@skillset/provider-evidence";
import { hooksLegendSchema } from "@skillset/schema";
import { assessPinnedCapabilityJudgment, capabilityAuthorityHash } from "../../../packages/core/src/capability-fidelity";
import { nativeHookEventName } from "../../../packages/core/src/hook-capabilities";
import { buildHooksLegend } from "../../../packages/core/src/hooks-legend";
import { assertHooksLegendIntegrity, buildHooksLegendArtifacts } from "../../hooks-legend-artifacts";

test("projects the entire pinned inventory without treating name resolution as equivalence", () => {
  const legend = buildHooksLegend();
  for (const target of legend.targets) {
    const names = getProviderHookEvidence(target).events
      .map(({ name }) => nativeHookEventName(target, name)).sort();
    expect(Object.keys(legend.providers[target].events)).toEqual(names);
    expect(legend.providers[target].installedRuntime).toBe("unknown");
  }

  expect(legend.events.UserPromptSubmit?.providers).toMatchObject({
    claude: { fidelity: "equivalent", nativeName: "UserPromptSubmit" },
    codex: { fidelity: "equivalent", nativeName: "UserPromptSubmit" },
    cursor: { fidelity: "equivalent", nativeName: "beforeSubmitPrompt" },
  });
  const cursor = legend.providers.cursor;
  expect(cursor.nativeNamesByAlias.UserPromptSubmit).toEqual(["beforeSubmitPrompt"]);
  expect(cursor.nativeNamesByAlias.beforeSubmitPrompt).toEqual(["beforeSubmitPrompt"]);
  expect(cursor.events.beforeSubmitPrompt?.skillsetEventIds).toEqual(["BeforeSubmitPrompt", "UserPromptSubmit"]);
  expect(legend.events.BeforeSubmitPrompt?.providers.cursor.fidelity).toBe("unknown");

  expect(legend.events.WorkspaceOpen?.providers).toMatchObject({
    claude: { fidelity: "unavailable" },
    codex: { fidelity: "unavailable" },
    cursor: { fidelity: "provider-only", nativeName: "workspaceOpen" },
  });
});

test("retains native PreToolUse constraints and makes field-level evidence gaps visible", () => {
  const legend = buildHooksLegend();
  expect(legend.providers.claude.events.PreToolUse).toMatchObject({
    matcher: { subject: "tool", evaluation: "exact-list-or-regex" },
    handlerTypes: ["agent", "command", "http", "mcp_tool", "prompt"],
    canBlock: true,
  });
  expect(legend.providers.codex.events.PreToolUse).toMatchObject({
    matcher: { subject: "tool", evaluation: "provider-native" },
    handlerTypes: ["command", "mcp_tool"],
    canBlock: true,
    input: { coverage: "field-inventory", schemaRef: { url: expect.stringMatching(/\/[a-f0-9]{40}\//u) } },
  });
  expect(legend.providers.cursor.events.preToolUse).toMatchObject({
    matcher: { subject: "tool", evaluation: "provider-native" },
    handlerTypes: ["command", "prompt"],
    canBlock: true,
    input: { coverage: "field-inventory" },
    output: { recognizedFields: ["agent_message", "permission", "updated_input", "user_message"] },
  });
  const cursorInput = legend.providers.cursor.events.preToolUse?.input;
  expect(cursorInput && "fields" in cursorInput ? cursorInput.fields : []).toEqual(
    expect.arrayContaining([{ name: "tool_input", required: false }, { name: "conversation_id", required: true }])
  );
  expect(legend.events.PreToolUse?.providers.cursor.fidelity).toBe("partial");
});

test("Claude's new native events retain their own matchers, handlers and decision control", () => {
  const legend = buildHooksLegend();
  const { events } = legend.providers.claude;
  const handlerTypes = ["command", "http", "mcp_tool"];
  expect(events.Interrupt).toMatchObject({
    canBlock: false,
    handlerTypes,
    matcher: { evaluation: "exact-values", subject: "interrupt-source", values: ["session", "system", "user"] },
    output: { recognizedFields: ["terminalSequence"] },
  });
  expect(events.Interrupt?.input).toMatchObject({
    fields: expect.arrayContaining([{ name: "source", required: true }, { name: "via", required: false }]),
  });
  expect(events.DirectoryAdded).toMatchObject({
    canBlock: false,
    handlerTypes,
    matcher: { evaluation: "exact-values", subject: "directory-add-source", values: ["register_repo_root", "slash_command"] },
  });
  expect(events.PreSkillShellCommand).toMatchObject({
    canBlock: true,
    handlerTypes,
    input: { fields: expect.arrayContaining([{ name: "command_source", required: false }, { name: "tool_input", required: true }]) },
    matcher: { evaluation: "exact-values", subject: "tool", values: ["Bash", "PowerShell"] },
    output: { recognizedFields: expect.arrayContaining(["updatedInput"]) },
    runtimeNotes: expect.arrayContaining(["updated-input-treated-as-deny"]),
  });
  expect(events.PostModelSwitch?.runtimeNotes).toContain("plain-text-stdout-adds-context");
  for (const name of ["PreModelSwitch", "PostModelSwitch"]) {
    expect(events[name]).toMatchObject({
      canBlock: name === "PreModelSwitch",
      handlerTypes,
      input: { fields: expect.arrayContaining([{ name: "requested_model", required: true }, { name: "to_model", required: true }]) },
      matcher: { evaluation: "exact-list-or-regex", subject: "model-name", values: [] },
    });
  }
  expect(legend.providers.codex.events.Interrupt?.matcher.subject).toBe("ignored");
  expect(legend.events.Interrupt?.providers.claude.fidelity).toBe("unknown");
  expect(legend.events.PreModelSwitch?.providers.codex.nativeName).toBeUndefined();
});

test("changed authority invalidates only the relationship pinned to it", () => {
  const subject = { trigger: "first" };
  const peer = { trigger: "unchanged" };
  const review = { fidelity: "equivalent", scope: "trigger", reason: "Observed", authorityHash: capabilityAuthorityHash(subject) } as const;
  const peerReview = { ...review, authorityHash: capabilityAuthorityHash(peer) };
  expect(assessPinnedCapabilityJudgment(review, capabilityAuthorityHash(subject)).fidelity).toBe("equivalent");
  expect(assessPinnedCapabilityJudgment(review, capabilityAuthorityHash({ trigger: "changed" })).fidelity).toBe("unknown");
  expect(assessPinnedCapabilityJudgment(peerReview, capabilityAuthorityHash(peer)).fidelity).toBe("equivalent");
  expect(assessPinnedCapabilityJudgment(review, undefined).fidelity).toBe("unknown");
});

test("rejects malformed data, broken aliases, and unpinned schema links", () => {
  const legend = buildHooksLegend();
  const validate = new Ajv2020({ strict: true }).compile(hooksLegendSchema);
  expect(validate(legend)).toBe(true);
  expect(validate({ ...legend, schemaVersion: "v2" })).toBe(false);
  const cursor = { ...legend.providers.cursor, nativeNamesByAlias: {} };
  expect(() => assertHooksLegendIntegrity({
    ...legend, providers: { ...legend.providers, cursor },
  })).toThrow("missing an alias");
  const id = legend.providers.codex.evidenceIds[0]!;
  expect(() => assertHooksLegendIntegrity({
    ...legend,
    evidence: { ...legend.evidence, [id]: { ...legend.evidence[id]!, urls: ["https://raw.githubusercontent.com/openai/codex/main/schema.json"] } },
  })).toThrow("non-public or unpinned");
});

test("produces byte-identical valid JSON on repeated generation and matches the committed artifacts", async () => {
  const artifacts = buildHooksLegendArtifacts();
  expect(buildHooksLegendArtifacts()).toEqual(artifacts);
  for (const artifact of artifacts) {
    expect(await readFile(new URL(`../../../${artifact.path}`, import.meta.url), "utf8")).toBe(artifact.content);
  }
});
