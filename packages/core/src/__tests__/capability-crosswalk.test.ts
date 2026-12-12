import { describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import nodePath from "node:path";

import { CAPABILITY_FIDELITIES } from "@skillset/schema";

import {
  assessCapabilityFidelity,
  assessPinnedCapabilityJudgment,
  assertCapabilityAuthorities,
  compareCapability,
  CAPABILITY_IMPLEMENTATION_EVIDENCE,
  findCapabilities,
  listCapabilities,
} from "../capability-crosswalk";
import type {
  CapabilityJudgment,
  CapabilityEvidenceAssessment,
} from "../capability-crosswalk";
import { targetNames } from "../targets";

const current: CapabilityEvidenceAssessment = {
  id: "provider-snapshot:example",
  scope: "Explicit test protocol semantics, not a real provider claim.",
  status: "current",
};

describe("capability fidelity evidence boundary", () => {
  test.each(CAPABILITY_FIDELITIES)(
    "retains an explicit %s judgment with current scoped evidence",
    (fidelity) => {
      expect(assessCapabilityFidelity(fidelity, [current])).toEqual({
        fidelity,
        reasons: [],
      });
    }
  );

  test("absence never upgrades a claim, including unavailable and provider-only", () => {
    for (const fidelity of CAPABILITY_FIDELITIES) {
      expect(assessCapabilityFidelity(fidelity, []).fidelity).toBe("unknown");
    }
  });

  test.each(["stale", "missing", "insufficient"] as const)(
    "%s evidence cannot prove semantic compatibility",
    (status) => {
      const result = assessCapabilityFidelity("equivalent", [
        { ...current, status },
      ]);
      expect(result.fidelity).toBe("unknown");
      expect(result.reasons).toEqual([`provider-snapshot:example: ${status}`]);
    }
  );

  test("one current source cannot hide another stale source or absent semantic scope", () => {
    expect(
      assessCapabilityFidelity("exact", [
        current,
        { ...current, id: "other", status: "stale" },
      ]).fidelity
    ).toBe("unknown");
    expect(
      assessCapabilityFidelity("exact", [{ ...current, scope: " " }]).fidelity
    ).toBe("unknown");
  });

  test("evidence never invents a fidelity judgment", () => {
    expect(assessCapabilityFidelity(undefined, [current])).toEqual({
      fidelity: "unknown",
      reasons: ["No semantic fidelity judgment is recorded."],
    });
  });
});

describe("capability catalog", () => {
  test("every catalog entry resolves current authorities for every registered target", () => {
    expect(() => assertCapabilityAuthorities()).not.toThrow();
    for (const capability of listCapabilities()) {
      const rows = compareCapability(capability, targetNames());
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map(({ target }) => target))).toEqual(
        new Set(targetNames())
      );
      expect(rows.every((row) => row.canonical.shape.length > 0)).toBe(true);
    }
  });
  test("covers the seven initial families through existing authority identities", () => {
    expect(
      [...new Set(listCapabilities().map((entry) => entry.family))].toSorted()
    ).toEqual([
      "agents",
      "hooks",
      "mcp",
      "plugins",
      "rules",
      "skills",
      "standards",
    ]);
    for (const entry of listCapabilities()) {
      expect(
        entry.featureIds.length + entry.standardProfileIds.length
      ).toBeGreaterThan(0);
    }
  });

  test("semantic IDs and native aliases select the same concept without fuzzy rewriting", () => {
    expect(
      findCapabilities("developer_instructions").map(({ id }) => id)
    ).toEqual(["project-agents"]);
    expect(findCapabilities("project-agents")).toEqual(
      findCapabilities("developer_instructions")
    );
    expect(findCapabilities(".claude/anything")).toEqual([]);
    expect(findCapabilities("developer_instruction")).toEqual([]);
  });

  test("shared aliases retain all matching concepts instead of picking the first", () => {
    const ids = findCapabilities("SKILL.md").map(({ id }) => id);
    expect(ids).toContain("skills");
    expect(ids).toContain("agent-skills-standard");
  });

  test.each([
    ["plugin-mcp", "cursor", "./mcp.json", "./.cursor-plugin/mcp.json"],
    ["native-hooks", "cursor", "./hooks/hooks.json", "./.cursor-plugin/hooks.json"],
    ["plugin-manifests", "codex", "./.codex-plugin/plugin.json", "./plugin.json"],
    ["plugin-mcp", "codex", "./.mcp.json", "./mcp.json"],
    ["plugin-mcp", "claude", "./.mcp.json", "./.mcp.json"],
  ] as const)("keeps %s provider defaults separate from %s output", (id, target, providerDefault, compilerOutput) => {
    const [capability] = findCapabilities(id);
    assert.ok(capability);
    expect(compareCapability(capability, [target])[0]).toMatchObject({
      compilerOutput,
      providerDefault,
    });
  });

  test("adaptive hook placement depends on the attachment", () => {
    const [adaptive] = findCapabilities("adaptive-hooks");
    assert.ok(adaptive);
    const rows = compareCapability(adaptive, targetNames());
    expect(rows).toHaveLength(targetNames().length);
    for (const row of rows) {
      expect(row).not.toHaveProperty("compilerOutput");
      expect(row).not.toHaveProperty("providerDefault");
    }
  });

  test("finds a native tool-policy alias without treating metadata as enforcement", () => {
    const [policy] = findCapabilities("allowed-tools");
    assert.ok(policy);
    expect(policy.id).toBe("tools-policy");
    expect(compareCapability(policy, ["codex"])[0]).not.toHaveProperty("compilerOutput");
    expect(compareCapability(policy, ["codex"])[0]).toMatchObject({
      fidelity: "unknown",
      realization: { destinationSupport: "metadata_only" },
    });
  });

  test("catalog is immutable and results are stable", () => {
    expect(Object.isFrozen(listCapabilities())).toBe(true);
    expect(Object.isFrozen(listCapabilities()[0]?.aliases)).toBe(true);
    expect(listCapabilities().map(({ id }) => id)).toEqual(
      listCapabilities()
        .map(({ id }) => id)
        .toSorted()
    );
    expect(findCapabilities("  developer_instructions  ")).toEqual(
      findCapabilities("developer_instructions")
    );
  });
});

