import { expect, test } from "bun:test";
import { chmod, lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { persistAdoptionReceipt } from "../operation-receipt";
import { readReportBundle } from "@skillset/core/internal/report-store";
import { REPORT_COALESCING_DECISION_LIMIT } from "@skillset/schema";
import { preflightAdoptionSkills } from "../adopt-skill-preflight";
import { adoptSkillset, assertAdoptionCoalescingCapacity, renderAdoptReportMarkdown } from "../adopt";
import { runSkillsetCli } from "./contract-test-helpers";

const skill = (body: string) => `---\nname: demo\ndescription: Demo.\n---\n\n${body}\n`;
async function fixture(first = "Same.", second = "Different.") {
  const root = await createTestFixtureRoot("skillset-adopt-conflicts-");
  await Bun.write(join(root, ".agents/skills/demo/SKILL.md"), skill(first));
  await Bun.write(join(root, ".claude/skills/demo/SKILL.md"), skill(second));
  return root;
}

async function coalescingSkillFixture(count = REPORT_COALESCING_DECISION_LIMIT + 1) {
  const root = await createTestFixtureRoot("skillset-adopt-capacity-");
  await Promise.all(Array.from({ length: count }, async (_, index) => {
    const name = `demo-${index.toString().padStart(3, "0")}`;
    const content = `---\nname: ${name}\ndescription: Demo.\n---\n\nSame.\n`;
    await Promise.all([
      Bun.write(join(root, `.agents/skills/${name}/SKILL.md`), content),
      Bun.write(join(root, `.claude/skills/${name}/SKILL.md`), content),
    ]);
  }));
  return root;
}

for (const write of [false, true]) {
  test(`divergent selected skills stop before source initialization (write=${write})`, async () => {
    const root = await fixture();
    const before = await readdir(root);
    const report = await adoptSkillset(root, { write });
    expect(report.ok).toBe(false);
    expect(report.write).toBe(false);
    expect(report.writtenPaths).toEqual([]);
    expect(report.skillCoalescing).toContainEqual(expect.objectContaining({ status: "conflict", destination: ".skillset/skills/demo", sources: [".agents/skills/demo", ".claude/skills/demo"] }));
    expect(await readdir(root)).toEqual(before);
    await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(root, ".agents/skills/demo/SKILL.md"), "utf8")).toBe(skill("Same."));
  });
}

test("compatible copies record content evidence without claiming provider authority", async () => {
  const root = await fixture("Same.", "Same.");
  const preview = await adoptSkillset(root);
  expect(preview.ok).toBe(true);
  expect(preview.skillCoalescing).toContainEqual(expect.objectContaining({ status: "compatible", selectedSource: ".agents/skills/demo", reason: expect.stringContaining("matching portable") }));
  const applied = await adoptSkillset(root, { write: true });
  expect(applied.ok).toBe(true);
  expect(applied.skillCoalescing).toEqual(preview.skillCoalescing);
  expect(await readFile(join(root, ".skillset/skills/demo/SKILL.md"), "utf8")).toContain("Same.");
});

test("unselected divergent copies do not block explicit candidate selection", async () => {
  const root = await fixture();
  const report = await adoptSkillset(root, { write: true, candidates: ["skills:.claude/skills"] });
  expect(report.ok).toBe(true);
  expect(await readFile(join(root, ".skillset/skills/demo/SKILL.md"), "utf8")).toContain("Different.");
});

test("a later skill conflict cannot leave an earlier plugin import", async () => {
  const root = await fixture();
  await Bun.write(join(root, "plugins/first/.claude-plugin/plugin.json"), JSON.stringify({ name: "first" }));
  const report = await adoptSkillset(root, { write: true });
  expect(report.ok).toBe(false);
  expect(report.imports).toEqual([]);
  await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
});

