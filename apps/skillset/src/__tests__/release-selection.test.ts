import { expect, test } from "bun:test";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildSkillset, moveSource, planSourceMove } from "@skillset/core";
import { readReleaseState } from "@skillset/core/internal/release-state";

import { collectChangeStreamViolations } from "../../../../scripts/change-stream-guard";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { changeCheck, readPendingChangeEntries } from "../change-entries";
import { addChangeEntry, ignorePendingChange } from "../change-workflow";
import { applyRelease, planRelease } from "../release";
import { commitFixture, contractFixture, runGit, runSkillsetCli } from "./contract-test-helpers";

const skill = (name: string, body: string, version = "version: 0.1.0\n"): string =>
  `---\nname: ${name}\ndescription: The ${name} skill.\n${version}---\n\n${body}\n`;

const SKILLS = {
  one: ".skillset/plugins/alpha/skills/one/SKILL.md",
  solo: ".skillset/skills/solo/SKILL.md",
  three: ".skillset/plugins/beta/skills/three/SKILL.md",
  two: ".skillset/plugins/alpha/skills/two/SKILL.md",
} as const;

/** Two plugins and a standalone skill, committed, with every skill then edited. */
const editedFixture = async (soloVersion?: string): Promise<string> => {
  const files: Record<string, string> = {
    ".gitattributes": ".skillset/changes/*.jsonl merge=union\n",
    ".skillset/plugins/alpha/skillset.yaml": "skillset:\n  name: alpha\n  version: 0.1.0\n",
    ".skillset/plugins/beta/skillset.yaml": "skillset:\n  name: beta\n  version: 0.1.0\n",
    "skillset.yaml": "skillset:\n  name: scoped\n  version: 0.1.0\ncompile:\n  targets: [claude]\n",
  };
  for (const [name, path] of Object.entries(SKILLS)) {
    files[path] = skill(name, "Before.", name === "solo" ? soloVersion : undefined);
  }
  const root = await contractFixture(files);
  await buildSkillset(root);
  await commitFixture(root);
  for (const [name, path] of Object.entries(SKILLS)) {
    await writeFile(join(root, path), skill(name, "After.", name === "solo" ? soloVersion : undefined));
  }
  return root;
};

const add = async (root: string, scopes: readonly string[], bump: "minor" | "patch" = "patch"): Promise<string> => {
  const report = await addChangeEntry(root, {
    bump,
    reason: { kind: "inline", value: `Update ${scopes.join(" and ")} so the release has something to say.` },
    scopes,
  });
  return report.entry.id;
};

const pendingIds = async (root: string): Promise<readonly string[]> =>
  (await readPendingChangeEntries(root)).flatMap((entry) => (entry.id === undefined ? [] : [entry.id])).toSorted();

const jsonl = async (root: string, name: string): Promise<readonly Record<string, unknown>[]> =>
  (await readFile(join(root, ".skillset/changes", name), "utf8"))
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** Every changelog in the tree, without the release dates and ids that time decides. */
const changelogs = async (root: string): Promise<Record<string, string>> => {
  const found: Record<string, string> = {};
  for (const path of await readdir(root, { recursive: true })) {
    if (!path.endsWith("CHANGELOG.md")) continue;
    found[path] = (await readFile(join(root, path), "utf8")).replaceAll(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?/g, "DATE");
  }
  return found;
};

const versions = async (root: string): Promise<Record<string, string>> =>
  Object.fromEntries(
    Object.entries((await readReleaseState(root)).scopes).map(([scope, state]) => [scope, state.version])
  );

