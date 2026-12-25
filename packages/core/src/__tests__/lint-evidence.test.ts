import { describe, expect, test } from "bun:test";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { widenedAccess } from "@skillset/lint";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { accessOf } from "../lint-access";
import { observeWorkspace } from "../lint-facts";
import { collectLosses } from "../lint-losses";
import { lintWorkspace } from "../lint-operation";
import { loadLintPolicy } from "../lint-policy-files";
import { loadBuildGraph } from "../resolver";
import { targetNames } from "../targets";

const REPO = join(import.meta.dir, "../../../..");

async function access(files: Record<string, string>) {
  const root = await createTestFixtureRoot("lint-evidence-");
  for (const [path, content] of Object.entries({ "skillset.yaml": `compile:\n  targets: ${JSON.stringify(targetNames())}\n`, ...files })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const graph = await loadBuildGraph(root);
  const result = accessOf(graph, await observeWorkspace(graph));
  if (result.state !== "observed") throw new Error(result.reason);
  return result.value;
}

/** What each target gains when one unit's frontmatter changes. */
async function gains(path: string, id: string, before: string, after: string) {
  const at = (extra: string) => access({ [path]: `---\nname: x\ndescription: Use x.\n${extra}---\n\nBody.\n` });
  const [then, now] = [(await at(before)).get(id), (await at(after)).get(id)];
  if (then === undefined || now === undefined) throw new Error(`no access for ${id}`);
  return Object.fromEntries([...now].flatMap(([target, value]) => {
    const earlier = then.get(target);
    const widened = earlier === undefined ? ["new"] : widenedAccess(earlier, value);
    return widened.length === 0 ? [] : [[target, widened]];
  }));
}

const skill = (before: string, after: string) => gains(".skillset/skills/x/SKILL.md", "skill:x", before, after);
const agent = (before: string, after: string) => gains(".skillset/subagents/x.md", "agent:x", before, after);

describe("access", () => {
  test("a skill that only a person could start, and an agent now can", async () => {
    const manual = "implicit_invocation: false\n";
    expect(await skill(manual, "")).toEqual(
      Object.fromEntries(targetNames().map((name) => [name, ["no longer waits for a person to invoke it"]]))
    );
    expect(await skill("", manual)).toEqual({});
  });

  test("a skill's tools count where they grant something", async () => {
    expect(await skill("tools:\n  read: true\n", "tools:\n  read: true\n  write: true\n")).toHaveProperty("claude");
    expect(await skill("tools:\n  mcp: false\n", "")).toEqual({ claude: ["no longer denies mcp__*"] });
    expect(await skill("tools:\n  read: true\n", "tools:\n  read: true\n")).toEqual({});
  });

  test("an agent's Claude tools and permission mode", async () => {
    const claude = (lines: string) => `claude:\n${lines}`;
    expect(await agent(claude("  tools: Read, Grep\n"), claude("  tools: Read, Grep, Bash\n"))).toEqual({ claude: ["now allows Bash"] });
    // Without a list, an agent inherits every tool.
    expect(await agent(claude("  tools: Read\n"), "")).toEqual({ claude: ["now allows everything"] });
    expect(await agent("", claude("  permissionMode: bypassPermissions\n"))).toEqual({
      claude: ["no longer asks before edits", "no longer asks before commands", "no longer has its calls approved or checked"],
    });
    expect(await agent(claude("  permissionMode: plan\n"), "")).toEqual({ claude: ["no longer runs in plan mode"] });
    expect(await agent(claude("  disallowedTools: Bash(rm *)\n"), "")).toEqual({ claude: ["no longer denies Bash"] });
    // Memory brings tools that also work outside its directory.
    expect(await agent(claude("  tools: Read\n"), claude("  tools: Read\n  memory: project\n"))).toEqual({ claude: ["now allows Write, Edit"] });
    expect(await agent(
      claude("  tools: Read\n  disallowedTools: Write, Edit\n"),
      claude("  tools: Read\n  disallowedTools: Write, Edit\n  memory: project\n")
    )).toEqual({});
    // A list leaves out the denied tools too, unless it names one.
    expect(await agent(claude("  disallowedTools: Write, Edit\n"), claude("  tools: Read\n"))).toEqual({});
    expect(await agent(claude("  disallowedTools: Write, Edit\n"), claude("  tools: Read, Write\n"))).toEqual({ claude: ["no longer denies Write"] });
    // A denial can take one tool out of a granted server, or take out the whole server.
    const server = "  tools: Read, mcp__github__*\n";
    const denied = "  disallowedTools: mcp__github__delete_repo\n";
    expect(await agent(claude(server + denied), claude(server))).toEqual({ claude: ["no longer denies mcp__github__delete_repo"] });
    expect(await agent(claude(denied), claude(server + denied))).toEqual({});
    expect(await agent(claude("  tools: Read\n"), claude("  tools: Read, mcp__github__get\n  disallowedTools: mcp__github\n"))).toEqual({});
    expect(await agent("", claude("  color: blue\n"))).toEqual({});
  });

  test("an agent's Codex sandbox and Cursor read-only flag", async () => {
    const codex = (mode: string) => `codex:\n  sandbox_mode: ${mode}\n`;
    expect(await agent(codex("read-only"), codex("workspace-write"))).toEqual({ codex: ["no longer limited to reading"] });
    expect(await agent("", codex("danger-full-access"))).toEqual({ codex: ["now allows everything"] });
    const network = `${codex("workspace-write")}  sandbox_workspace_write:\n    network_access: true\n    writable_roots: [/srv]\n`;
    expect(await agent(codex("workspace-write"), network)).toEqual({
      codex: ["now allows network access for commands, writing in /srv"],
    });
    expect(await agent(codex("danger-full-access"), network)).toEqual({});
    expect(await agent(network, network.replace("/srv", "/srv/app/"))).toEqual({});
    expect(await agent(network, network.replace("/srv", "/srv(prod)"))).toEqual({ codex: ["now allows writing in /srv(prod)"] });
    expect(await agent(network.replace("/srv", "."), network.replace("/srv", "., ~/.ssh"))).toEqual({ codex: ["now allows writing in ~/.ssh"] });
    expect(await agent(network, "")).toEqual({ codex: ["no longer kept from writing outside the workspace"] });
    expect(await agent("cursor:\n  readonly: true\n", "")).toEqual({ cursor: ["no longer limited to reading"] });
  });
});

describe("losses", () => {
  const losses = async (fixture: string) => {
    const graph = await loadBuildGraph(join(REPO, "fixtures", fixture));
    const result = await collectLosses(graph, await observeWorkspace(graph));
    if (result.state !== "observed") throw new Error(result.reason);
    return result.value;
  };

  test("a fixture that asks for more than its targets have names each gap", async () => {
    const found = await losses("authoring-model");
    const hooks = found.filter(({ featureId }) => featureId === "adaptive-hooks");
    expect(hooks.map(({ ruleId, target }) => [ruleId, target]).toSorted()).toEqual([
      ["workspace/output-degraded", "codex"],
      ["workspace/output-degraded", "cursor"],
    ]);
    expect(found.some(({ ruleId }) => ruleId === "workspace/output-unsupported")).toBe(true);
    expect(found.every(({ reason }) => reason.length > 0)).toBe(true);
  });

  test("a target that the workspace doesn't build loses nothing", async () => {
    const root = await createTestFixtureRoot("lint-evidence-");
    await cp(join(REPO, "fixtures/authoring-model"), root, { recursive: true });
    const config = join(root, "skillset.yaml");
    await writeFile(config, (await readFile(config, "utf8")).replace(/^(codex|cursor): true$/gmu, "$1: false"));
    const graph = await loadBuildGraph(root);
    expect(targetNames().filter((name) => graph.root.targets[name].enabled)).toEqual(["claude"]);
    const result = await collectLosses(graph, await observeWorkspace(graph));
    if (result.state !== "observed") throw new Error(result.reason);
    expect(result.value.flatMap(({ target }) => target ?? []).filter((target) => target !== "claude")).toEqual([]);
  });

  test("a skill that opts in to a target the workspace turns off can lose something there", async () => {
    const root = await createTestFixtureRoot("lint-evidence-");
    await mkdir(join(root, ".skillset/skills/x"), { recursive: true });
    await writeFile(join(root, "skillset.yaml"), "compile:\n  targets: [claude]\n");
    await writeFile(join(root, ".skillset/skills/x/SKILL.md"), "---\nname: x\ndescription: Use x.\ncodex: true\ntools:\n  mcp: false\n---\n\nBody.\n");
    const graph = await loadBuildGraph(root);
    expect(await collectLosses(graph, await observeWorkspace(graph))).toMatchObject({
      value: [{ ruleId: "workspace/output-unproven", target: "codex", unit: "skill:x" }],
    });
  });

  test("a lock that a skill ships as an example is not read as this workspace's", async () => {
    const root = await createTestFixtureRoot("lint-evidence-");
    await mkdir(join(root, ".skillset/skills/x/examples"), { recursive: true });
    await writeFile(join(root, "skillset.yaml"), "compile:\n  targets: [claude, codex]\n");
    await writeFile(join(root, ".skillset/skills/x/SKILL.md"), "---\nname: x\ndescription: Use x.\ntools:\n  mcp: false\n---\n\nBody.\n");
    await writeFile(join(root, ".skillset/skills/x/examples/skillset.lock"), JSON.stringify({ items: [], schemaVersion: 99 }));
    const graph = await loadBuildGraph(root);
    expect(await collectLosses(graph, await observeWorkspace(graph))).toMatchObject({
      value: [{ ruleId: "workspace/output-unproven", target: "codex", unit: "skill:x" }],
    });
  });

  test("a tool policy that Codex and Cursor only record is unproven there", async () => {
    const root = await createTestFixtureRoot("lint-evidence-");
    await mkdir(join(root, ".skillset/skills/x"), { recursive: true });
    await writeFile(join(root, "skillset.yaml"), `compile:\n  targets: ${JSON.stringify(targetNames())}\n`);
    await writeFile(join(root, ".skillset/skills/x/SKILL.md"), "---\nname: x\ndescription: Use x.\ntools:\n  mcp: false\n---\n\nBody.\n");
    await writeFile(join(root, "skillset.lint.yaml"), "version: 1\nextends: [portable]\n");
    const graph = await loadBuildGraph(root);
    const policy = await loadLintPolicy(root);
    if (policy === undefined) throw new Error("expected a policy");
    const report = await lintWorkspace(graph, { policy });
    expect(report.status).toBe("passed");
    const unproven = { owners: ["skill:x"], ruleId: "workspace/output-unproven", severity: "warning" };
    expect(report.findings).toMatchObject([{ ...unproven, targets: ["codex"] }, { ...unproven, targets: ["cursor"] }]);
    // The same workspace says nothing about it by default.
    expect((await lintWorkspace(graph)).findings).toEqual([]);
  });
});
