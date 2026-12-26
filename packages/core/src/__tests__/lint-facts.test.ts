import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

import { directReaders, transitiveReaders } from "@skillset/lint";
import { lintFacts, type LintFact, type LintFactId, type LintFactSet } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { buildSkillsetResult } from "../build";
import { collectLockItems } from "../authoring";
import { collectLintFacts } from "../lint-facts";
import { renderBuildGraph } from "../render";
import { renderedSkillPaths } from "../rendered-skill-paths";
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

  test("list headings by the line of the file each phase describes, and never text shown as code", async () => {
    const set = await facts(plugin("demo", {
      "shared/partials/note.md": "## From the note\n",
      "skills/review/SKILL.md": skill("review", "# Review\n\n```md\n## In a fence\n```\n\n{{> plugin:note}}\n\n## Usage"),
    }));
    const owner = "plugin.demo.skill:review";
    // The frontmatter is four lines and a blank one follows, so the body's first heading is on line 6.
    expect(observations(set, "skill/headings", "source", owner)).toEqual([
      seen([{ level: 1, line: 6, text: "Review" }, { level: 2, line: 14, text: "Usage" }]),
    ]);
    const [rendered] = find(set, "skill/headings", "rendered", owner);
    expect(rendered?.artifact?.path).toBe("plugins/demo/skills/review/SKILL.md");
    expect(rendered?.observation).toMatchObject(seen([
      { level: 1, text: "Review" },
      { level: 2, text: "From the note" },
      { level: 2, text: "Usage" },
    ]));
  });

  test("give the license a skill declares and the one each copy carries, and say when there is none", async () => {
    const set = await facts({
      ".skillset/skills/block/SKILL.md": skill("block", "Body.", "skillset:\n  license: MIT\n"),
      ".skillset/skills/none/SKILL.md": skill("none", "Body.", "skillset:\n  license: none\n"),
      ".skillset/skills/open/SKILL.md": skill("open", "Body.", "license: MIT\n"),
      ".skillset/skills/plain/SKILL.md": skill("plain", "Body."),
    });
    const none = { reason: "the skill declares no license", state: "absent" };
    // A target that does not carry the field renders a copy without it, and that copy says so.
    const copies = find(set, "skill/license", "rendered", "skill:open");
    expect<unknown>(Object.fromEntries(copies.map(({ artifact, observation }) => [artifact?.path ?? "", observation]))).toEqual({
      ".agents/skills/open/SKILL.md": none,
      ".claude/skills/open/SKILL.md": seen("MIT"),
      ".cursor/skills/open/SKILL.md": seen("MIT"),
    });
    expect(observations(set, "skill/license", "source", "skill:open")).toEqual([seen("MIT")]);
    expect(observations(set, "skill/license", "source", "skill:block")).toEqual([seen("MIT")]);
    expect<unknown>(observations(set, "skill/license", "source", "skill:none")).toEqual([none]);
    expect<unknown>(observations(set, "skill/license", "source", "skill:plain")).toEqual([none]);
    const plain = observations(set, "skill/license", "rendered", "skill:plain");
    expect(plain.length).toBeGreaterThan(0);
    for (const observation of plain) expect<unknown>(observation).toEqual(none);
  });

  test("count the live units that read each referenced file, once for each file", async () => {
    const set = await facts({
      ".skillset/shared/inner.md": "Inner.\n",
      ".skillset/shared/outer.md": "{{> shared:inner.md}}\n",
      ".skillset/skills/a/SKILL.md": skill("a", "{{> shared:outer.md}}"),
      ".skillset/skills/b/SKILL.md": skill("b", "{{> shared:inner.md}}"),
      ".skillset/shared/unfinished.md": "Unfinished.\n",
      ".skillset/skills/_drafts/d/SKILL.md": skill("d", "{{> shared:inner.md}}\n{{> shared:unfinished.md}}"),
      ".skillset/skills/c/SKILL.md": skill("c", "Body."),
    });
    const counts = find(set, "workspace/sharedReaderCount", "rendered", "workspace");
    expect(counts.map(({ observation, sources }) => [sources, observation])).toEqual([
      [[".skillset/shared/inner.md"], seen(2)],
      [[".skillset/shared/outer.md"], seen(1)],
    ]);
    // The graph lists the draft too, which reads the file and is not counted.
    expect(transitiveReaders(set.references, ".skillset/shared/inner.md")).toEqual(seen(["skill:a", "skill:b", "skill:d#draft"]));
    const none = await facts({ ".skillset/skills/c/SKILL.md": skill("c", "Body.") });
    expect(observations(none, "workspace/sharedReaderCount", "rendered", "workspace")).toEqual([{ reason: "no live unit references a file", state: "absent" }]);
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

  test("count a Codex sidecar as a file of its skill, not as another skill", async () => {
    const set = await facts({
      ".skillset/skills/authored/SKILL.md": skill("authored", "Body."),
      ".skillset/skills/authored/agents/openai.yaml": "interface:\n  display_name: Authored\n",
      ".skillset/skills/manual/SKILL.md": skill("manual", "Body.", "implicit_invocation: false\n"),
    });
    for (const id of ["authored", "manual"]) {
      const counts = find(set, "skill/fileCount", "rendered", `skill:${id}`);
      expect(counts.map(({ artifact }) => artifact?.path).toSorted())
        .toEqual([".agents", ".claude", ".cursor"].map((root) => `${root}/skills/${id}/SKILL.md`));
      expect(counts.find(({ artifact }) => artifact?.path.startsWith(".agents/"))?.observation).toEqual(seen(2));
      expect(observations(set, "skill/description", "rendered", `skill:${id}`))
        .toEqual([seen(`Use ${id}.`), seen(`Use ${id}.`), seen(`Use ${id}.`)]);
    }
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

  test("leave a workspace's own copies of plugin skills out of the discovery budget", async () => {
    const set = await facts(
      plugin("demo", { "skills/a/SKILL.md": skill("a", "Body."), "skills/b/SKILL.md": skill("b", "Body.") }),
      `${WORKSPACE}plugins:\n  internal_use:\n    plugins: [demo]\n`
    );
    expect(find(set, "skill/bodyLines", "rendered", "plugin.demo.skill:a").length).toBeGreaterThan(1);
    expect(observations(set, "plugin/discoveryCharacters", "rendered", "plugin:demo"))
      .toEqual(targetNames().map(() => seen("Use a.Use b.".length)));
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
    const root = await fixture({
      ".skillset/rules/src/one.md": "One.\n",
      ".skillset/rules/src/two.md": "Two.\n",
      "src/index.ts": "export {};\n",
    });
    await buildSkillsetResult(root);
    const set = await collectLintFacts(await loadBuildGraph(root));
    const composed = set.facts.filter(({ artifact, id }) => id === "rules/bodyLines" && artifact?.path === "src/AGENTS.md");
    expect(composed.map(({ owners }) => owners.toSorted())).toEqual([["rule:src/one", "rule:src/two"]]);
    expect(find(set, "rules/bodyLines", "rendered", "rule:src/one").map(({ artifact }) => artifact?.path).toSorted())
      .toEqual([".claude/rules/src/one.md", ".cursor/rules/src/one.mdc", "src/AGENTS.md"]);
    expect(observations(set, "rules/bodyCharacters", "source", "rule:src/one")).toEqual([seen(5)]);
    expect(observations(set, "rules/scope", "source", "rule:src/one")).toEqual([seen("src")]);
    const whole = await facts({ ".skillset/RULES.md": "Root guidance.\n" });
    expect(observations(whole, "rules/scope", "source", "rule:RULES")[0]?.state).toBe("absent");
  });

  test("name the consumer of a rule when a target has its own project root", async () => {
    const set = await facts(
      { ".skillset/rules/src/review.md": "Review carefully.\n" },
      `${WORKSPACE}claude:\n  projectRoot: project-claude\ncursor:\n  projectRoot: project-cursor\n`
    );
    const consumers = find(set, "rules/bodyLines", "rendered", "rule:src/review").map(({ artifact }) => [
      artifact?.path,
      artifact?.consumers.flatMap((consumer) => consumer.phase === "delta" ? [consumer.target] : []),
    ]);
    expect(consumers).toContainEqual([".claude/rules/src/review.md", ["claude"]]);
    expect(consumers.every(([, targets]) => targets?.length !== 0)).toBe(true);
  });

  test("read only the locks the render wrote, not a lock a skill ships as an example", async () => {
    const files = { ".skillset/skills/solo/SKILL.md": skill("solo", "Body.") };
    const locks = (await buildSkillsetResult(await fixture(files))).data;
    const real = locks.find(({ path }) => path === ".claude/skills/skillset.lock");
    const other = new TextDecoder().decode(real?.content);
    // The first is another workspace's valid lock; the second is one this compiler cannot parse.
    for (const example of [other, JSON.stringify({ items: [], schemaVersion: 99 })]) {
      const set = await facts({
        ".skillset/skills/reader/SKILL.md": skill("reader", "Body."),
        ".skillset/skills/reader/examples/skillset.lock": example,
      });
      expect(observations(set, "skill/fileCount", "rendered", "skill:reader")).toEqual([seen(2), seen(2), seen(2)]);
    }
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

    const drafted = await facts({
      ...skills,
      ".skillset/skills/_drafts/tested/SKILL.md": skill("tested", "Draft."),
      ".skillset/tests/triggers.yaml": tests("skill: tested"),
    });
    expect(observations(drafted, "eval/activationProbeCount", "source", "skill:tested")).toEqual([seen(1)]);
    expect(observations(drafted, "eval/activationProbeCount", "source", "skill:tested#draft")[0]?.state).toBe("absent");

    const broken = await facts({ ...skills, ".skillset/tests/triggers.yaml": tests("nothing: tested") });
    expect(observations(broken, "eval/activationProbeCount", "source", "skill:bare")[0]?.state).toBe("unavailable");
  });

  test("credit a probe only to a skill that renders for one of its targets", async () => {
    const only = (id: string, target: string) => ({
      [`.skillset/plugins/${id}/skillset.yaml`]:
        `skillset:\n  name: ${id}\n  description: The ${id} plugin.\n${targetNames().filter((name) => name !== target).map((name) => `${name}: false\n`).join("")}`,
      [`.skillset/plugins/${id}/skills/review/SKILL.md`]: skill("review", "Body."),
    });
    const probe = (name: string, targets: string) =>
      `  - name: ${name}\n    prompt: Do it.\n    targets: [${targets}]\n    expect:\n      skill: review\n`;
    const files = {
      ...only("left", "claude"),
      ...only("right", "codex"),
      ".skillset/tests/triggers.yaml":
        `activation:\n${probe("claude", "claude")}${probe("both", "claude, codex")}checks:\n  projection: true\n`,
    };
    const set = await facts(files);
    expect(observations(set, "eval/activationProbeCount", "source", "plugin.left.skill:review")).toEqual([seen(2)]);
    expect(observations(set, "eval/activationProbeCount", "source", "plugin.right.skill:review")).toEqual([seen(1)]);

    // The compiler's own probe check finds the same skill for each target.
    const build = await buildSkillsetResult(await fixture(files));
    const reaches = (id: string) => targetNames().filter((target) => renderedSkillPaths(
      { rendered: build.data, renderResults: build.renderResults },
      target,
      [{ sourcePath: `.skillset/plugins/${id}/skills/review/SKILL.md`, sourceUnit: `plugin.${id}.skill:review` }]
    ).length > 0);
    expect([reaches("left"), reaches("right")]).toEqual([["claude"], ["codex"]]);

    // Without a render nobody can say which of the two a probe reaches.
    const failed = await facts({
      ...files,
      ".skillset/skills/broken/SKILL.md": skill("broken", "{{> missing}}"),
    });
    expect(observations(failed, "eval/activationProbeCount", "source", "plugin.left.skill:review")[0]?.state).toBe("unavailable");
    expect(observations(failed, "eval/activationProbeCount", "source", "skill:broken")).toEqual([seen(0)]);
  });

  test("name the real file of a probe declared in tests.yaml", async () => {
    const set = await facts({
      ".skillset/skills/solo/SKILL.md": skill("solo", "Body."),
      ".skillset/tests.yaml":
        "smoke:\n  activation:\n    - name: does it\n      prompt: Do it.\n      expect:\n        skill: solo\n  checks:\n    projection: true\n",
    });
    expect(find(set, "eval/activationProbeCount", "source", "skill:solo").map(({ observation, sources }) => [observation, sources]))
      .toEqual([[seen(1), [".skillset/tests.yaml"]]]);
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
    expect(set.references.edges.find(({ chain, owner }) => chain.length === 2 && owner.endsWith(":f"))).toMatchObject({
      chain: [".skillset/plugins/demo/skills/f/SKILL.md", `${shared}/partials/holds.md`],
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
      kind: "resource",
      owner: "skill:declares",
      specifier: "shared:references/guide.md",
      to: { path: ".skillset/shared/references/guide.md" },
    }]);
  });

  // The lock hashes everything a render reads. A content plan that reads a shared
  // file without the recorder would leave its unit out of every reader query.
  test("name every file the lock says each unit reads", async () => {
    const note = "{{> note}}";
    const graph = await loadBuildGraph(await fixture({
      ...plugin("demo", {
        "README.md": "# Demo\n\n{{> plugin:local}}\n",
        "_claude/output-styles/native.md": `---\nname: native\n---\n\n${note}\n`,
        "hooks/hooks.json": JSON.stringify({
          hooks: { Stop: [{ hooks: [{ command: 'node "@{{shared:scripts/hook.js}}"', type: "command" }] }] },
        }),
        "scripts/run.sh": "cat @{{shared:references/script.md}}\n",
        "shared/partials/local.md": "Local.\n",
        "shared/references/guide.md": `${note}\n`,
        "skills/review/SKILL.md": skill("review", note),
        "subagents/helper.md": "---\nname: helper\ndescription: Helps.\n---\n\n{{> plugin:local}}\n",
      }),
      ".skillset/_claude/output-styles/native.md": `---\nname: native\n---\n\n${note}\n`,
      ".skillset/_claude/output-styles/plain.txt": `${note}\n`,
      ".skillset/rules/src/one.md": `${note}\n`,
      ".skillset/shared/partials/note.md": "Note.\n",
      ".skillset/shared/references/script.md": "Script.\n",
      ".skillset/shared/scripts/hook.js": "0;\n",
      ".skillset/skills/solo/SKILL.md": skill("solo", note),
      ".skillset/skills/solo/agents/openai.yaml": `# ${note}\ninterface:\n  display_name: Solo\n`,
      ".skillset/subagents/reviewer.md":
        `---\nname: reviewer\ndescription: Reviews.\ninitialPrompt: "Read @{{shared:references/script.md}}."\n---\n\n${note}\n`,
      "src/index.ts": "export {};\n",
    }));
    const set = await collectLintFacts(graph);
    expect(set.references.unavailable).toBeUndefined();

    const locked = new Set<string>();
    const kinds = new Set<string>();
    for (const { entry, sourcePath } of collectLockItems(await renderBuildGraph(graph))) {
      const unit = entry.kind === "plugin"
        ? "plugin:demo"
        // A composed AGENTS.md names the rules directory; this fixture has one rule.
        : set.units.find(({ kind, path }) =>
            path === sourcePath || (kind === "rule" && path.startsWith(`${sourcePath}/`))
          )?.id ?? sourcePath;
      for (const file of entry.preprocessDependencies ?? []) {
        locked.add(`${unit} ${file}`);
        kinds.add(entry.kind ?? "");
      }
    }
    expect([...kinds].toSorted())
      .toEqual(["island", "plugin", "plugin-skill", "project-agent", "rule", "standalone-skill"]);
    const recorded = set.references.edges.flatMap(({ kind, owner, to }) =>
      kind !== "resource" && "path" in to ? [`${owner} ${to.path}`] : []
    );
    expect([...new Set(recorded)].toSorted()).toEqual([...locked].toSorted());
    // A file the plugin ships from its shared directory is one hop away.
    expect(directReaders(set.references, ".skillset/plugins/demo/shared/partials/local.md")).toEqual(seen(["plugin:demo"]));
    expect(set.references.edges.filter(({ owner, specifier }) => owner === "plugin:demo" && specifier === "note")
      .map(({ chain }) => chain)).toEqual([
        [".skillset/plugins/demo/skillset.yaml", ".skillset/plugins/demo/shared/references/guide.md"],
      ]);
  });

  test("place a token by the lines the compiler reads, or not at all", async () => {
    const set = await facts({
      ".skillset/shared/partials/note.md": "Note.\n",
      ".skillset/shared/references/guide.md": "Guide.\n",
      ".skillset/skills/solo/SKILL.md": skill("solo", "One.\n\n{{>\n  note }}").replaceAll("\n", "\r\n"),
      ".skillset/subagents/reviewer.md":
        '---\nname: reviewer\ndescription: Reviews.\ninitialPrompt: "@{{shared:references/guide.md}}"\n---\n\n@{{shared:references/guide.md}}\n\n{{> note}}\n',
    });
    const positions = (owner: string) =>
      set.references.edges.filter((edge) => edge.owner === owner).map(({ position, specifier }) => [specifier, position]);
    expect(positions("skill:solo")).toEqual([["note", { column: 1, line: 8 }]]);
    // The prompt and the body both hold the link, so neither place is certain.
    expect(positions("agent:reviewer").toSorted()).toEqual([
      ["note", { column: 1, line: 9 }],
      ["shared:references/guide.md", undefined],
    ]);
  });

  test("place every repeated link in a plugin script, and none in a repeating hook command", async () => {
    const link = "@{{plugin:references/guide.md}}";
    const set = await facts(plugin("demo", {
      "hooks/hooks.json": JSON.stringify({
        hooks: { Stop: [{ hooks: [{ command: `cat "${link}" "${link}"`, type: "command" }] }] },
      }),
      "scripts/run.sh": `#!/bin/sh\ncat "${link}"\necho again\ncat "${link}"\n`,
      "shared/references/guide.md": "Guide.\n",
      "skills/review/SKILL.md": skill("review", "Body."),
    }));
    const positions = (file: string) =>
      set.references.edges.filter(({ chain }) => chain.at(-1)?.endsWith(file)).map(({ position }) => position);
    expect(positions("scripts/run.sh")).toEqual([{ column: 6, line: 2 }, { column: 6, line: 4 }]);
    expect(positions("hooks/hooks.json")).toEqual([undefined]);
  });

  test("record a reference that closes a cycle as unresolved", async () => {
    const set = await facts({
      ".skillset/shared/partials/a.md": "{{> b}}\n",
      ".skillset/shared/partials/b.md": "{{> a}}\n",
      ".skillset/skills/solo/SKILL.md": skill("solo", "{{> a}}"),
    });
    expect(set.references.edges.map(({ chain, to }) => [chain.length, "path" in to]).toSorted())
      .toEqual([[1, true], [2, true], [3, false]]);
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