test("SET-929: a scoped release consumes its plugin's entries and leaves the rest untouched", async () => {
  const root = await editedFixture();
  const one = await add(root, ["plugin.alpha.skill:one"]);
  const two = await add(root, ["plugin.alpha.skill:two"], "minor");
  const three = await add(root, ["plugin.beta.skill:three"]);
  const solo = await add(root, ["skill:solo"]);
  const deferredText = await readFile(join(root, `.skillset/changes/${three}.md`), "utf8");

  const plan = await planRelease(root, { select: ["plugin:alpha"] });
  expect(plan.entries.map((entry) => entry.id).toSorted()).toEqual([one, two].toSorted());
  expect(plan.selection?.deferred.map((entry) => entry.id).toSorted()).toEqual([solo, three].toSorted());
  expect(plan.selection?.spanning).toEqual([]);
  expect(plan.scopes.find((scope) => scope.scope === "plugin:alpha")).toMatchObject({
    currentVersion: "0.1.0",
    nextVersion: "0.2.0",
  });

  const before = await changeCheck(root);
  const applied = await runSkillsetCli("release", "apply", "plugin:alpha", "--yes", "--root", root);
  expect(applied.stderr).toBe("");
  expect(applied.exitCode).toBe(0);
  expect(applied.stdout).toContain("2 entries outside the selection stay pending");

  expect(await pendingIds(root)).toEqual([solo, three].toSorted());
  expect(await readFile(join(root, `.skillset/changes/${three}.md`), "utf8")).toBe(deferredText);
  expect(await versions(root)).toEqual({
    "plugin.alpha.skill:one": "0.1.1",
    "plugin.alpha.skill:two": "0.2.0",
    "plugin:alpha": "0.2.0",
  });
  const after = await changeCheck(root);
  expect(after.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  const outside = (report: typeof before) =>
    report.status.sourceChanges
      .filter((change) => !change.id.includes("alpha"))
      .map(({ baselineHash, currentHash, id }) => ({ baselineHash, currentHash, id }));
  expect(outside(after)).toEqual(outside(before));
  expect(after.status.sourceChanges.some((change) => change.id.includes("alpha"))).toBe(false);

  expect((await jsonl(root, "history.jsonl")).map((record) => record.id).toSorted()).toEqual([one, two].toSorted());
  expect(await jsonl(root, "releases.jsonl")).toMatchObject([{ selection: ["plugin:alpha"] }]);
  expect((await jsonl(root, "ledger.jsonl")).at(-1)).toMatchObject({
    payload: { selection: ["plugin:alpha"] },
    type: "release.applied",
  });
});

test("SET-929: releasing in two steps gives the versions and changelogs of one release", async () => {
  const scoped = await editedFixture();
  await add(scoped, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"], "minor");
  await add(scoped, ["plugin.beta.skill:three"]);
  await add(scoped, ["skill:solo"], "minor");
  const full = await createTestFixtureRoot("skillset-release-full-");
  await cp(scoped, full, { recursive: true });

  await applyRelease(full);
  await applyRelease(scoped, { select: ["plugin:beta"] });
  await applyRelease(scoped, { select: ["skill:solo"] });
  await applyRelease(scoped);
  // A plugin package copies its source changelog one build later than it is written.
  await buildSkillset(full);
  await buildSkillset(scoped);

  expect(await pendingIds(scoped)).toEqual([]);
  expect(await versions(scoped)).toEqual(await versions(full));
  const expected = await changelogs(full);
  expect(Object.keys(expected).length).toBeGreaterThan(0);
  expect(await changelogs(scoped)).toEqual(expected);
  expect((await jsonl(scoped, "releases.jsonl")).map((record) => record.selection)).toEqual([
    ["plugin:beta"],
    ["skill:solo"],
    undefined,
  ]);
});

test("SET-929: a member selector releases its whole plugin", async () => {
  const root = await editedFixture();
  const one = await add(root, ["plugin.alpha.skill:one"]);
  const two = await add(root, ["plugin.alpha.skill:two"]);
  await add(root, ["plugin.beta.skill:three"]);
  await add(root, ["skill:solo"]);
  const plan = await planRelease(root, { select: ["plugin.alpha.skill:one"] });
  expect(plan.selection).toMatchObject({ requested: ["plugin.alpha.skill:one"], units: ["plugin:alpha"] });
  expect(plan.entries.map((entry) => entry.id).toSorted()).toEqual([one, two].toSorted());
});

test("SET-929: an entry that spans the selection stops the release before any write", async () => {
  const root = await editedFixture();
  const spanning = await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two", "skill:solo"]);
  await add(root, ["plugin.beta.skill:three"]);
  const listing = async () => (await readdir(join(root, ".skillset/changes"), { recursive: true })).toSorted();
  const before = await listing();

  const plan = await runSkillsetCli("release", "plan", "plugin:alpha", "--json", "--root", root);
  expect(plan.exitCode).toBe(0);
  expect(JSON.parse(plan.stdout).data.selection.spanning).toEqual([
    expect.objectContaining({
      id: spanning,
      inSelection: ["plugin.alpha.skill:one", "plugin.alpha.skill:two"],
      outOfSelection: ["skill:solo"],
      reason: "scopes",
      resolutions: [
        "add skill:solo to the selection",
        `split it: record each side with its own \`skillset change add\`, then delete .skillset/changes/${spanning}.md`,
      ],
    }),
  ]);

  const text = await runSkillsetCli("release", "apply", "plugin:alpha", "--root", root);
  expect(text.exitCode).toBe(1);
  expect(text.stdout).toContain("outside it: skill: solo");
  expect(text.stdout).not.toContain("rerun release apply with --yes");
  const refused = await runSkillsetCli("release", "apply", "plugin:alpha", "--yes", "--root", root);
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stderr).toContain("1 pending entry spans the selection");
  expect(refused.stderr).toContain("add skill:solo to the selection");
  expect(await listing()).toEqual(before);

  await applyRelease(root, { select: ["plugin:alpha", "skill:solo"] });
  expect(await pendingIds(root)).toHaveLength(1);
});

test("SET-929: unknown and retired selectors fail the way change add does", async () => {
  const root = await editedFixture();
  const unknown = async () => planRelease(root, { select: ["skill:nope"] });
  await expect(unknown()).rejects.toThrow("skillset: unknown change scope skill:nope");
  await add(root, ["skill:solo"]);
  await expect(unknown()).rejects.toThrow("skillset: unknown change scope skill:nope");
  await expect(add(root, ["skill:nope"])).rejects.toThrow("skillset: unknown change scope skill:nope");
});

test("SET-929: a scoped release with nothing pending needs no baseline", async () => {
  const root = await contractFixture({
    [SKILLS.solo]: skill("solo", "Before."),
    "skillset.yaml": "skillset:\n  name: fresh\n  version: 0.1.0\ncompile:\n  targets: [claude]\n",
  });
  await runGit(root, "init", "--quiet");
  for (const run of [planRelease, async (path: string, options: { select: string[] }) => (await applyRelease(path, options)).plan]) {
    expect(await run(root, { select: ["config:root"] })).toMatchObject({ entries: [], scopes: [] });
    await expect(run(root, { select: ["skill:nope"] })).rejects.toThrow("skillset: unknown change scope skill:nope");
  }
});

test("SET-929: problems outside the selection warn and problems inside it block", async () => {
  const root = await editedFixture();
  await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"]);
  const solo = await add(root, ["skill:solo"]);
  await writeFile(join(root, SKILLS.solo), skill("solo", "Edited again, so its evidence is stale."));

  await expect(planRelease(root)).rejects.toThrow("change-evidence-stale");
  const plan = await planRelease(root, { select: ["plugin:alpha"] });
  expect(plan.selection?.warnings.map(({ code, severity }) => [code, severity])).toEqual([
    ["change-evidence-stale", "warning"],
    ["change-uncovered", "warning"],
    ["change-uncovered", "warning"],
    ["change-uncovered", "warning"],
  ]);
  await expect(planRelease(root, { select: ["skill:solo"] })).rejects.toThrow("change-evidence-stale");
  await expect(planRelease(root, { select: ["plugin:beta"] })).rejects.toThrow("change-uncovered");

  const text = await runSkillsetCli("release", "plan", "plugin:alpha", "--root", root);
  expect(text.stdout).toContain(`warning: .skillset/changes/${solo}.md: change-evidence-stale`);
  await applyRelease(root, { select: ["plugin:alpha"] });
  expect(await pendingIds(root)).toEqual([solo]);
});

test("SET-929: a root release is stopped while a pending unit inherits its version", async () => {
  const root = await editedFixture("");
  await writeFile(
    join(root, "skillset.yaml"),
    "skillset:\n  name: scoped\n  version: 0.1.0\n  description: Changed.\ncompile:\n  targets: [claude]\n"
  );
  await add(root, ["config:root"], "minor");
  const solo = await add(root, ["skill:solo"]);
  const beta = await add(root, ["plugin.beta.skill:three"]);
  await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"]);

  const plan = await planRelease(root, { select: ["config:root"] });
  expect(plan.selection?.spanning).toMatchObject([
    { id: solo, inSelection: ["config:root"], outOfSelection: ["skill:solo"], reason: "shared-version" },
  ]);
  expect(plan.selection?.deferred.map((entry) => entry.id)).toContain(beta);
  await expect(applyRelease(root, { select: ["config:root"] })).rejects.toThrow("add skill:solo to the selection");
  // The skill first, then the root: both start from the version a full release would use.
  await applyRelease(root, { select: ["skill:solo"] });
  await applyRelease(root, { select: ["config:root"] });
  expect(await versions(root)).toMatchObject({ "config:root": "0.2.0", "skill:solo": "0.1.1" });
});

test("SET-929: a deferred move still covers the selector it left", async () => {
  const root = await editedFixture();
  await buildSkillset(root);
  const request = { from: ".skillset/skills/solo", rootPath: root, to: ".skillset/plugins/beta/skills/solo" };
  await moveSource({ ...request, expectedPlanHash: (await planSourceMove(request)).planHash });
  await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"]);
  const moved = await add(root, ["plugin.beta.skill:solo", "plugin.beta.skill:three"]);

  await applyRelease(root, { select: ["plugin:alpha"] });
  expect((await changeCheck(root)).issues.filter((issue) => issue.severity === "error")).toEqual([]);
  expect(await pendingIds(root)).toEqual([moved]);

  await applyRelease(root, { select: ["plugin:beta"] });
  expect((await readReleaseState(root)).scopes["skill:solo"]).toMatchObject({ removed: true });
  expect((await changeCheck(root)).issues.filter((issue) => issue.severity === "error")).toEqual([]);
});

test("SET-929: a move into a name an earlier release vacated still records its removal", async () => {
  const root = await editedFixture();
  await mkdir(join(root, ".skillset/skills/other"));
  await writeFile(join(root, ".skillset/skills/other/SKILL.md"), skill("other", "Other."));
  await buildSkillset(root);
  await runGit(root, "add", "--all");
  await runGit(root, "commit", "--quiet", "-m", "add other");
  const rename = async (from: string, to: string): Promise<void> => {
    const result = await runSkillsetCli("rename", `.skillset/skills/${from}`, `.skillset/skills/${to}`, "--yes", "--root", root);
    expect(result.exitCode, result.stderr).toBe(0);
  };
  await rename("solo", "next");
  await rename("other", "solo");
  await add(root, ["skill:next"]);
  await add(root, ["skill:solo"]);

  await applyRelease(root, { select: ["skill:next"] });
  await applyRelease(root, { select: ["skill:solo"] });
  expect((await readReleaseState(root)).scopes["skill:other"]).toMatchObject({ removed: true });
  const uncovered = (await changeCheck(root)).issues.filter((issue) => issue.code === "change-uncovered");
  expect(uncovered.filter((issue) => issue.scope?.startsWith("skill:"))).toEqual([]);
});

test("SET-929: the same scoped release finishes one that ended after removing its unit", async () => {
  for (const stage of ["ledger", "releases", "build"]) {
    const root = await editedFixture();
    await buildSkillset(root);
    await rm(join(root, ".skillset/skills/solo"), { recursive: true });
    await add(root, ["skill:solo"]);
    await add(root, ["plugin.beta.skill:three"]);
    await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"]);
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "release-apply-crash-child.ts"), root, stage, "skill:solo"],
      stderr: "pipe",
      stdin: "ignore",
      stdout: "ignore",
    });
    const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(child.signalCode, stderr).toBe("SIGKILL");

    await applyRelease(root, { lock: { leaseMs: 1 }, select: ["skill:solo"] });
    expect(await jsonl(root, "releases.jsonl")).toHaveLength(1);
    expect((await readReleaseState(root)).scopes["skill:solo"]).toMatchObject({ removed: true });
    expect(await pendingIds(root)).toHaveLength(2);
    await expect(planRelease(root, { select: ["skill:nope"] })).rejects.toThrow("unknown change scope skill:nope");
  }
}, 120_000);

