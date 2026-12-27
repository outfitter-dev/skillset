import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { runCatalogRoutes } from "../../catalog-routes/cli";
import { CatalogRouteError } from "../../catalog-routes/contract";
import { parseMenu, parseRequests } from "../../catalog-routes/parse";
import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { initializeTestGitRepository, runTestGit } from "../../test-helpers/git-remote";
import { answer, CAREFUL_V2, fixturePath, kitchen, referencePacketFor, skillPacketFor } from "./fixture";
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

  test("a snapshot that a later command would refuse writes neither file", async () => {
    const out = await createTestFixtureRoot("catalog-routes-refused-");
    const root = await workspace(GARDEN);
    const files = ["--menu-out", path.join(out, "menu.json"), "--probes-out", path.join(out, "probes.json")];
    const run = (id: string, label: string, from: string, outputs: readonly string[] = files) => runCatalogRoutes(["snapshot", "--id", id, "--label", label, "--root", from, ...outputs]);
    // The flags are read before the workspace is, so a workspace that does not exist is never reached.
    const missing = path.join(out, "missing");
    for (const id of ["Garden", "garden_v1", "garden v1", "none"]) await expect(run(id, "Garden", missing)).rejects.toThrow(/`--id` `.+` (?:must be lowercase words|is an answer word)/u);
    await expect(run("", "Garden", missing)).rejects.toThrow(/`--id` must be a non-empty string/u);
    await expect(run("garden", " ", missing)).rejects.toThrow(/`--label` must be a non-empty string/u);
    await expect(run("garden", "Garden", missing, files.slice(0, 2))).rejects.toThrow(/give `--probes-out` once/u);
    // A skill the workspace may have and a menu may not.
    const answerWord = await workspace({ ...GARDEN, [`${PLUGIN}/skills/none/SKILL.md`]: skill("none", "Do nothing.", "# None") });
    await expect(run("garden", "Garden", answerWord)).rejects.toThrow(/`none` is an answer word/u);
    expect(await readdir(out)).toEqual([]);
    await run("garden", "Garden", root);
    expect((await readdir(out)).sort()).toEqual(["menu.json", "probes.json"]);
  });

  test("a pinned menu has every file of the commit, with the bytes Git stores", async () => {
    const out = await createTestFixtureRoot("catalog-routes-tree-");
    const attributes = `${PLUGIN}/skills/plant-out/references export-ignore\n*.md text eol=crlf\n`;
    const repo = await workspace({ ...GARDEN, ".gitattributes": attributes }, out);
    await initializeTestGitRepository(repo, { disposableRoot: out });
    // Neither the index nor an uncommitted attribute has a part in it, and both are left alone.
    await writeFile(path.join(repo, ".gitattributes"), "* export-ignore\n");
    await runTestGit(repo, "rm", "-r", "--cached", "--quiet", PLUGIN);
    const before = await readFile(path.join(repo, ".git/index"));
    const measure = async (...from: readonly string[]) => {
      await runCatalogRoutes(["snapshot", "--id", "garden", "--label", "Garden", ...from, "--menu-out", path.join(out, "menu.json"), "--probes-out", path.join(out, "probes.json")]);
      return parseMenu(await readJson(path.join(out, "menu.json")));
    };
    const pinned = await measure("--repo", repo, "--commit", "HEAD");
    expect(pinned.skills.find(({ id }) => id === "plant-out")?.references.map((file) => file.path)).toEqual(["references/hardening.md"]);
    const plain = await measure("--root", await workspace(GARDEN));
    expect(pinned.skills).toEqual(plain.skills);
    expect(pinned.source?.contentHash).toBe(plain.source?.contentHash ?? "");
    expect(await readFile(path.join(repo, ".git/index"))).toEqual(before);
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
    expect(summary).toContain("0 match, 0 wrong, 0 not in menu, 0 newly offered, 0 newly hidden, 0 explicit-only, 10 unknown, 0 missing");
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

  test("packet takes back answers for either stage and refuses stale ones", async () => {
    const out = await createTestFixtureRoot("catalog-routes-stale-");
    const packets = path.join(out, "packets");
    const flags = ["--out-dir", packets, "--key-dir", path.join(out, "keys")];
    const input = await kitchen();
    const save = async (name: string, choices: unknown) => {
      await writeFile(path.join(out, name), JSON.stringify(choices));
      return ["--choices", path.join(out, name)];
    };
    const first = answer(skillPacketFor(input, "kitchen-v2"), CAREFUL_V2);
    const skills = await save("skills.json", first);
    const files = await save("files.json", answer(referencePacketFor(input, "kitchen-v2", first), { "shared-04744b767b1f": "none" }));
    const stale = await save("stale.json", { ...first, packet: "0".repeat(64), reviewer: "reviewer-b" });
    await expect(runCatalogRoutes(["packet", ...inputs, ...skills, ...stale, ...flags])).rejects.toThrow(/choices from `reviewer-b` answer packet 000000000000, which these menus and requests do not produce/u);
    await expect(runCatalogRoutes(["packet", ...inputs, ...files, ...flags])).rejects.toThrow(/no skill-stage file from the same reviewer/u);
    // A refused run writes nothing.
    await expect(readdir(packets)).rejects.toThrow();
    for (const given of [skills, [...skills, ...files]]) {
      expect(await runCatalogRoutes(["packet", ...inputs, ...given, ...flags])).toContain("packet-4503496bc685.reference.json: menu kitchen-v2, reference stage, 3 requests");
    }
  });

  test("menus that share a packet share one key that lists them all", async () => {
    const out = await createTestFixtureRoot("catalog-routes-shared-key-");
    // The same offered entries under another id: a reviewer cannot tell the two apart, but the key must.
    const twin = path.join(out, "twin.menu.json");
    const menu = parseMenu(await readJson(fixturePath("kitchen-v2.menu.json")));
    await writeFile(twin, JSON.stringify({ ...menu, id: "kitchen-v2-terse", label: "A twin of the second menu" }));
    const given = inputs.map((value) => (value.endsWith("kitchen-v2-terse.menu.json") ? twin : value));
    const listed = await runCatalogRoutes(["packet", ...given, "--out-dir", path.join(out, "packets"), "--key-dir", path.join(out, "keys")]);
    expect(listed).toContain("packet-ae1f9608b9fe.skill.json: menu kitchen-v2, kitchen-v2-terse, skill stage");
    const key = await readJson(path.join(out, "keys", "packet-ae1f9608b9fe.skill.key.json"));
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