describe("pinned semantic judgments", () => {
  test("the actual catalog represents all seven outcomes with qualified scope", () => {
    const rows = listCapabilities().flatMap((entry) =>
      compareCapability(entry, targetNames())
    );
    expect(
      [...new Set(rows.map(({ fidelity }) => fidelity))].toSorted()
    ).toEqual([...CAPABILITY_FIDELITIES].toSorted());
    for (const row of rows.filter(({ fidelity }) => fidelity !== "unknown")) {
      expect(row.semanticScope?.length).toBeGreaterThan(0);
      expect(row.evidence.length).toBeGreaterThan(0);
      expect(row.authorityHash).toMatch(/^sha256:[a-f0-9]{64}$/u);
    }
  });
  test("changed or absent pinned evidence invalidates a previously exact judgment", () => {
    const judgment: CapabilityJudgment = {
      authorityHash: "reviewed",
      capabilityId: "example",
      featureId: "example",
      fidelity: "exact",
      implementationPaths: [],
      limitations: [],
      scope: "Explicit synthetic protocol.",
      target: "codex",
    };
    expect(assessPinnedCapabilityJudgment(judgment, "reviewed").fidelity).toBe(
      "exact"
    );
    expect(assessPinnedCapabilityJudgment(judgment, "updated")).toEqual({
      fidelity: "unknown",
      reasons: ["example:example:codex: stale"],
    });
    expect(assessPinnedCapabilityJudgment(judgment)).toEqual({
      fidelity: "unknown",
      reasons: ["example:example:codex: missing"],
    });
  });
});

