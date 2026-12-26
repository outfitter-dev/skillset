import { describe, expect, test } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { LintDraftReport } from "@skillset/schema";

import {
  ALPHA_READERS,
  BETA_READERS,
  DRAFT,
  DRAFT_PATH,
  PACKAGE_PATH,
  pathOf,
  POLICY_PATH,
  STRICT_BETA_PACKAGE,
  UNRENDERABLE,
  WORKSPACE,
  WRONG_PACKAGE,
} from "../../../../packages/core/src/__tests__/lint-draft-fixture";
import { contractFixture, runSkillsetCli } from "./contract-test-helpers";

const DESCRIPTION = "skill/description-budget";

/** Every file under the root with its bytes, to show that a command wrote nothing. */
async function tree(root: string, at = ""): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of (await readdir(join(root, at), { withFileTypes: true })).toSorted((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(at, entry.name);
    if (entry.isDirectory()) Object.assign(files, { [`${path}/`]: "" }, await tree(root, path));
    else files[path] = await readFile(join(root, path), "utf8");
  }
  return files;
}

const trial = (root: string, ...args: readonly string[]) => runSkillsetCli("trial", DRAFT_PATH, "--root", root, ...args);

async function json(root: string, ...args: readonly string[]) {
  const result = await trial(root, "--json", ...args);
  expect(result.stderr).toBe("");
  const envelope = JSON.parse(result.stdout);
  expect(envelope).toMatchObject({ command: "trial", exitCode: result.exitCode, ok: result.exitCode === 0 });
  return { ...result, envelope, report: envelope.data as LintDraftReport };
}

