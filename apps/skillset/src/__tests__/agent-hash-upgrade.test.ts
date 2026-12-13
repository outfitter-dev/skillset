import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import path from "node:path";

import { withLockProvenance } from "@skillset/core/internal/lock-provenance";
import {
  readReleaseState,
  writeReleaseState,
} from "@skillset/core/internal/release-state";

import { changeCheck } from "../change-entries";
import { changeStatus, collectSourceInventory } from "../change-status";
import { addChangeEntry, refreshChangeEvidence } from "../change-workflow";
import { applyRelease, planRelease } from "../release";
import {
  commitFixture,
  contractFixture,
  runGit,
  sourceInventoryUnit,
  writePendingChange,
} from "./contract-test-helpers";

const selector = "agent:reviewer";
const source = ".skillset/subagents/reviewer.md";
const body = ".skillset/shared/partials/body.md";
const intro = ".skillset/shared/partials/intro.md";
const guide = ".skillset/shared/references/guide.md";
const ledger = ".skillset/changes/ledger.jsonl";
const reason = "Keep the review instructions consistent across installations.";
const reasonId = "6965ba3dd2a9";

// Captured with collectSourceInventory at c96a67c1. The old Claude digest
// includes intro.md and the Cursor digest excludes guide.md.
const sourceHash =
  "sha256:7fc1d0239c47ebedac8b87ce8aa1f7a23836c74f0e5f25c488e7cd47b78910e1";
const cursorHash =
  "sha256:e054a96d4c7ca31fbf33b794ff132273011945bcda5152eb1cf4fac631065bf0";
const unit = { hashSchema: "skillset-source-unit-v3", selector, sourceHash };

const fixture = async (target = "claude") => {
  const prompt =
    target === "cursor"
      ? 'cursor:\n  initialPrompt: "@{{shared:references/guide.md}}"'
      : 'initialPrompt: "{{> intro}}"';
  const root = await contractFixture({
    "skillset.yaml": `compile:\n  targets: [${target}]`,
    [source]: `---\ndescription: Review.\n${prompt}\n---\n\nReview. {{> body}}\n`,
    [body]: "Begin.",
    [intro]: "Hello.",
    [guide]: "Guide.",
  });
  await commitFixture(root);
  return root;
};

const event = (type: string, payload: Record<string, unknown>) =>
  `${JSON.stringify({ createdAt: "2026-10-12T00:00:00.000Z", id: "evt-upgrade", payload, schemaVersion: 1, type })}\n`;

const cache = async (root: string, hash = sourceHash) => {
  await writeReleaseState(
    root,
    { scopes: { [selector]: { sourceHash: hash, version: "0.1.1" } } },
    { sourceDir: ".skillset" }
  );
};

const changes = async (root: string) => {
  const status = await changeStatus(root);
  return status.sourceChanges.map((change) => change.id);
};

test("a pre-upgrade release lets unrelated changes ship without masking edits", async () => {
  const root = await fixture();
  await Bun.write(
    path.join(root, ledger),
    event("release.applied", {
      changeIds: [reasonId],
      releaseId: "a23f17e92d34",
      scopes: [
        {
          ...unit,
          bump: "patch",
          changeIds: [reasonId],
          previousVersion: "0.1.0",
          version: "0.1.1",
        },
      ],
      sourceUnits: [unit],
    })
  );
  await addChangeEntry(root, {
    bump: "none",
    reason: {
      kind: "inline",
      value: "Document a workspace option without changing the reviewer.",
    },
    scopes: ["config:root"],
  });
  const explicit = await changeStatus(root, { since: "HEAD" });
  expect(explicit.sourceChanges).toEqual([]);
  const plan = await planRelease(root);
  expect(plan.baselineScopes.map((scope) => scope.scope)).toEqual([
    "config:root",
  ]);
  const state = await readReleaseState(root);
  expect(state.scopes[selector]?.sourceHash).toBe(sourceHash);
  await Bun.write(path.join(root, body), "New instructions.");
  await expect(planRelease(root)).rejects.toThrow("change-uncovered");
});

test("a cached digest needs the original agent and every historical input", async () => {
  const root = await fixture();
  await cache(root);
  expect(await changes(root)).toEqual([]);
  await Bun.write(path.join(root, intro), "Changed.");
  expect(await changes(root)).toEqual([selector]);
  await rm(path.join(root, intro));
  expect(await changes(root)).toEqual([selector]);
  await Bun.write(path.join(root, intro), "Hello.\n");
  await Bun.write(
    path.join(root, source),
    `${await Bun.file(path.join(root, source)).text()}Edited.\n`
  );
  expect(await changes(root)).toEqual([selector]);
});

