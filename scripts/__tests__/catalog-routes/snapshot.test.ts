import { describe, expect, test } from "bun:test";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { runCatalogRoutes } from "../../catalog-routes/cli";
import { countCharacters } from "../../catalog-routes/contract";
import { parseJson, parseMenu, parseProbes, parseRequests } from "../../catalog-routes/parse";
import { namedIds, sharedRequests, snapshotWorkspace } from "../../catalog-routes/snapshot";
import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { initializeTestGitRepository } from "../../test-helpers/git-remote";
import { fixturePath } from "./fixture";

const PLUGIN = ".skillset/plugins/garden";

function skill(name: string, description: string, body: string, frontmatter = ""): string {
  return `---\nname: ${name}\ndescription: ${description}\n${frontmatter}---\n\n${body}\n`;
}

function probes(entries: readonly (readonly [string, string])[]): string {
  const listed = entries.map(([prompt, expected], index) => `  - name: probe ${index + 1}\n    prompt: ${prompt}\n    expect:\n      skill: ${expected}\n`);
  return `activation:\n${listed.join("")}checks:\n  projection: true\n`;
}

const PLANT_BODY = [
  "# Plant out",
  "",
  "Move seedlings to their beds. Hand the feeding plan to `compost-heap`.",
  "",
  "- [hardening playbook](references/hardening.md) when the seedlings were raised under glass.",
  "",
  "```sh",
  "`fenced-name`",
  "```",
].join("\n");

const GARDEN: Readonly<Record<string, string>> = {
  "skillset.yaml": "compile:\n  targets: [claude, codex]\n",
  [`${PLUGIN}/skillset.yaml`]: "skillset:\n  name: garden\n  description: An invented garden plugin.\n",
  [`${PLUGIN}/skills/plant-out/SKILL.md`]: skill("plant-out", "Move seedlings from the trays to their beds.", PLANT_BODY),
  [`${PLUGIN}/skills/plant-out/references/hardening.md`]: "# Hardening\n\nLeave the trays outside by day for a week. Then use `prune-hedge`.\n",
  [`${PLUGIN}/skills/prune-hedge/SKILL.md`]: skill("prune-hedge", "Cut the hedge back hard.", "# Prune\n\nCut.", "implicit_invocation: false\n"),
  [`${PLUGIN}/skills/water-beds/SKILL.md`]: skill("water-beds", "Water the beds in the evening.", "# Water\n\nWater."),
  ".skillset/tests/triggers.yaml": probes([
    ["Move the tomato seedlings to bed three.", "plant-out"],
    ["The beds are dry.", "water-beds"],
    ["Give the beds a soak tonight.", "water-beds"],
  ]),
  ".skillset/tests/repeat.yaml": probes([["The beds are dry.", "water-beds"]]),
};

async function workspace(files: Readonly<Record<string, string>>, parent?: string): Promise<string> {
  const root = parent === undefined ? await createTestFixtureRoot("catalog-routes-") : path.join(parent, "repo");
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  return root;
}

async function readJson(file: string): Promise<unknown> {
  return parseJson(await readFile(file, "utf8"), file);
}