for (const difference of ["bytes", "presence", "mode"]) {
  test(`resource ${difference} divergence blocks before source writes`, async () => {
    const root = await fixture("Same.", "Same.");
    await Bun.write(join(root, ".agents/skills/demo/run.sh"), "echo first\n");
    if (difference !== "presence") await Bun.write(join(root, ".claude/skills/demo/run.sh"), difference === "bytes" ? "echo second\n" : "echo first\n");
    if (difference === "mode") {
      await chmod(join(root, ".agents/skills/demo/run.sh"), 0o755);
      await chmod(join(root, ".claude/skills/demo/run.sh"), 0o644);
    }
    const report = await adoptSkillset(root, { write: true });
    expect(report.ok).toBe(false);
    expect(report.skillCoalescing?.[0]?.status).toBe("conflict");
    await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
  });
}

test("existing authored source is preserved when a candidate diverges", async () => {
  const root = await fixture("Same.", "Same.");
  await Bun.write(join(root, "skillset.yaml"), "compile:\n  targets: [claude]\n");
  await Bun.write(join(root, ".skillset/skills/demo/SKILL.md"), skill("Authored."));
  const config = await readFile(join(root, "skillset.yaml"), "utf8");
  const report = await adoptSkillset(root, { write: true });
  expect(report.ok).toBe(false);
  expect(report.writtenPaths).toEqual([]);
  expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
  expect(await readFile(join(root, ".skillset/skills/demo/SKILL.md"), "utf8")).toBe(skill("Authored."));
});