test("a historical digest cannot vouch for a previously untracked input", async () => {
  const root = await fixture("cursor");
  await cache(root, cursorHash);
  await Bun.write(path.join(root, guide), "New guide.");
  expect(await changes(root)).toEqual([selector]);
});

test("legacy pending evidence never suppresses an effective difference against Git", async () => {
  const root = await fixture("claude, codex");
  const config = path.join(root, "skillset.yaml");
  const both = await Bun.file(config).text();
  await Bun.write(config, both.replace("claude, codex", "claude"));
  await writePendingChange(root, `${reasonId}.md`, reason);
  await Bun.write(
    path.join(root, ledger),
    event("reason.created", {
      bump: "patch",
      reason,
      reasonId,
      sourceUnits: [unit],
    })
  );
  await runGit(root, "add", "skillset.yaml", ".skillset/changes");
  const explicit = await changeCheck(root, { since: "HEAD" });
  const staged = await changeCheck(root, { staged: true });
  for (const result of [explicit, staged]) {
    expect(result.status.sourceChanges).toContainEqual(
      expect.objectContaining({
        baselineHash: sourceHash,
        id: selector,
        status: "changed",
      })
    );
    expect(
      result.issues.some((issue) => issue.code === "change-evidence-stale")
    ).toBe(false);
  }
});

test("a stored lock inventory accepts the old hash without rewriting the lock", async () => {
  const root = await fixture();
  const inventory = await collectSourceInventory(root);
  const lock = JSON.stringify(
    withLockProvenance({
      generatedBy: "skillset@0.1.0",
      items: [],
      outputRoot: ".",
      schemaVersion: 4,
      selectedStandards: [],
      selectedTargets: [],
      sourceInventory: {
        hashSchema: inventory.hashSchema,
        units: inventory.units.map(({ hash, id, kind, sourcePath }) => ({
          hash: id === selector ? sourceHash : hash,
          id,
          kind,
          sourcePath,
        })),
      },
      standardProfileEvidence: {},
      target: "workspace",
    })
  );
  const file = path.join(root, "skillset.lock");
  await Bun.write(file, lock);
  const status = await changeStatus(root);
  expect(status.baseline).toMatchObject({ label: "skillset.lock" });
  expect(status.sourceChanges).toEqual([]);
  expect(await Bun.file(file).text()).toBe(lock);
});

test("mixed pending evidence stacks once and a new release writes only the effective digest", async () => {
  const root = await fixture();
  const canonical = sourceInventoryUnit(
    await collectSourceInventory(root),
    selector
  ).hash;
  expect(canonical).not.toBe(sourceHash);
  await writePendingChange(root, `${reasonId}.md`, reason);
  await Bun.write(
    path.join(root, ledger),
    event("reason.created", {
      bump: "patch",
      reason,
      reasonId,
      sourceUnits: [unit],
    })
  );
  await addChangeEntry(root, {
    bump: "patch",
    reason: {
      kind: "inline",
      value: "Clarify the scope of the existing prompt for new readers.",
    },
    scopes: [selector],
  });
  const check = await changeCheck(root);
  expect(check.issues).toEqual([]);
  expect(check.stackedEvidence).toMatchObject([
    { scope: selector, sourceHash: canonical },
  ]);
  const refresh = await refreshChangeEvidence(root, { write: false });
  expect(refresh.entries).toEqual([]);
  await applyRelease(root);
  const state = await readReleaseState(root);
  expect(state.scopes[selector]?.sourceHash).toBe(canonical);
  await Bun.write(path.join(root, intro), "Now unused.");
  expect(await changes(root)).toEqual([]);
});

test("frontmatter evidence stays valid until an effective partial changes", async () => {
  const root = await fixture();
  await writePendingChange(
    root,
    "reviewer.md",
    `---\nid: ${reasonId}\nbump: patch\nscope: ${selector}\nevidence:\n  sourceHash: ${sourceHash}\n---\n\n${reason}`
  );
  const initial = await changeCheck(root);
  expect(initial.ok).toBe(true);
  await Bun.write(path.join(root, body), "Edited.");
  const edited = await changeCheck(root);
  expect(
    edited.issues.some((issue) => issue.code === "change-evidence-stale")
  ).toBe(true);
});
