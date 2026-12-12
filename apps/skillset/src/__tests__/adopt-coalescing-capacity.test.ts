import { expect, test } from "bun:test";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { buildSkillsetResult } from "@skillset/core";
import { readReportBundle } from "@skillset/core/internal/report-store";
import { REPORT_COALESCING_DECISION_LIMIT as limit } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { adoptSkillset, renderAdoptReportMarkdown } from "../adopt";
import { persistAdoptionReceipt } from "../operation-receipt";
import { runSkillsetCli } from "./contract-test-helpers";

const fixture = async (skills: number, plugins = 0) => {
  const root = await createTestFixtureRoot("adopt-coalescing-capacity-");
  if (plugins > 0) {
    await Bun.write(
      path.join(root, "skillset.yaml"),
      "compile:\n  targets: [claude]\n  session_start_hook: off\n"
    );
    await Promise.all(
      Array.from({ length: plugins }, async (_, index) => {
        const name = `plugin-${index}`;
        const source = path.join(root, ".skillset/plugins", name);
        await Bun.write(
          path.join(source, "skillset.yaml"),
          `skillset:\n  name: ${name}\n`
        );
        await Bun.write(path.join(source, "README.md"), `# ${name}\n`);
      })
    );
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
  }
  await Promise.all(
    Array.from({ length: skills }, async (_, index) => {
      const name = `demo-${index}`;
      const content = `---\nname: ${name}\ndescription: Demo.\n---\n\nSame.\n`;
      await Bun.write(
        path.join(root, `.agents/skills/${name}/SKILL.md`),
        content
      );
      await Bun.write(
        path.join(root, `.claude/skills/${name}/SKILL.md`),
        content
      );
    })
  );
  return root;
};

const snapshot = async (root: string) => {
  const entries = await readdir(root, { recursive: true });
  return Promise.all(
    entries.toSorted().map(async (entry) => {
      const file = path.join(root, entry);
      const stat = await lstat(file);
      return {
        bytes: stat.isFile() ? await readFile(file) : undefined,
        entry,
        mode: stat.mode,
      };
    })
  );
};

const refusal = (kind: string) =>
  `${kind} coalescing requires ${limit + 1} decisions. The limit is ${limit}.`;

for (const write of [false, true]) {
  test(`oversized skill coalescing leaves the workspace unchanged (write=${write})`, async () => {
    const root = await fixture(limit + 1);
    const before = await snapshot(root);
    await expect(adoptSkillset(root, { write })).rejects.toThrow(
      refusal("skill")
    );
    expect(await snapshot(root)).toEqual(before);
  });
}

test("managed plugin refusal is actionable even when --adopt selects only skills", async () => {
  const root = await fixture(1, limit + 1);
  const before = await snapshot(root);
  const result = await runSkillsetCli(
    "init",
    "--root",
    root,
    "--adopt",
    "skills:.agents/skills",
    "--yes",
    "--json"
  );
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    diagnostics: [
      {
        code: "cli.failure",
        message: expect.stringContaining(
          "Managed plugins are always surveyed and --adopt cannot exclude them. Create an isolated copy with at most 200 managed plugin packages, run adoption there, and merge the reviewed authored-source changes back in batches."
        ),
      },
    ],
    ok: false,
  });
  expect(await snapshot(root)).toEqual(before);
}, 30_000);

test("skill refusal limits --adopt recovery advice to selected skill candidates", async () => {
  const root = await fixture(limit + 1);
  await expect(adoptSkillset(root)).rejects.toThrow(
    "Select fewer skill candidates with --adopt <id>; --adopt limits selected skill imports only and does not exclude managed plugins."
  );
});

test("refusal precedes acquisition copying into a new destination", async () => {
  const root = await fixture(limit + 1);
  const destination = path.join(
    await createTestFixtureRoot("adopt-destination-"),
    "copy"
  );
  await expect(
    adoptSkillset(root, { destination, write: true })
  ).rejects.toThrow(refusal("skill"));
  await expect(lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
});

test("oversized adoption has matching human and JSON failures", async () => {
  const root = await fixture(limit + 1);
  const human = await runSkillsetCli("init", "--root", root, "--adopt", "all");
  const json = await runSkillsetCli(
    "init",
    "--root",
    root,
    "--adopt",
    "all",
    "--yes",
    "--json"
  );
  expect(human.exitCode).toBe(1);
  expect(json.exitCode).toBe(1);
  expect(human.stderr).toContain(refusal("skill"));
  expect(JSON.parse(json.stdout)).toMatchObject({
    diagnostics: [
      {
        code: "cli.failure",
        message: expect.stringContaining(refusal("skill")),
      },
    ],
    ok: false,
  });
  await expect(lstat(path.join(root, ".skillset"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("each list at capacity retains every decision in JSON and Markdown", async () => {
  const report = await adoptSkillset(await fixture(limit, limit));
  const { pluginCoalescing, skillCoalescing } = report;
  expect(pluginCoalescing).toHaveLength(limit);
  expect(skillCoalescing).toHaveLength(limit);
  const receipt = await persistAdoptionReceipt(report);
  const stored = await readReportBundle(receipt.id);
  expect(stored.report).toMatchObject({
    payload: { pluginCoalescing, skillCoalescing },
  });
  expect(stored.markdown.match(/^- Skill /gmu)).toHaveLength(limit);
  expect(stored.markdown.match(/^- Plugin /gmu)).toHaveLength(limit);
  const preview = renderAdoptReportMarkdown(report, {
    rootPath: report.rootPath,
  });
  expect(preview.match(/^- compatible:/gmu)).toHaveLength(limit);
  expect(preview.match(/^- plugins\/plugin-/gmu)).toHaveLength(limit);
}, 30_000);

test("the receipt store can still read a pre-limit adoption bundle", async () => {
  const report = await adoptSkillset(await fixture(1));
  const decision = report.skillCoalescing?.[0];
  if (!decision) {
    throw new Error("expected one skill decision");
  }
  // Bypass adoption preflight to reproduce the report payload older producers stored.
  const skillCoalescing = Array.from({ length: limit + 1 }, (_, i) => ({
    ...decision,
    destination: `.skillset/skills/demo-${i}`,
  }));
  const receipt = await persistAdoptionReceipt({ ...report, skillCoalescing });
  const stored = await readReportBundle(receipt.id);
  expect(stored.report).toMatchObject({ payload: { skillCoalescing } });
  expect(stored.markdown.match(/^- Skill /gmu)).toHaveLength(limit + 1);
});
