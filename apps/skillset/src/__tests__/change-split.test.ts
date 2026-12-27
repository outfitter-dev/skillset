import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildSkillset } from "@skillset/core";
import { readReleaseState } from "@skillset/core/internal/release-state";
import { runWithWorkspaceTransactionInterrupt } from "@skillset/core/internal/workspace-transaction-interrupt";

import { collectChangeStreamViolations } from "../../../../scripts/change-stream-guard";
import { changeCheck, readPendingChangeEntries } from "../change-entries";
import type { PendingChangeEntry } from "../change-entries";
import { addChangeEntry, ignorePendingChange, showChangeEntry, splitPendingChange } from "../change-workflow";
import { applyRelease, planRelease } from "../release";
import { spanningEntry } from "../release-selection";
import { commitFixture, contractFixture, runSkillsetCli } from "./contract-test-helpers";

const REASON = "Reword the review and writing skills so both say when to stop.";
const PATHS = {
  one: ".skillset/plugins/alpha/skills/one/SKILL.md",
  solo: ".skillset/skills/solo/SKILL.md",
  two: ".skillset/plugins/alpha/skills/two/SKILL.md",
} as const;
const ONE = "plugin.alpha.skill:one";
const TWO = "plugin.alpha.skill:two";
const SOLO = "skill:solo";

const skill = (name: string, body: string): string =>
  `---\nname: ${name}\ndescription: The ${name} skill.\nversion: 0.1.0\n---\n\n${body}\n`;

/** One pending entry over three edited skills. */
const fixture = async (
  scopes: readonly string[] = [ONE, TWO, SOLO],
  group?: string
): Promise<{ readonly id: string; readonly root: string }> => {
  const files: Record<string, string> = {
    ".gitattributes": ".skillset/changes/*.jsonl merge=union\n",
    ".skillset/plugins/alpha/skillset.yaml": "skillset:\n  name: alpha\n  version: 0.1.0\n",
    "skillset.yaml": "skillset:\n  name: split\n  version: 0.1.0\ncompile:\n  targets: [claude]\n",
  };
  for (const [name, path] of Object.entries(PATHS)) files[path] = skill(name, "Before.");
  const root = await contractFixture(files);
  await buildSkillset(root);
  await commitFixture(root);
  for (const [name, path] of Object.entries(PATHS)) await writeFile(join(root, path), skill(name, "After."));
  const { entry } = await addChangeEntry(root, {
    bump: "minor",
    ...(group === undefined ? {} : { group }),
    reason: { kind: "inline", value: REASON },
    scopes,
  });
  return { id: entry.id, root };
};