test("SET-929: a plugin a skill moved out of is not released twice", async () => {
  const root = await editedFixture();
  await buildSkillset(root);
  const request = {
    from: ".skillset/plugins/alpha/skills/one",
    rootPath: root,
    to: ".skillset/skills/one",
  };
  await moveSource({ ...request, expectedPlanHash: (await planSourceMove(request)).planHash });
  const two = await add(root, ["plugin.alpha.skill:two"]);
  const moved = await add(root, ["skill:one"]);
  await add(root, ["plugin.beta.skill:three"]);
  await add(root, ["skill:solo"]);

  const standalone = await planRelease(root, { select: ["skill:one"] });
  expect(standalone.scopes.map((scope) => scope.scope)).toContain("plugin.alpha.skill:one");
  expect(standalone.selection?.spanning).toMatchObject([{ id: two, inSelection: ["plugin:alpha"], reason: "shared-version" }]);
  const alpha = await planRelease(root, { select: ["plugin:alpha"] });
  expect(alpha.selection?.spanning).toMatchObject([{ id: moved, inSelection: ["plugin:alpha"], reason: "shared-version" }]);
  expect((await planRelease(root, { select: ["plugin:alpha", "skill:one"] })).selection?.spanning).toEqual([]);
});

test("SET-929: ignored entries are recorded inside the selection and stay pending outside it", async () => {
  const root = await editedFixture();
  const inside = await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"]);
  const outside = await add(root, ["skill:solo"]);
  await add(root, ["plugin.beta.skill:three"]);
  for (const id of [inside, outside]) await ignorePendingChange(root, { ref: `@${id}`, write: true });

  await applyRelease(root, { select: ["plugin:alpha"] });
  expect(await jsonl(root, "history.jsonl")).toMatchObject([{ id: inside, ignored: true }]);
  const left = await readPendingChangeEntries(root);
  expect(left.find((entry) => entry.id === outside)?.ignored).toBe(true);
  expect(left).toHaveLength(2);
  expect(await versions(root)).toMatchObject({ "plugin:alpha": "0.1.0" });
});