const readEvidence = async (): Promise<Map<string, string>> => {
  const root = nodePath.resolve(import.meta.dir, "../../../..");
  return new Map(
    await Promise.all(
      CAPABILITY_IMPLEMENTATION_EVIDENCE.map(
        async ({ path: file }) =>
          [file, await readFile(nodePath.resolve(root, file), "utf-8")] as const
      )
    )
  );
};

// Hash canonical Git text so checkout line-ending policy does not create false drift.
const drift = (contents: ReadonlyMap<string, string>): string[] =>
  CAPABILITY_IMPLEMENTATION_EVIDENCE.filter(({ path, contentHash }) => {
    const content = contents.get(path);
    return (
      content === undefined ||
      `sha256:${createHash("sha256").update(content.replaceAll("\r\n", "\n")).digest("hex")}` !==
        contentHash
    );
  }).map(({ path }) => path);

describe("reviewed implementation evidence", () => {
  test("cited renderer, test and documentation content still matches the reviewed judgment", async () => {
    // A failure requires reviewing the semantic judgment, not blindly regenerating hashes.
    expect(drift(await readEvidence())).toEqual([]);
  });
  test("checkout CRLF conversion does not invalidate the reviewed Git text", async () => {
    const contents = await readEvidence();
    for (const [path, content] of contents) {
      contents.set(path, content.replaceAll(/\r?\n/gu, "\r\n"));
    }
    expect(drift(contents)).toEqual([]);
  });
  test("changing or removing an actual cited renderer invalidates implementation review", async () => {
    const contents = await readEvidence();
    const path = "packages/core/src/render-codex-skill-sidecars.ts";
    const original = contents.get(path);
    assert.ok(original);
    contents.set(
      path,
      original.replace(
        "allow_implicit_invocation: implicitInvocation",
        "allow_implicit_invocation: !implicitInvocation"
      )
    );
    expect(drift(contents)).toEqual([path]);
    contents.delete(path);
    expect(drift(contents)).toEqual([path]);
  });
  test("a changed referenced source contract makes a real lookup judgment unknown", () => {
    const [original] = findCapabilities("skill-invocation");
    assert.ok(original);
    expect(compareCapability(original, ["codex"])[0]?.fidelity).toBe("exact");
    const changed = { ...original, sourceContractIds: [] };
    expect(compareCapability(changed, ["codex"])[0]?.fidelity).toBe("unknown");
    expect(
      compareCapability(changed, ["codex"])[0]?.limitations.join(" ")
    ).toContain("stale");
  });
});

test("per-capability implementation evidence excludes unrelated hook and rule files", () => {
  const [capability] = findCapabilities("skill-invocation");
  assert.ok(capability);
  const [invocation] = compareCapability(capability, ["codex"]);
  assert.ok(invocation);
  expect(invocation.implementationEvidence.map(({ path }) => path)).toContain(
    "packages/core/src/render-codex-skill-sidecars.ts"
  );
  expect(
    invocation.implementationEvidence.some(
      ({ path }) => path.includes("hook") || path.includes("rule")
    )
  ).toBe(false);
  for (const row of listCapabilities().flatMap((entry) =>
    compareCapability(entry, targetNames())
  )) {
    if (row.fidelity !== "unknown") {
      expect(row.implementationEvidence.length).toBeGreaterThan(0);
    }
  }
});

test("the synthesized rule judgment applies only to generated literal-directory instructions", () => {
  const [capability] = findCapabilities("project-rules");
  assert.ok(capability);
  const [row] = compareCapability(capability, ["codex"]);
  assert.ok(row);
  expect(row.fidelity).toBe("synthesized");
  expect(row.limitations.join(" ")).toContain(
    "It describes generated files only."
  );
  expect(row.implementationEvidence.map(({ path }) => path)).toContain(
    "apps/skillset/src/__tests__/authoring-model-rules.test.ts"
  );
});