describe("menu snapshot", () => {
  test("measures the menu one target sees from the compiler's own render", async () => {
    const { menu, probes: declared } = await snapshotWorkspace({ id: "garden-v1", label: "Garden", root: await workspace(GARDEN) });
    expect(menu.kind).toBe("pinned");
    expect(menu.source).toMatchObject({ target: "claude" });
    expect(menu.source?.contentHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(menu.source?.commit).toBeUndefined();
    expect(menu.skills.map(({ explicitOnly, id }) => [id, explicitOnly])).toEqual([["plant-out", false], ["prune-hedge", true], ["water-beds", false]]);
    const [plant] = menu.skills;
    expect(plant?.description).toBe("Move seedlings from the trays to their beds.");
    expect(plant?.bodyCharacters).toBe(countCharacters(`\n${PLANT_BODY}\n`));
    // A name inside a fenced block is code, not a handoff.
    expect(plant?.namedIds).toEqual(["compost-heap"]);
    expect(plant?.references).toEqual([
      {
        characters: countCharacters(GARDEN[`${PLUGIN}/skills/plant-out/references/hardening.md`] ?? ""),
        cue: "- [hardening playbook](references/hardening.md) when the seedlings were raised under glass.",
        namedIds: ["prune-hedge"],
        path: "references/hardening.md",
      },
    ]);
    expect(declared.probes).toHaveLength(4);
    expect(declared.skipped).toBe(0);
    // The snapshot reads back through the same parser every other file uses.
    expect(parseMenu(JSON.parse(JSON.stringify(menu)))).toEqual(menu);
  });

  test("the content hash follows the rendered text, and the target is checked", async () => {
    const first = await snapshotWorkspace({ id: "a", label: "A", root: await workspace(GARDEN) });
    const same = await snapshotWorkspace({ id: "b", label: "B", root: await workspace(GARDEN) });
    const edited = await snapshotWorkspace({
      id: "c",
      label: "C",
      root: await workspace({ ...GARDEN, [`${PLUGIN}/skills/water-beds/SKILL.md`]: skill("water-beds", "Water the beds at dawn.", "# Water\n\nWater.") }),
    });
    expect(same.menu.source?.contentHash).toBe(first.menu.source?.contentHash ?? "");
    expect(edited.menu.source?.contentHash).not.toBe(first.menu.source?.contentHash ?? "");
    await expect(snapshotWorkspace({ id: "a", label: "A", root: await workspace(GARDEN), target: "nobody" })).rejects.toThrow(/is not a target/u);
  });

  test("a workspace that does not render has an unknown menu, not an empty one", async () => {
    const broken = { ...GARDEN, [`${PLUGIN}/skills/water-beds/SKILL.md`]: skill("water-beds", "Water.", "{{> plugin:missing}}") };
    await expect(snapshotWorkspace({ id: "a", label: "A", root: await workspace(broken) })).rejects.toThrow(/did not render, so its menu is unknown/u);
  });

  test("reads code spans with the Markdown parser", () => {
    expect(namedIds("Use `plant-out`, not `Plant Out` or `a b`.\n\n    `indented-code`\n")).toEqual(["plant-out"]);
  });
});

describe("shared requests", () => {
  const set = (menu: string, entries: readonly (readonly [string, string])[]) =>
    parseProbes({ menu, probes: entries.map(([prompt, expected], index) => ({ name: `p${index}`, prompt, skill: expected, test: "t" })), schema: "catalog-route-probes@1", skipped: 0 });

  test("keeps the prompts every side has, with each side's own expectation", () => {
    const old = set("old", [["One.", "a"], ["Two.", "b"], ["One.", "a"], ["Three.", "c"]]);
    const next = set("new", [["Two.", "b"], ["One.", "z"], ["Four.", "d"]]);
    const { counts, requests } = sharedRequests(old, [next]);
    expect(counts).toEqual({ baselineDistinct: 3, baselineProbes: 4, changed: { new: 1 }, shared: 2 });
    expect(requests.baseline).toBe("old");
    expect(requests.requests).toEqual([
      { authored: { new: { kind: "skill", skill: "z" } }, expect: { kind: "skill", skill: "a" }, id: "shared-01", origin: "shared", prompt: "One." },
      { authored: { new: { kind: "skill", skill: "b" } }, expect: { kind: "skill", skill: "b" }, id: "shared-02", origin: "shared", prompt: "Two." },
    ]);
  });

  test("one prompt that expects two skills on one side is an error", () => {
    expect(() => sharedRequests(set("old", [["One.", "a"], ["One.", "b"]]), [])).toThrow(/expects both `a` and `b`/u);
  });
});

describe("catalog-routes command", () => {
  test("snapshots a commit, not the checkout, and finds the shared requests", async () => {
    const out = await createTestFixtureRoot("catalog-routes-out-");
    const repo = await workspace(GARDEN, out);
    const commit = await initializeTestGitRepository(repo, { disposableRoot: out });
    // An uncommitted edit must not reach a pinned menu.
    await writeFile(path.join(repo, PLUGIN, "skills/water-beds/SKILL.md"), skill("water-beds", "Edited after the commit.", "# Water"));
    const printed = await runCatalogRoutes([
      "snapshot", "--id", "garden-v1", "--label", "Garden", "--repo", repo, "--commit", "HEAD",
      "--menu-out", path.join(out, "v1.menu.json"), "--probes-out", path.join(out, "v1.probes.json"),
    ]);
    expect(printed).toStartWith("menu garden-v1: 3 skills, 4 probes (0 skipped)");
    const menu = parseMenu(await readJson(path.join(out, "v1.menu.json")));
    expect(menu.source?.commit).toBe(commit);
    expect(menu.source?.tree).toMatch(/^[0-9a-f]{40}$/u);
    expect(menu.skills.find(({ id }) => id === "water-beds")?.description).toBe("Water the beds in the evening.");

    const later = await workspace({ ...GARDEN, ".skillset/tests/triggers.yaml": probes([["The beds are dry.", "water-beds"], ["Trim the hedge.", "prune-hedge"]]) });
    await runCatalogRoutes([
      "snapshot", "--id", "garden-v2", "--label", "Garden later", "--root", later,
      "--menu-out", path.join(out, "v2.menu.json"), "--probes-out", path.join(out, "v2.probes.json"),
    ]);
    const summary = await runCatalogRoutes([
      "shared", "--baseline", path.join(out, "v1.probes.json"), "--other", path.join(out, "v2.probes.json"), "--out", path.join(out, "shared.json"),
    ]);
    expect(summary).toBe("4 baseline probes, 3 distinct prompts, 1 shared; 0 expect a different id in garden-v2");
    const { requests } = parseRequests(await readJson(path.join(out, "shared.json")));
    expect(requests.map(({ authored, prompt }) => [prompt, authored])).toEqual([["The beds are dry.", { "garden-v2": { kind: "skill", skill: "water-beds" } }]]);
    await expect(runCatalogRoutes(["snapshot", "--id", "x", "--label", "X", "--repo", repo, "--commit", "no-such-rev", "--menu-out", "a", "--probes-out", "b"])).rejects.toThrow(/git rev-parse/u);
  });

  test("writes packets apart from their keys, then compares with the answers", async () => {
    const out = await createTestFixtureRoot("catalog-routes-run-");
    const inputs = [
      "--menu", fixturePath("kitchen-v1.menu.json"), "--menu", fixturePath("kitchen-v2.menu.json"), "--menu", fixturePath("kitchen-v2-terse.menu.json"),
      "--requests", fixturePath("shared.requests.json"), "--requests", fixturePath("near-misses.requests.json"),
      "--mapping", fixturePath("kitchen-v2.mapping.json"),
    ];
    const packets = path.join(out, "packets");
    const keys = path.join(out, "keys");
    await expect(runCatalogRoutes(["packet", ...inputs, "--out-dir", packets, "--key-dir", packets])).rejects.toThrow(/different directory/u);
    const listed = await runCatalogRoutes(["packet", ...inputs, "--out-dir", packets, "--key-dir", keys]);
    expect(listed.split("\n")).toHaveLength(3);
    const names = (await readdir(packets)).sort();
    expect(names.every((name) => /^packet-[0-9a-f]{12}\.skill\.json$/u.test(name))).toBe(true);
    expect((await readdir(keys)).sort()).toEqual(names.map((name) => name.replace(".json", ".key.json")));

    // Answer every request of one packet with `unknown`, as a reviewer who cannot tell would.
    const [name = ""] = names;
    const packet = await readFile(path.join(packets, name), "utf8");
    const hash = /"hash": "([0-9a-f]{64})"/u.exec(packet)?.[1] ?? "";
    const asked = [...packet.matchAll(/"request": "(q\d+)"/gu)].map((match) => match[1] ?? "");
    const choices = path.join(out, "choices.json");
    await writeFile(choices, JSON.stringify({ choices: asked.map((request) => ({ choice: "unknown", request })), packet: hash, reviewer: "unsure", schema: "catalog-route-choices@1" }));
    const summary = await runCatalogRoutes(["compare", ...inputs, "--choices", choices, "--out", path.join(out, "report.json"), "--summary", path.join(out, "summary.txt")]);
    expect(summary).toContain("Offline simulation. No agent was activated");
    expect(summary).toContain("recorded:unsure (recorded), 10 requests");
    expect(summary).toContain("0 match, 0 wrong, 0 not in menu, 0 explicit-only, 10 unknown, 0 missing");
    expect(await readFile(path.join(out, "summary.txt"), "utf8")).toBe(summary);
    expect(JSON.stringify(await readJson(path.join(out, "report.json")))).toContain('"agentActivated":false');

    await expect(runCatalogRoutes(["compare", ...inputs, "--grade", "yes", "--out", "x"])).rejects.toThrow(/unknown flag `--grade`/u);
    await expect(runCatalogRoutes(["run"])).rejects.toThrow(/usage:/u);
  });
});
