import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { directReaders, transitiveReaders } from "@skillset/lint";
import { lintFacts, type LintFact, type LintFactId, type LintFactSet } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { buildSkillsetResult } from "../build";
import { collectLintFacts } from "../lint-facts";
import { loadBuildGraph } from "../resolver";
import { targetNames } from "../targets";

const WORKSPACE = `compile:\n  targets: ${JSON.stringify(targetNames())}\n`;

async function fixture(files: Record<string, string>, config = WORKSPACE): Promise<string> {
  const root = await createTestFixtureRoot("lint-facts-");
  for (const [path, content] of Object.entries({ "skillset.yaml": config, ...files })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

async function facts(files: Record<string, string>, config?: string): Promise<LintFactSet> {
  return collectLintFacts(await loadBuildGraph(await fixture(files, config)));
}

function skill(name: string, body: string, frontmatter = ""): string {
  return `---\nname: ${name}\ndescription: Use ${name}.\n${frontmatter}---\n\n${body}\n`;
}

function plugin(id: string, files: Record<string, string>): Record<string, string> {
  return {
    [`.skillset/plugins/${id}/skillset.yaml`]: `skillset:\n  name: ${id}\n  description: The ${id} plugin.\n`,
    ...Object.fromEntries(
      Object.entries(files).map(([path, content]) => [`.skillset/plugins/${id}/${path}`, content])
    ),
  };
}

const find = (set: LintFactSet, id: LintFactId, phase: LintFact["phase"], owner: string) =>
  set.facts.filter((fact) => fact.id === id && fact.phase === phase && fact.owners.includes(owner));

const observations = (...input: Parameters<typeof find>) =>
  find(...input).map(({ observation }) => observation);

const seen = <Value>(value: Value) => ({ state: "observed" as const, value });

describe("lint facts", () => {
  test("measure source and rendered bodies at the phase each describes", async () => {
    const files = plugin("demo", {
      "shared/partials/note.md": "one\ntwo\nthree\n",
      "skills/review/SKILL.md": skill("review", "Café 🎉\n{{> plugin:note}}"),
    });
    const root = await fixture(files);
    const set = await collectLintFacts(await loadBuildGraph(root));
    const owner = "plugin.demo.skill:review";
    // Counted by hand: the emoji is one character, and the final newline ends the last line.
    expect(observations(set, "skill/bodyCharacters", "source", owner)).toEqual([seen("\nCafé !\n{{> plugin:note}}\n".length)]);
    expect(observations(set, "skill/bodyLines", "source", owner)).toEqual([seen(3)]);
    expect(observations(set, "skill/bodyLines", "rendered", owner)).toEqual([seen(5)]);
    expect(observations(set, "skill/description", "source", owner)).toEqual([seen("Use review.")]);

    const build = await buildSkillsetResult(root);
    const written = build.data.find((file) => file.path === "plugins/demo/skills/review/SKILL.md");
    const body = new TextDecoder().decode(written?.content).split("\n---\n")[1] ?? "";
    expect(observations(set, "skill/bodyCharacters", "rendered", owner)).toEqual([seen([...body].length)]);
    expect(observations(set, "workspace/fileCount", "rendered", "workspace")).toEqual([
      seen(new Set(build.data.map((file) => file.path)).size),
    ]);
  });

  test("count one physical file once and keep every consumer", async () => {
    const set = await facts({
      ...plugin("demo", { "skills/review/SKILL.md": skill("review", "Body.") }),
      ".skillset/skills/solo/SKILL.md": skill("solo", "Body."),
    });
    const consumers = (owner: string) =>
      find(set, "skill/fileCount", "rendered", owner).map(({ artifact }) => [
        artifact?.path,
        artifact?.consumers.flatMap((consumer) => consumer.phase === "delta" ? [consumer.target] : []),
      ]);
    expect(consumers("plugin.demo.skill:review")).toEqual([
      ["plugins/demo/skills/review/SKILL.md", [...targetNames()]],
    ]);
    expect(consumers("skill:solo").toSorted()).toEqual([
      [".agents/skills/solo/SKILL.md", ["codex"]],
      [".claude/skills/solo/SKILL.md", ["claude"]],
      [".cursor/skills/solo/SKILL.md", ["cursor"]],
    ]);
    expect(observations(set, "workspace/skillCount", "source", "workspace")).toEqual([seen(2)]);
    expect(observations(set, "plugin/skillCount", "source", "plugin:demo")).toEqual([seen(1)]);
  });

  test("render each target's own body for a standalone skill", async () => {
    const set = await facts(
      { ".skillset/skills/solo/SKILL.md": skill("solo", "Ask with {{$ARGUMENTS}}.") },
      `${WORKSPACE}  features:\n    promptArguments: true\n`
    );
    const sizes = new Map(find(set, "skill/bodyCharacters", "rendered", "skill:solo").map((fact) => [
      fact.artifact?.path,
      fact.observation.state === "observed" ? fact.observation.value : undefined,
    ]));
    expect(sizes.size).toBe(3);
    expect(sizes.get(".claude/skills/solo/SKILL.md")).not.toBe(sizes.get(".agents/skills/solo/SKILL.md"));
  });

  test("leave explicit-only skills out of the discovery budget per target", async () => {
    const set = await facts(plugin("demo", {
      "skills/auto/SKILL.md": skill("auto", "Body."),
      "skills/manual/SKILL.md": skill("manual", "Body.", "implicit_invocation: false\n"),
    }));
    expect(find(set, "plugin/discoveryCharacters", "rendered", "plugin:demo").map(({ observation, target }) => [target, observation]))
      .toEqual(targetNames().map((target) => [target, seen("Use auto.".length)]));
  });

  test("keep drafts apart from live skills", async () => {
    const set = await facts(plugin("demo", {
      "skills/live/SKILL.md": skill("live", "Body."),
      "skills/_drafts/live/SKILL.md": skill("live", "Draft body."),
    }));
    const draft = "plugin.demo.skill:live#draft";
    expect(set.units.filter(({ kind }) => kind === "skill").map(({ draft: isDraft, id }) => [id, isDraft]))
      .toEqual(expect.arrayContaining([["plugin.demo.skill:live", false], [draft, true]]));
    expect(observations(set, "plugin/skillCount", "source", "plugin:demo")).toEqual([seen(1)]);
    expect(observations(set, "skill/bodyLines", "source", draft)).toEqual([seen(2)]);
    expect(observations(set, "skill/bodyLines", "rendered", draft)).toEqual([
      { reason: "no enabled destination renders the skill", state: "absent" },
    ]);
  });

  test("own a composed AGENTS.md by every rule in it", async () => {
    const set = await facts({
      ".skillset/RULES.md": "Root guidance.\n",
      ".skillset/rules/src/one.md": "One.\n",
      ".skillset/rules/src/two.md": "Two.\n",
      "src/index.ts": "export {};\n",
    });
    const composed = set.facts.filter(({ artifact, id }) => id === "rules/bodyLines" && artifact?.path === "src/AGENTS.md");
    expect(composed.map(({ owners }) => owners.toSorted())).toEqual([["rule:src/one", "rule:src/two"]]);
    expect(find(set, "rules/bodyLines", "rendered", "rule:src/one").map(({ artifact }) => artifact?.path).toSorted())
      .toEqual([".claude/rules/src/one.md", ".cursor/rules/src/one.mdc", "src/AGENTS.md"]);
    expect(observations(set, "rules/bodyCharacters", "source", "rule:src/one")).toEqual([seen(5)]);
    expect(observations(set, "rules/scope", "source", "rule:src/one")).toEqual([seen("src")]);
    expect(observations(set, "rules/scope", "source", "rule:RULES")[0]?.state).toBe("absent");
  });

  test("tell a wildcard scope that matches nothing from a scope without wildcards", async () => {
    const set = await facts({
      ".skillset/rules/src/plain.md": "Plain.\n",
      ".skillset/rules/packages/[.]/tests/wild.md": "Wild.\n",
      "src/index.ts": "export {};\n",
    });
    const wild = set.units.find(({ path }) => path.endsWith("wild.md"))?.id ?? "";
    expect(observations(set, "rules/expandedScopeCount", "source", "rule:src/plain")[0]?.state).toBe("absent");
    expect(observations(set, "rules/expandedScopeCount", "source", wild)).toEqual([seen(0)]);
  });

  test("separate eval cases from activation probes, and none from undeclared", async () => {
    const skills = {
      ".skillset/skills/bare/SKILL.md": skill("bare", "Body."),
      ".skillset/skills/tested/SKILL.md": skill("tested", "Body."),
      ".skillset/skills/tested/evals/evals.json": JSON.stringify({
        evals: [{ expected_output: "Done.", files: [], id: 1, prompt: "Do it." }],
        skill_name: "tested",
      }),
    };
    const undeclared = await facts(skills);
    expect(observations(undeclared, "eval/caseCount", "source", "skill:tested")).toEqual([seen(1)]);
    expect(observations(undeclared, "eval/caseCount", "source", "skill:bare")[0]?.state).toBe("absent");
    expect(observations(undeclared, "eval/activationProbeCount", "source", "skill:tested")[0]?.state).toBe("absent");

    const tests = (expected: string) =>
      `activation:\n  - name: does it\n    prompt: Do it.\n    expect:\n      ${expected}\nchecks:\n  projection: true\n`;
    const declared = await facts({ ...skills, ".skillset/tests/triggers.yaml": tests("skill: tested") });
    expect(observations(declared, "eval/activationProbeCount", "source", "skill:tested")).toEqual([seen(1)]);
    expect(observations(declared, "eval/activationProbeCount", "source", "skill:bare")).toEqual([seen(0)]);

    const broken = await facts({ ...skills, ".skillset/tests/triggers.yaml": tests("nothing: tested") });
    expect(observations(broken, "eval/activationProbeCount", "source", "skill:bare")[0]?.state).toBe("unavailable");
  });
});

describe("lint reference edges", () => {
  // The shape of Camp's `one-at-a-time` and `holds`: five and four direct readers.
  test("reproduce five and four direct readers", async () => {
    const reads = (...names: string[]) => names.map((name) => `{{> plugin:${name}}}`).join("\n\n");
    const set = await facts(plugin("demo", {
      "shared/partials/holds.md": "Read @{{plugin:references/authority.md}}.\n",
      "shared/partials/one-at-a-time.md": "Ask one question.\n",
      "shared/references/authority.md": "Authority.\n",
      "skills/a/SKILL.md": skill("a", reads("one-at-a-time", "one-at-a-time")),
      "skills/b/SKILL.md": skill("b", reads("one-at-a-time")),
      "skills/c/SKILL.md": skill("c", reads("one-at-a-time")),
      "skills/d/SKILL.md": skill("d", reads("one-at-a-time", "holds")),
      "skills/e/SKILL.md": skill("e", reads("one-at-a-time")),
      "skills/f/SKILL.md": skill("f", reads("holds")),
      "skills/g/SKILL.md": skill("g", reads("holds")),
      "skills/h/SKILL.md": skill("h", `${reads("holds")}\n\nRead @{{plugin:references/authority.md}}.`),
    }));
    const shared = ".skillset/plugins/demo/shared";
    const ids = (names: string) => seen([...names].map((name) => `plugin.demo.skill:${name}`));
    expect(directReaders(set.references, `${shared}/partials/one-at-a-time.md`)).toEqual(ids("abcde"));
    expect(directReaders(set.references, `${shared}/partials/holds.md`)).toEqual(ids("dfgh"));
    expect(directReaders(set.references, `${shared}/references/authority.md`)).toEqual(ids("h"));
    expect(transitiveReaders(set.references, `${shared}/references/authority.md`)).toEqual(ids("dfgh"));
    expect(set.references.edges.filter(({ owner }) => owner === "plugin.demo.skill:a").map(({ position }) => position))
      .toEqual([{ column: 1, line: 6 }, { column: 1, line: 8 }]);
    expect(set.references.edges.find(({ depth, owner }) => depth === 2 && owner.endsWith(":f"))).toMatchObject({
      chain: [".skillset/plugins/demo/skills/f/SKILL.md", `${shared}/partials/holds.md`],
      from: `${shared}/partials/holds.md`,
      kind: "link",
      position: { column: 6, line: 1 },
    });
  });

  test("keep same-named partials in separate plugins apart", async () => {
    const files = { "shared/partials/note.md": "Note.\n", "skills/use/SKILL.md": skill("use", "{{> plugin:note}}") };
    const set = await facts({ ...plugin("left", files), ...plugin("right", files) });
    for (const id of ["left", "right"]) {
      expect(directReaders(set.references, `.skillset/plugins/${id}/shared/partials/note.md`))
        .toEqual(seen([`plugin.${id}.skill:use`]));
    }
  });

  test("skip fenced and escaped tokens and place the live one after them", async () => {
    const set = await facts({
      ".skillset/shared/partials/note.md": "Note.\n",
      ".skillset/skills/solo/SKILL.md": skill("solo", "```\n{{> note}}\n```\n\n{{{> note}}} then {{> note}}\n\n{{{> note}}}"),
      ".skillset/skills/quoting/SKILL.md": skill("quoting", "`{{> note}}` and {{{> note}}}"),
    });
    expect(set.references.edges.map(({ owner, position }) => ({ owner, position }))).toEqual([
      { owner: "skill:solo", position: { column: 19, line: 10 } },
    ]);
  });

  test("cover declared resources, companion files, sidecars and rules", async () => {
    const set = await facts({
      ".skillset/RULES.md": "{{> note}}\n",
      ".skillset/shared/partials/note.md": "Note.\n",
      ".skillset/shared/references/guide.md": "{{> note}}\n",
      ".skillset/skills/companion/SKILL.md": skill("companion", "Body."),
      ".skillset/skills/companion/references/extra.md": "{{> note}}\n",
      ".skillset/skills/declares/SKILL.md": skill("declares", "Body.", "resources:\n  - shared:references/guide.md\n"),
      ".skillset/skills/sidecar/SKILL.md": skill("sidecar", "Body."),
      ".skillset/skills/sidecar/agents/openai.yaml": "interface:\n  display_name: \"{{> shared:partials/name.txt}}\"\n",
      ".skillset/shared/partials/name.txt": "Named",
    });
    expect(set.references.unavailable).toBeUndefined();
    const note = ".skillset/shared/partials/note.md";
    expect(directReaders(set.references, note)).toEqual(seen(["rule:RULES", "skill:companion"]));
    expect(transitiveReaders(set.references, note)).toEqual(seen(["rule:RULES", "skill:companion", "skill:declares"]));
    expect(directReaders(set.references, ".skillset/shared/partials/name.txt")).toEqual(seen(["skill:sidecar"]));
    expect(set.references.edges.filter(({ kind }) => kind === "resource")).toEqual([{
      chain: [".skillset/skills/declares/SKILL.md"],
      depth: 1,
      from: ".skillset/skills/declares/SKILL.md",
      kind: "resource",
      owner: "skill:declares",
      specifier: ".skillset/shared/references/guide.md",
      to: { path: ".skillset/shared/references/guide.md" },
    }]);
  });

  test("record a missing partial and withhold rendered facts", async () => {
    const files = { ".skillset/skills/solo/SKILL.md": skill("solo", "Text.\n\n{{> missing}}") };
    const root = await fixture(files);
    await expect(buildSkillsetResult(root)).rejects.toThrow("was not found at .skillset/shared/partials/missing.md");
    const set = await collectLintFacts(await loadBuildGraph(root));
    expect(set.references.unavailable).toContain("was not found at");
    expect(set.references.edges).toHaveLength(1);
    expect(set.references.edges[0]).toMatchObject({
      owner: "skill:solo",
      position: { column: 1, line: 8 },
      specifier: "missing",
      to: { unresolved: expect.stringContaining("was not found at") },
    });
    expect(directReaders(set.references, ".skillset/shared/partials/missing.md").state).toBe("unavailable");
    expect(observations(set, "skill/bodyLines", "source", "skill:solo")).toEqual([seen(4)]);
    const rendered = set.facts.filter(({ phase }) => phase === "rendered");
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.every(({ observation }) => observation.state === "unavailable")).toBe(true);
  });
});

test("the catalog lists every fact under its scope and only the phases it has", async () => {
  const set = await facts({
    ...plugin("demo", { "skills/review/SKILL.md": skill("review", "Body.") }),
    ".skillset/RULES.md": "Root guidance.\n",
  });
  for (const [id, { scope }] of Object.entries(lintFacts)) expect(id.startsWith(`${scope}/`)).toBe(true);
  const produced = new Set(set.facts.map(({ id, phase }) => `${id} ${phase}`));
  expect([...produced].toSorted()).toEqual(
    Object.entries(lintFacts).flatMap(([id, { phases }]) => phases.map((phase) => `${id} ${phase}`)).toSorted()
  );
});
