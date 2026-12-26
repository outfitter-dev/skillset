import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { runCatalogRoutes } from "../../catalog-routes/cli";
import { CatalogRouteError } from "../../catalog-routes/contract";
import { parseMenu, parseRequests } from "../../catalog-routes/parse";
import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { initializeTestGitRepository } from "../../test-helpers/git-remote";
import { fixturePath } from "./fixture";
import { GARDEN, PLUGIN, probes, readJson, skill, workspace } from "./garden";

const inputs = [
  "--menu", fixturePath("kitchen-v1.menu.json"), "--menu", fixturePath("kitchen-v2.menu.json"), "--menu", fixturePath("kitchen-v2-terse.menu.json"),
  "--requests", fixturePath("shared.requests.json"), "--requests", fixturePath("near-misses.requests.json"),
  "--mapping", fixturePath("kitchen-v2.mapping.json"),
];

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
    expect(printed).toStartWith("menu garden-v1 (pinned): 3 skills, 4 probes (0 skipped)");
    const menu = parseMenu(await readJson(path.join(out, "v1.menu.json")));
    expect(menu.source?.commit).toBe(commit);
    expect(menu.source?.tree).toMatch(/^[0-9a-f]{40}$/u);
    expect(menu.skills.find(({ id }) => id === "water-beds")?.description).toBe("Water the beds in the evening.");

    const later = await workspace({ ...GARDEN, ".skillset/tests/triggers.yaml": probes([["The beds are dry.", "water-beds"], ["Trim the hedge.", "prune-hedge"]]) });
    await runCatalogRoutes([
      "snapshot", "--id", "garden-v2", "--label", "Garden later", "--root", later,
      "--menu-out", path.join(out, "v2.menu.json"), "--probes-out", path.join(out, "v2.probes.json"),
    ]);
    expect(parseMenu(await readJson(path.join(out, "v2.menu.json"))).kind).toBe("working-tree");
    // One menu has one source, so a commit beside a working tree is refused rather than ignored.
    const measured = ["--id", "x", "--label", "X", "--menu-out", path.join(out, "x"), "--probes-out", path.join(out, "y")];
    for (const flags of [["--root", later, "--repo", repo], ["--root", later, "--commit", "HEAD"], ["--root", later, "--repo", repo, "--commit", "HEAD"], ["--repo", repo], ["--commit", "HEAD"], []]) {
      await expect(runCatalogRoutes(["snapshot", ...measured, ...flags])).rejects.toThrow(/give either `--root`.*or `--repo` with `--commit`/u);
    }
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
    expect(summary).toContain("0 match, 0 wrong, 0 not in menu, 0 newly offered, 0 explicit-only, 10 unknown, 0 missing");
    expect(await readFile(path.join(out, "summary.txt"), "utf8")).toBe(summary);
    const report = JSON.stringify(await readJson(path.join(out, "report.json")));
    expect(report).toContain('"agentActivated":false');
    // The report names every file it read by the hash of its bytes.
    for (const file of [choices, ...inputs.filter((value) => value.endsWith(".json"))]) {
      const sha256 = createHash("sha256").update(await readFile(file)).digest("hex");
      expect(report).toContain(`"file":"${path.basename(file)}"`);
      expect(report).toContain(sha256);
      expect(summary).toContain(`${path.basename(file)} ${sha256.slice(0, 12)}`);
    }

    await expect(runCatalogRoutes(["compare", ...inputs, "--grade", "yes", "--out", "x"])).rejects.toThrow(/unknown flag `--grade`/u);
    await expect(runCatalogRoutes(["run"])).rejects.toThrow(/usage:/u);
  });

  test("menus that share a packet share one key that lists them all", async () => {
    const out = await createTestFixtureRoot("catalog-routes-shared-key-");
    // The same offered entries under another id: a reviewer cannot tell the two apart, but the key must.
    const twin = path.join(out, "twin.menu.json");
    const menu = parseMenu(await readJson(fixturePath("kitchen-v2.menu.json")));
    await writeFile(twin, JSON.stringify({ ...menu, id: "kitchen-v2-terse", label: "A twin of the second menu" }));
    const given = inputs.map((value) => (value.endsWith("kitchen-v2-terse.menu.json") ? twin : value));
    const listed = await runCatalogRoutes(["packet", ...given, "--out-dir", path.join(out, "packets"), "--key-dir", path.join(out, "keys")]);
    expect(listed).toContain("packet-ba95c1b8692e.skill.json: menu kitchen-v2, kitchen-v2-terse, skill stage");
    const key = await readJson(path.join(out, "keys", "packet-ba95c1b8692e.skill.key.json"));
    expect(key).toMatchObject({ menus: [{ id: "kitchen-v2" }, { id: "kitchen-v2-terse", label: "A twin of the second menu" }], schema: "catalog-route-key@2" });
  });

  test("keys and packets stay out of each other's directories", async () => {
    const out = await createTestFixtureRoot("catalog-routes-nested-");
    const packets = path.join(out, "packets");
    const keys = path.join(out, "keys");
    await mkdir(packets);
    await symlink(packets, path.join(out, "link"));
    await symlink(path.join(out, "later"), path.join(out, "dangling"));
    const pairs = [[packets, path.join(packets, "keys")], [path.join(keys, "packets"), keys], [packets, path.join(out, "link")], [packets, path.join(out, "link", "keys")], [path.join(out, "later"), path.join(out, "dangling")]];
    for (const [packetDir = "", keyDir = ""] of pairs) {
      await expect(runCatalogRoutes(["packet", ...inputs, "--out-dir", packetDir, "--key-dir", keyDir])).rejects.toThrow(/neither inside the other|cannot use the directory/u);
    }
    const files = (await readdir(out, { recursive: true })).filter((name) => name.endsWith(".json"));
    expect(files).toEqual([]);
    // A name that only starts the same is not nested.
    await runCatalogRoutes(["packet", ...inputs, "--out-dir", packets, "--key-dir", `${packets}-keys`]);
    expect((await readdir(packets)).filter((name) => name.endsWith(".json"))).toHaveLength(3);
  });

  test("request files must share a baseline and repeat no request", async () => {
    const out = await createTestFixtureRoot("catalog-routes-guards-");
    const extra = path.join(out, "extra.requests.json");
    const compare = async (set: unknown) => {
      await writeFile(extra, JSON.stringify(set));
      return runCatalogRoutes(["compare", ...inputs, "--requests", extra, "--out", path.join(out, "report.json")]);
    };
    const set = { baseline: "kitchen-v1", requests: [{ expect: "none", id: "near-09", origin: "near-miss", prompt: "Who won?" }], schema: "catalog-route-requests@1" };
    await expect(compare({ ...set, baseline: "kitchen-v2" })).rejects.toThrow(/different baseline menus/u);
    await expect(compare({ ...set, requests: [{ ...set.requests[0], id: "near-01" }] })).rejects.toThrow(/`near-01` appears twice/u);
    await expect(compare({ ...set, requests: [{ ...set.requests[0], prompt: "Anything on allergens today?" }] })).rejects.toThrow(/`near-09` appears twice/u);
    expect(await compare(set)).toContain("4 unseen near misses");
  });

  test("an input that cannot be read is named, without a stack", async () => {
    const missing = path.join(await createTestFixtureRoot("catalog-routes-missing-"), "gone.menu.json");
    const failure = runCatalogRoutes(["compare", ...inputs, "--menu", missing, "--out", "x"]);
    await expect(failure).rejects.toBeInstanceOf(CatalogRouteError);
    await expect(failure).rejects.toThrow(/cannot read `.*gone.menu.json`/u);
    await expect(runCatalogRoutes(["shared", "--baseline", missing, "--other", missing, "--out", "x"])).rejects.toThrow(/cannot read `.*gone.menu.json`/u);
    await expect(runCatalogRoutes(["snapshot", "--id", "x", "--label", "X", "--root", missing, "--menu-out", "a", "--probes-out", "b"])).rejects.toBeInstanceOf(CatalogRouteError);
  });
});