describe("skillset trial", () => {
  test("previews as text, names the readers of each partial, and writes nothing", async () => {
    const root = await contractFixture(WORKSPACE);
    const before = await tree(root);
    const { exitCode, stderr, stdout } = await trial(root);

    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    expect(stdout).toContain(`draft ${DRAFT_PATH}`);
    expect(stdout).toContain("ok    markers/alpha with the marker: expected a finding, got a finding");
    expect(stdout).toContain("markers/alpha: 0 findings now, 5 with the draft");
    expect(stdout).toContain("markers/beta: 0 findings now, 4 with the draft");
    expect(stdout).toContain(`${DESCRIPTION}: 1 finding now, 3 with the draft`);
    expect(stdout).toContain("through .skillset/shared/wrap.md > .skillset/shared/alpha.md");
    expect(stdout).toContain("affected sources (10)");
    for (const name of [...ALPHA_READERS, ...BETA_READERS]) expect(stdout).toContain(`${pathOf(name)}: +`);
    expect(stdout).not.toContain(`${pathOf("plain")}: +`);
    expect(stdout).toContain(`  changed (1)\n    ${pathOf("plain")}\n`);
    expect(stdout).toContain("      warning over 500, then warning over 300\n");
    expect(stdout).toContain(`${pathOf("plain")}: ~${DESCRIPTION}`);
    expect(stdout).toContain("lint status passed now, blocked with the draft");
    expect(stdout).toContain(`would write rules.${DESCRIPTION}: max 300`);
    const digest = /^reviewed: (sha256:[0-9a-f]{64})$/mu.exec(stdout)?.[1];
    expect(stdout).toContain(`  skillset trial ${DRAFT_PATH} --root ${root} --adopt markers/alpha --adopt markers/beta --adopt ${DESCRIPTION} --reviewed ${digest} --yes`);
    // Paths and the command to copy are never broken; everything else fits a terminal.
    expect(stdout.split("\n").filter((line) => line.length > 80 && !line.includes("sha256:") && !line.includes(".skillset/"))).toEqual([]);
    expect(await tree(root)).toEqual(before);
  });

  test("gives the same report as data, as a plan", async () => {
    const root = await contractFixture(WORKSPACE);
    const before = await tree(root);
    const { envelope, exitCode, report } = await json(root, "--adopt", DESCRIPTION);

    expect(exitCode).toBe(0);
    expect(envelope).toMatchObject({ diagnostics: [], kind: "plan" });
    expect(report).toMatchObject({ comparison: { complete: true }, schema: "skillset.lint.draft@1", status: "ready" });
    expect(report.comparison.added.map(({ sources }) => sources)).toEqual([[pathOf("a1")], [pathOf("b1")]]);
    expect(report.adoption).toBeUndefined();
    expect(await tree(root)).toEqual(before);
  });

  test("adopts the named rules with the reviewed digest, and a second run writes nothing", async () => {
    const root = await contractFixture(WORKSPACE);
    const args = ["--adopt", DESCRIPTION, "--adopt", "markers/alpha"];
    const { report: preview } = await json(root, ...args);
    const policy = await readFile(join(root, POLICY_PATH), "utf8");

    const adopted = await trial(root, ...args, "--reviewed", preview.digest, "--yes");
    expect(adopted.stderr).toBe("");
    expect(adopted.exitCode).toBe(0);
    expect(adopted.stdout).toContain(`wrote rules.${DESCRIPTION}: max 300`);
    expect(adopted.stdout).toContain(`skillset: adopted 2 rules into ${POLICY_PATH}`);
    const written = await readFile(join(root, POLICY_PATH), "utf8");
    expect(written).toBe(
      `${policy.replace("  skill/body-lines: { max: 400 }\n", `  skill/body-lines: { max: 400 }\n  markers/alpha: warning\n  ${DESCRIPTION}: { max: 300 }\n`)}packages:\n  markers: ./lint/markers\n`
    );

    // What lint reports now is what the preview said the draft would report.
    const lint = JSON.parse((await runSkillsetCli("check", "--only", "lint", "--json", "--root", root)).stdout).data;
    expect(lint.findings.filter(({ ruleId }: { ruleId: string }) => [DESCRIPTION, "markers/alpha"].includes(ruleId)))
      .toEqual(preview.current.matches.map(({ finding }) => finding));

    const after = await tree(root);
    const again = await json(root, ...args, "--reviewed", preview.digest, "--yes");
    expect(again.exitCode).toBe(0);
    expect(again.envelope.kind).toBe("plan");
    expect(again.report.adoption).toEqual({ refusals: [], state: "unchanged", written: [] });
    expect(await tree(root)).toEqual(after);
  });

  test("refuses a digest that no longer matches, and exits 1", async () => {
    const root = await contractFixture(WORKSPACE);
    const { report: preview } = await json(root, "--adopt", DESCRIPTION);
    await writeFile(join(root, DRAFT_PATH), DRAFT.replace("max: 300", "max: 250"));
    const before = await tree(root);

    const refused = await json(root, "--adopt", DESCRIPTION, "--reviewed", preview.digest, "--yes");
    expect(refused.exitCode).toBe(1);
    expect(refused.envelope.diagnostics).toEqual([expect.objectContaining({ code: "lint.draft-stale", severity: "error" })]);
    expect(refused.report.adoption).toMatchObject({ state: "refused", written: [] });
    const text = await trial(root, "--adopt", DESCRIPTION, "--reviewed", preview.digest, "--yes");
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain("skillset: nothing was adopted");
    expect(await tree(root)).toEqual(before);
  });

  test("lists a rule that comes on with its package, and never calls it not selected alone", async () => {
    const root = await contractFixture({ ...WORKSPACE, [PACKAGE_PATH]: STRICT_BETA_PACKAGE, [DRAFT_PATH]: DRAFT.replace("beta: error", "beta: off") });
    const { stdout } = await trial(root, "--adopt", "markers/alpha");
    expect(stdout).toContain("  also turns on markers/beta: error (package default)\n");
    expect(stdout.replaceAll(/\s+/gu, " ")).toContain("markers/beta: sets off (not selected, but its package turns it on: error, from lint/markers)");
    expect(stdout).toContain(`${DESCRIPTION}: sets max 300 (not selected)`);

    const digest = /^reviewed: (\S+)$/mu.exec(stdout)?.[1] ?? "";
    expect((await trial(root, "--adopt", "markers/alpha", "--reviewed", digest, "--yes")).stdout).toContain("also turned on markers/beta: error");
  });

  test("does not show a zero for a rule that judged nothing, and names unchanged findings", async () => {
    const root = await contractFixture({ ...WORKSPACE, [DRAFT_PATH]: `version: 1\nrules:\n  workspace/grant-widened: error\n  ${DESCRIPTION}: warning\n` });
    const { stdout } = await trial(root);
    expect(stdout).toContain("workspace/grant-widened: not judged here\n  why: it compares access with an earlier commit");
    expect(stdout).not.toContain("workspace/grant-widened: 0");
    expect(stdout).toContain(`${DESCRIPTION}: 1 finding now, 1 with the draft\n  unchanged (1)\n    ${pathOf("plain")}\n`);
  });

  test("says a skill includes a file when that file may not be behind the finding", async () => {
    const body = "## Alpha Marker\n\n> {{> shared:alpha.md}}";
    const root = await contractFixture({ ...WORKSPACE, [pathOf("short")]: `---\nname: short\ndescription: Use short.\n---\n\n${body}\n` });
    expect((await trial(root)).stdout).toContain("      this skill includes .skillset/shared/alpha.md\n");
  });

  test("prints a command that adopts from the same place, with paths quoted", async () => {
    const root = await contractFixture({ ...WORKSPACE, "drafts/it's a draft.yaml": DRAFT });
    const { stdout } = await runSkillsetCli("trial", "drafts/it's a draft.yaml", "--root", `${root}/skill sets/..`, "--adopt", DESCRIPTION);
    expect(stdout).toContain(`  skillset trial 'drafts/it'"'"'s a draft.yaml' --root '${root}/skill sets/..' --adopt ${DESCRIPTION} --reviewed sha256:`);
    expect((await runSkillsetCli("trial", DRAFT_PATH, "--root", "/nonexistent")).stdout).toBe("");
  });

  test("shows a wrong example with what it expected and got, and exits 1", async () => {
    const root = await contractFixture({ ...WORKSPACE, [PACKAGE_PATH]: WRONG_PACKAGE });
    const { exitCode, stdout } = await trial(root);

    expect(exitCode).toBe(1);
    expect(stdout).toContain("WRONG markers/beta wrong on purpose: expected a pass, got a finding");
    expect(stdout).toContain("skillset: preview only; these rules can't be adopted yet");
    expect(stdout).not.toContain("reviewed:");
  });

  test("says an incomplete preview is incomplete, and exits 2", async () => {
    const root = await contractFixture(UNRENDERABLE);
    const { exitCode, stdout } = await trial(root);

    expect(exitCode).toBe(2);
    expect(stdout).toContain("incomplete\n  The difference above is only what could be judged.");
    expect(stdout.replaceAll(/\s+/gu, " ")).toMatch(/incomplete The .* error failed to read partial shared:missing\.md/u);
    expect(stdout).not.toContain("reviewed:");
    expect((await json(root)).report).toMatchObject({ comparison: { complete: false }, status: "incomplete" });
  });

  test.each([
    [["--yes"], "name each with --adopt"],
    [["--adopt", DESCRIPTION, "--yes"], "give the digest of the preview you reviewed with --reviewed"],
    [["--reviewed", "sha256:any"], "it needs --yes"],
    [["--force"], "trial only supports"],
    [["second.yaml"], "exactly <draft-path>"],
  ])("refuses %j as a usage error, before reading anything", async (args, message) => {
    const { exitCode, stderr, stdout } = await runSkillsetCli("trial", DRAFT_PATH, "--root", "/nonexistent", ...args);
    expect(exitCode).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toContain(message);
  });

  test("reports a draft it can't use as an error", async () => {
    const root = await contractFixture(WORKSPACE);
    const missing = await runSkillsetCli("trial", "drafts/none.yaml", "--root", root);
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr).toContain("skillset: lint draft: drafts/none.yaml does not exist");
    const none = await runSkillsetCli("trial", "--root", root);
    expect(none.exitCode).toBe(2);
    expect(none.stderr).toContain("trial requires <draft-path>");
  });
});