test("SET-929: the change stream guard accepts a scoped release with deferred events", async () => {
  const root = await editedFixture();
  await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"]);
  await add(root, ["skill:solo"]);
  await add(root, ["plugin.beta.skill:three"]);
  await runGit(root, "add", "-A");
  await runGit(root, "commit", "-qm", "record changes");
  await applyRelease(root, { select: ["plugin:alpha"] });
  await runGit(root, "add", "-A");
  const guard = await collectChangeStreamViolations({ rootPath: root, trunkRef: "HEAD" });
  expect(guard.scanned).toBeGreaterThan(0);
  expect(guard.violations).toEqual([]);
  // Every event is folded, deferred ones included, so fold order is unchanged.
  expect(await readdir(join(root, ".skillset/changes/events")).catch(() => [])).toEqual([]);
});

test("SET-929: a scoped release that ended during its build is finished by the same command", async () => {
  const root = await editedFixture();
  await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"]);
  const solo = await add(root, ["skill:solo"]);
  await add(root, ["plugin.beta.skill:three"]);
  const { markUnfinishedReleaseBuild } = await import("../release-build-marker");
  await applyRelease(root, { select: ["plugin:alpha"] });
  await markUnfinishedReleaseBuild(root, { sourceDir: ".skillset" });
  await rm(join(root, "plugins/alpha/skills/one/SKILL.md"), { force: true });

  const finished = await applyRelease(root, { select: ["plugin:alpha"] });
  expect(finished.renderedFiles).toBeGreaterThan(0);
  expect(await pendingIds(root)).toContain(solo);
  expect((await applyRelease(root, { select: ["plugin:alpha"] })).files).toEqual([]);
});

test("SET-929: a failed scoped release puts back what it consumed", async () => {
  const root = await editedFixture();
  await add(root, ["plugin.alpha.skill:one", "plugin.alpha.skill:two"]);
  await add(root, ["skill:solo"]);
  await add(root, ["plugin.beta.skill:three"]);
  const before = await pendingIds(root);
  await expect(
    applyRelease(root, {
      beforeBuild: async () => {
        throw new Error("stop here");
      },
      select: ["plugin:alpha"],
    })
  ).rejects.toThrow("stop here");
  expect(await pendingIds(root)).toEqual(before);
});
