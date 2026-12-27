import { describe, expect, test } from "bun:test";

import { countCharacters } from "../../catalog-routes/contract";
import { parseMenu } from "../../catalog-routes/parse";
import { namedIds, snapshotWorkspace } from "../../catalog-routes/snapshot";
import { GARDEN, PLANT_BODY, PLUGIN, probes, skill, workspace } from "./garden";

describe("menu snapshot", () => {
  test("measures the menu one target sees from the compiler's own render", async () => {
    const { menu, probes: declared } = await snapshotWorkspace({ id: "garden-v1", label: "Garden", root: await workspace(GARDEN) });
    // Nothing pins these files, so the menu says so.
    expect(menu.kind).toBe("working-tree");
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
    // A qualified name is kept as written. Paths, package scopes, variables and commands are not names.
    expect(namedIds("`garden:plant-out` `/plant-out` `$plant-out` `/garden:plant-out`")).toEqual(["$plant-out", "/garden:plant-out", "/plant-out", "garden:plant-out"]);
    expect(namedIds("`skills/plant-out` `/skills/plant-out` `./plant-out` `@garden/plant-out` `$PLANT_OUT` `${plant-out}` `plant-out.md` `/plant-out now` `a:b:plant-out`")).toEqual([]);
  });

  test("the content hash covers the Codex file that says who may invoke a skill", async () => {
    const codex = async (implicit: boolean) => {
      const sidecar = { [`${PLUGIN}/skills/water-beds/agents/openai.yaml`]: `policy:\n  allow_implicit_invocation: ${implicit}\n` };
      return (await snapshotWorkspace({ id: "a", label: "A", root: await workspace({ ...GARDEN, ...sidecar }), target: "codex" })).menu;
    };
    const [closed, open] = [await codex(false), await codex(true)];
    // The rendered skills read the same either way. Only the file beside one of them differs.
    expect(closed.skills).toEqual(open.skills.map((entry) => (entry.id === "water-beds" ? { ...entry, explicitOnly: true } : entry)));
    expect(open.source?.contentHash).not.toBe(closed.source?.contentHash ?? "");
  });

  test("a target the workspace does not build is an error, not an empty menu", async () => {
    await expect(snapshotWorkspace({ id: "a", label: "A", root: await workspace(GARDEN), target: "cursor" })).rejects.toThrow(/builds no live skill for cursor/u);
  });

  describe("drafts", () => {
    const draft = (id: string, description: string) => skill(id, description, "# Draft\n\nHand over to `compost-heap`.");
    const drafted = {
      ...GARDEN,
      "skillset.yaml": `${GARDEN["skillset.yaml"]}plugins:\n  internal_use:\n    drafts:\n      garden: true\n`,
      ".skillset/skills/rake/SKILL.md": skill("rake", "Rake the paths.", "# Rake"),
      // A live skill whose name only looks like a draft's.
      ".skillset/skills/draft-plan/SKILL.md": skill("draft-plan", "Draw up the planting plan.", "# Plan"),
    };
    const measure = async (files: Readonly<Record<string, string>>) => snapshotWorkspace({ id: "a", label: "A", root: await workspace(files) });

    test("a paired draft leaves the live menu as it was", async () => {
      const live = await measure(drafted);
      const paired = await measure({
        ...drafted,
        ".skillset/skills/_drafts/rake/SKILL.md": draft("rake", "Rake everything."),
        [`${PLUGIN}/skills/_drafts/water-beds/SKILL.md`]: draft("water-beds", "Water everything."),
      });
      expect(live.menu.skills.map(({ id }) => id)).toEqual(["draft-plan", "plant-out", "prune-hedge", "rake", "water-beds"]);
      expect(paired).toEqual(live);
    });

    test("a draft with no live skill is not in the menu, and its probes are skipped", async () => {
      const { menu, probes: declared } = await measure({
        ...drafted,
        ".skillset/skills/_drafts/rake/SKILL.md": draft("rake", "Rake everything."),
        ".skillset/skills/_drafts/mow/SKILL.md": draft("mow", "Mow the lawn."),
        ".skillset/tests/drafts.yaml": probes([["Mow it.", "mow"], ["Mow it again.", "draft-mow"], ["Rake it.", "rake"], ["Plan it.", "draft-plan"]]),
      });
      expect(menu.skills.map(({ id }) => id)).not.toContain("mow");
      expect(declared.probes.filter(({ test }) => test === "drafts").map(({ skill: expected }) => expected)).toEqual(["rake", "draft-plan"]);
      expect(declared.skipped).toBe(2);
    });

    test("a workspace with nothing but drafts has no menu", async () => {
      const files = { "skillset.yaml": "compile:\n  targets: [claude]\n", ".skillset/skills/_drafts/mow/SKILL.md": draft("mow", "Mow the lawn.") };
      await expect(measure(files)).rejects.toThrow(/builds no live skill for claude/u);
    });

    test("two live skills with one id are still refused", async () => {
      const files = { ...drafted, ".skillset/skills/water-beds/SKILL.md": skill("water-beds", "Water the beds by hand.", "# Water") };
      await expect(measure(files)).rejects.toThrow(/two skills are called `water-beds` for claude/u);
    });
  });
});