test("three-way native policy conflicts are compared against accumulated fields", async () => {
  const root = await fixture("Same.", "Same.");
  const native = (value: boolean) => skill("Same.").replace("description: Demo.", `description: Demo.\nclaude:\n  frontmatter:\n    user-invocable: ${value}`);
  await Bun.write(join(root, ".claude/skills/demo/SKILL.md"), native(false));
  await Bun.write(join(root, ".cursor/skills/demo/SKILL.md"), native(true));
  const report = await adoptSkillset(root, { write: true });
  expect(report.ok).toBe(false);
  expect(report.skillCoalescing?.[0]?.status).toBe("conflict");
  await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("preflight refuses changed source content and newly occupied destinations", async () => {
  for (const change of ["source", "destination"]) {
    const root = await fixture("Same.", "Same.");
    const candidates = [{ kind: "skills" as const, path: ".claude/skills" }];
    const prepared = await preflightAdoptionSkills(root, candidates, async (candidate) => ({ kind: "skills", provider: "claude", mergeTargetNativeSkill: true, rootPath: root, sourcePath: join(root, candidate.path) }));
    try {
      await Bun.write(join(root, change === "source" ? ".claude/skills/demo/SKILL.md" : ".skillset/skills/demo/SKILL.md"), skill("Changed."));
      await expect(prepared.assertUnchanged()).rejects.toThrow("after preflight");
    } finally { await prepared.dispose(); }
  }
});

test("conflict receipts retain decisions and mark unexecuted phases", async () => {
  const root = await fixture();
  const report = await adoptSkillset(root, { write: true });
  const receipt = await persistAdoptionReceipt(report);
  const stored = await readReportBundle(receipt.id);
  expect(stored.report).toMatchObject({ payload: {
    skillCoalescing: report.skillCoalescing,
    diagnosticCodes: ["adopt.skill-source-conflict"],
    phases: { setup: { status: "failed" }, import: { status: "not-run" }, lint: { status: "not-run" }, build: { status: "not-run" } },
  } });
});

test("compatible provider-neutral roots commit the same plan reported by preview", async () => {
  const root = await createTestFixtureRoot("skillset-adopt-neutral-duplicates-");
  await Bun.write(join(root, ".agents/skills/demo/SKILL.md"), skill("Same."));
  await Bun.write(join(root, "skills/demo/SKILL.md"), skill("Same."));
  const preview = await adoptSkillset(root);
  expect(preview.skillCoalescing?.[0]?.status).toBe("compatible");
  const applied = await adoptSkillset(root, { write: true });
  expect(applied.ok).toBe(true);
  expect(applied.imports.every((entry) => entry.ok)).toBe(true);
  expect(applied.skillCoalescing).toEqual(preview.skillCoalescing);
});

test("provider-neutral roots preserve a compatible existing authored destination", async () => {
  const root = await createTestFixtureRoot("skillset-adopt-neutral-existing-");
  await Bun.write(join(root, ".skillset/skills/demo/SKILL.md"), skill("Same."));
  await Bun.write(join(root, "skills/demo/SKILL.md"), skill("Same."));
  const applied = await adoptSkillset(root, { write: true });
  expect(applied.ok).toBe(true);
  expect(applied.skillCoalescing?.[0]?.selectedSource).toBe(".skillset/skills/demo");
  expect(await readFile(join(root, ".skillset/skills/demo/SKILL.md"), "utf8")).toBe(skill("Same."));
});

test("different source preprocessing policy is not discarded as origin metadata", async () => {
  const root = await fixture("Same.", "Same.");
  for (const [directory, preprocess] of [[".agents", true], [".claude", false]] as const) {
    await Bun.write(join(root, directory, "skills/demo/SKILL.md"), skill("Same.").replace("description: Demo.", `description: Demo.\nskillset:\n  preprocess: ${preprocess}`));
  }
  const report = await adoptSkillset(root, { write: true });
  expect(report.ok).toBe(false);
  expect(report.skillCoalescing?.[0]?.status).toBe("conflict");
  await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("coalescing capacity accepts the boundary and rejects either decision list above it", () => {
  const decision = { destination: ".skillset/skills/demo", reason: "Matching portable content and resources.", selectedSource: ".agents/skills/demo", sources: [".agents/skills/demo"], status: "compatible" as const };
  const boundary = Array.from({ length: REPORT_COALESCING_DECISION_LIMIT }, () => decision);
  expect(() => assertAdoptionCoalescingCapacity(boundary, boundary)).not.toThrow();
  const oversized = [...boundary, decision];
  expect(() => assertAdoptionCoalescingCapacity(oversized, [])).toThrow(`skill coalescing requires ${REPORT_COALESCING_DECISION_LIMIT + 1} decisions; limit is ${REPORT_COALESCING_DECISION_LIMIT}`);
  expect(() => assertAdoptionCoalescingCapacity([], oversized)).toThrow(`plugin coalescing requires ${REPORT_COALESCING_DECISION_LIMIT + 1} decisions; limit is ${REPORT_COALESCING_DECISION_LIMIT}`);
});

for (const write of [false, true]) {
  test(`oversized skill coalescing leaves the workspace unchanged (write=${write})`, async () => {
    const root = await coalescingSkillFixture();
    const beforeEntries = await readdir(root, { recursive: true });
    const before = beforeEntries.toSorted();
    await expect(adoptSkillset(root, { write })).rejects.toThrow(`skill coalescing requires ${REPORT_COALESCING_DECISION_LIMIT + 1} decisions; limit is ${REPORT_COALESCING_DECISION_LIMIT}`);
    const afterEntries = await readdir(root, { recursive: true });
    expect(afterEntries.toSorted()).toEqual(before);
    await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
  });
}

test("oversized adoption has matching human and JSON failures", async () => {
  const root = await coalescingSkillFixture();
  const human = await runSkillsetCli("init", "--root", root, "--adopt", "all");
  const json = await runSkillsetCli("init", "--root", root, "--adopt", "all", "--yes", "--json");
  expect(human.exitCode).toBe(1);
  expect(json.exitCode).toBe(1);
  const message = `skill coalescing requires ${REPORT_COALESCING_DECISION_LIMIT + 1} decisions; limit is ${REPORT_COALESCING_DECISION_LIMIT}`;
  expect(human.stderr).toContain(message);
  expect(JSON.parse(json.stdout)).toMatchObject({ diagnostics: [{ code: "cli.failure", message: expect.stringContaining(message) }], ok: false });
  await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("boundary coalescing decisions have complete JSON and Markdown parity", async () => {
  const report = await adoptSkillset(await coalescingSkillFixture(REPORT_COALESCING_DECISION_LIMIT));
  expect(report.skillCoalescing).toHaveLength(REPORT_COALESCING_DECISION_LIMIT);
  const receipt = await persistAdoptionReceipt(report);
  const stored = await readReportBundle(receipt.id);
  expect(stored.report).toMatchObject({ payload: { skillCoalescing: report.skillCoalescing } });
  expect(renderAdoptReportMarkdown(report, { rootPath: report.rootPath }).match(/^- compatible:/gmu)).toHaveLength(REPORT_COALESCING_DECISION_LIMIT);
});