const changesTree = async (root: string): Promise<Record<string, string>> => {
  const base = join(root, ".skillset/changes");
  const found: Record<string, string> = {};
  for (const item of await readdir(base, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue;
    const path = join(item.parentPath, item.name);
    found[path.slice(base.length + 1)] = await readFile(path, "utf8");
  }
  return found;
};

const pending = async (root: string, id: string): Promise<PendingChangeEntry> => {
  const entry = (await readPendingChangeEntries(root)).find((item) => item.id === id);
  if (entry === undefined) throw new Error(`no pending entry ${id}`);
  return entry;
};

const errors = async (root: string) =>
  (await changeCheck(root)).issues.filter((issue) => issue.severity === "error");

test("SET-930: a split previews, then moves scopes and their evidence to a new entry", async () => {
  const { id, root } = await fixture(undefined, "linear:SET-930");
  const original = await pending(root, id);
  const before = await changesTree(root);
  expect(await errors(root)).toEqual([]);

  const preview = await runSkillsetCli("change", "split", `@${id}`, SOLO, "--root", root);
  expect(preview.stderr).toBe("");
  expect(preview.stdout).toContain(`would split: @${id}`);
  expect(preview.stdout).toContain("moves to a new entry: skill: solo");
  expect(preview.stdout).toContain("rerun change split with --yes");
  expect(await changesTree(root)).toEqual(before);

  const applied = await runSkillsetCli("change", "split", `@${id}`, SOLO, "--yes", "--json", "--root", root);
  expect(applied.exitCode).toBe(0);
  const { report, state, writes } = JSON.parse(applied.stdout).data;
  const movedId = String(report.moved.ref).slice(1);
  expect(movedId).not.toBe(id);
  expect(state).toBe("written");
  expect(report).toMatchObject({
    bump: "minor",
    group: "linear:SET-930",
    moved: { path: `.skillset/changes/${movedId}.md`, scopes: [SOLO] },
    notes: [],
    original: { path: `.skillset/changes/${id}.md`, ref: `@${id}`, scopes: [ONE, TWO] },
  });
  expect([...writes].toSorted()).toEqual([report.ledgerPath, report.moved.path, report.original.path].toSorted());

  const kept = await pending(root, id);
  const moved = await pending(root, movedId);
  for (const side of [kept, moved]) {
    expect(side).toMatchObject({ bump: "minor", group: original.group, ignored: false, reason: original.reason });
  }
  expect([...kept.sourceHashes]).toEqual([...original.sourceHashes].filter(([scope]) => scope !== SOLO));
  expect([...moved.sourceHashes]).toEqual([...original.sourceHashes].filter(([scope]) => scope === SOLO));
  expect(await errors(root)).toEqual([]);

  // Exactly one new event file; every file but the original entry is untouched.
  const after = await changesTree(root);
  const added = Object.keys(after).filter((path) => !(path in before));
  expect(added.filter((path) => path.startsWith("events/"))).toHaveLength(1);
  expect(added).toHaveLength(2);
  for (const [path, text] of Object.entries(before)) {
    if (path !== `${id}.md`) expect(after[path]).toBe(text);
  }
  expect((await collectChangeStreamViolations({ rootPath: root, trunkRef: "HEAD" })).violations).toEqual([]);
});

test("SET-930: stale evidence moves as it is and stays stale", async () => {
  const { id, root } = await fixture();
  await writeFile(join(root, PATHS.solo), skill("solo", "After the evidence."));
  const recorded = (await pending(root, id)).sourceHashes.get(SOLO);
  const { moved } = await splitPendingChange(root, { move: [SOLO], ref: `@${id}`, write: true });
  expect((await pending(root, String(moved.ref).slice(1))).sourceHashes.get(SOLO)).toEqual(recorded);
  expect(await errors(root)).not.toEqual([]);
});

test("SET-930: moved evidence keeps the hash schema it was recorded with", async () => {
  const { id, root } = await fixture();
  // Rewrite the recorded event as an older version would have left it.
  const events = join(root, ".skillset/changes/events");
  const [recorded = ""] = await readdir(events);
  const text = await readFile(join(events, recorded), "utf8");
  const schema = "skillset-source-unit-v3";
  expect(text).toContain(schema);
  await writeFile(join(events, recorded), text.replaceAll(schema, "skillset-source-unit-v2"));

  const { ledgerPath } = await splitPendingChange(root, { move: [SOLO], ref: `@${id}`, write: true });
  const written = await readFile(join(root, ledgerPath), "utf8");
  const units = written.trim().split("\n").flatMap((line) => JSON.parse(line).payload.sourceUnits);
  expect(units.length).toBeGreaterThan(0);
  expect([...new Set(units.map((unit) => unit.hashSchema))]).toEqual(["skillset-source-unit-v2"]);
  expect([...new Set(units.map((unit) => unit.selector))]).toEqual([SOLO]);
});

test("SET-930: a split asked to stop midway puts both entries back", async () => {
  const { id, root } = await fixture();
  const original = join(root, `.skillset/changes/${id}.md`);
  const records = async () => Object.entries(await changesTree(root)).filter(([path]) => !path.includes(".lock/"));
  const before = await records();
  const text = readFileSync(original, "utf8");
  // Asks the split to stop as soon as the original entry was rewritten.
  let stopped = false;
  const interrupt = {
    activeCount: 0,
    interrupt: () => {},
    reason: "SIGINT",
    get signal() {
      stopped ||= readFileSync(original, "utf8") !== text;
      return stopped ? AbortSignal.abort() : new AbortController().signal;
    },
  };
  await expect(
    runWithWorkspaceTransactionInterrupt(interrupt, () =>
      splitPendingChange(root, { move: [SOLO], ref: `@${id}`, write: true }))
  ).rejects.toThrow("interrupted by SIGINT");
  expect(stopped).toBe(true);
  expect(await records()).toEqual(before);
});

test("SET-930: a refused split writes nothing", async () => {
  const { id, root } = await fixture([ONE, SOLO]);
  const before = await changesTree(root);
  const refusal = async (ref: string, ...move: string[]): Promise<string> => {
    const result = await runSkillsetCli("change", "split", ref, ...move, "--yes", "--root", root);
    expect(result.exitCode).not.toBe(0);
    return result.stderr;
  };
  expect(await refusal(`@${id}`, SOLO, TWO)).toContain(`@${id} does not name skill(plugin:alpha): two`);
  expect(await refusal(`@${id}`, SOLO, ONE)).toContain("must leave");
  expect(await refusal("@zzzzzz", SOLO)).toContain("zzzzzz");
  expect(await refusal(`@${id}`)).toContain("requires at least one source unit");
  expect(await changesTree(root)).toEqual(before);
});

test("SET-930: a unit without recorded evidence is refused before a split could break the ledger", async () => {
  const { id, root } = await fixture([ONE, TWO]);
  const path = join(root, `.skillset/changes/${id}.md`);
  await writeFile(path, (await readFile(path, "utf8")).replace(/\n$/u, `\nScope: ${SOLO}\n`));
  const before = await changesTree(root);
  for (const write of [false, true]) {
    await expect(splitPendingChange(root, { move: [SOLO], ref: `@${id}`, write })).rejects.toThrow(
      `change refresh @${id} --yes`
    );
  }
  expect(await changesTree(root)).toEqual(before);

  const refreshed = await runSkillsetCli("change", "refresh", `@${id}`, "--yes", "--root", root);
  expect(refreshed.exitCode).toBe(0);
  const { moved } = await splitPendingChange(root, { move: [SOLO], ref: `@${id}`, write: true });
  expect(moved.scopes).toEqual([SOLO]);
  expect(await errors(root)).toEqual([]);
});

test("SET-930: an entry that an unfinished release already names is not split", async () => {
  const { id, root } = await fixture();
  const child = Bun.spawn({
    cmd: [process.execPath, join(import.meta.dir, "release-apply-crash-child.ts"), root],
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
  });
  const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(child.signalCode, stderr).toBe("SIGKILL");
  // The ended run's ledger lock is taken over, so only the records count.
  const records = async () => Object.entries(await changesTree(root)).filter(([path]) => !path.includes(".lock/"));
  const before = await records();
  for (const write of [false, true]) {
    await expect(splitPendingChange(root, { lock: { leaseMs: 1 }, move: [SOLO], ref: `@${id}`, write })).rejects.toThrow(
      "skillset release apply --yes"
    );
  }
  expect(await records()).toEqual(before);
}, 120_000);

test("SET-930: a spanning legacy entry is told to migrate before it is split", async () => {
  const { id, root } = await fixture();
  const entry = await pending(root, id);
  const resolution = spanningEntry({ ...entry, format: "frontmatter" }, "scopes", [ONE], [SOLO]).resolutions.join("\n");
  expect(resolution).toContain(`run \`skillset change migrate --yes\`, then split it with \`skillset change split @${id} ${SOLO}\``);
});

test("SET-930: the suggested split command quotes names a shell would read", async () => {
  const { id, root } = await fixture();
  const entry = await pending(root, id);
  const resolution = spanningEntry(entry, "scopes", [ONE], ["skill:a;touch b"]).resolutions.join("\n");
  expect(resolution).toContain(`skillset change split @${id} 'skill:a;touch b'`);
});

test("SET-930: an ignored entry stays ignored on both sides", async () => {
  const { id, root } = await fixture();
  await ignorePendingChange(root, { ref: `@${id}`, write: true });
  const { moved } = await splitPendingChange(root, { move: [SOLO], ref: `@${id}`, write: true });
  for (const ref of [`@${id}`, String(moved.ref)]) {
    expect(await showChangeEntry(root, { ref })).toMatchObject({ entry: { ignored: true } });
  }
  expect(await errors(root)).toEqual([]);
});

test("SET-930: splitting a plugin from its member says the plugin still gets a bump", async () => {
  const { id, root } = await fixture([ONE, "plugin:alpha", SOLO]);
  const preview = await splitPendingChange(root, { move: [ONE], ref: `@${id}`, write: false });
  expect(preview.notes).toEqual([expect.stringContaining("still bumps the plugin")]);
  const split = await splitPendingChange(root, { move: [ONE], ref: `@${id}`, write: true });
  expect(split.moved.scopes).toEqual([ONE]);
});

test("SET-930: the command a spanning entry names makes the scoped release possible", async () => {
  const { id, root } = await fixture();
  const spanning = (await planRelease(root, { select: ["plugin:alpha"] })).selection?.spanning[0];
  const command = spanning?.resolutions.join("\n").match(/`skillset ([^`]+)`/u)?.[1];
  expect(command).toBe(`change split @${id} ${SOLO}`);
  const split = await runSkillsetCli(...String(command).split(" "), "--yes", "--root", root);
  expect(split.exitCode).toBe(0);

  await applyRelease(root, { select: ["plugin:alpha"] });
  const left = await readPendingChangeEntries(root);
  expect(left.map((entry) => entry.scopes)).toEqual([[SOLO]]);
  expect((await readReleaseState(root)).scopes[SOLO]?.version).toBeUndefined();
  await applyRelease(root);
  expect((await readReleaseState(root)).scopes[SOLO]?.version).toBe("0.2.0");
  expect(await readPendingChangeEntries(root)).toEqual([]);
});
