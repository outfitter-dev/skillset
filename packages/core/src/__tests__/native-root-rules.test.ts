import { describe, expect, it } from "bun:test";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildSkillset, buildSkillsetResult, diffSkillsetResult, verifySkillset } from "@skillset/core";
import { createOperationalPathContext, resolveOperationalPath } from "../operational-cache";
import { checkAdapterConformance } from "../adapter-conformance";
import { loadBuildGraph } from "../resolver";
import { parseYamlRecord } from "../yaml";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

const authored = "# Repository guidance\r\n\r\nPreserve this prose and its bytes.\r\n";
const config = "# Authored config\nskillset:\n  name: native-rules\ncompile:\n  targets: [claude, codex]\n";

async function fixture(explicit = false): Promise<string> {
  const root = await createTestFixtureRoot("skillset-native-rules-");
  await mkdir(join(root, ".skillset/rules/src"), { recursive: true });
  await writeFile(join(root, "skillset.yaml"), config + (explicit ? "workspace:\n  nativeAgents: true\n" : ""));
  await writeFile(join(root, "AGENTS.md"), authored);
  await writeFile(join(root, ".skillset/rules/src/testing.md"), "# Tests\n\nCover behavior.\n");
  return root;
}

describe("native root rule source", () => {
  it("warns when a Codex override shadows authored root guidance", async () => {
    const root = await fixture(true);
    const override = "# Local override\n";
    await writeFile(join(root, "AGENTS.override.md"), override);
    for (const result of [await diffSkillsetResult(root), await buildSkillsetResult(root)]) {
      expect(result.ok).toBe(true);
      expect(result.diagnostics).toContainEqual(expect.objectContaining({
        code: "codex-agents-override-shadow", severity: "warning", target: "codex",
        outputPath: "AGENTS.md", message: expect.stringContaining("AGENTS.override.md shadows authored AGENTS.md"),
      }));
    }
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
    expect(await readFile(join(root, "AGENTS.override.md"), "utf8")).toBe(override);
  });

  it("does not report a native-root override for other targets or absent native guidance", async () => {
    const other = await fixture(true);
    await writeFile(join(other, "skillset.yaml"), "workspace:\n  nativeAgents: true\ncompile:\n  targets: [claude]\n");
    await writeFile(join(other, "AGENTS.override.md"), "# Override\n");
    expect((await diffSkillsetResult(other)).diagnostics.map((item) => item.code)).not.toContain("codex-agents-override-shadow");
    const plain = await fixture();
    await rm(join(plain, "AGENTS.md"));
    await writeFile(join(plain, "AGENTS.override.md"), "# Override\n");
    expect((await diffSkillsetResult(plain)).diagnostics.map((item) => item.code)).not.toContain("codex-agents-override-shadow");
  });
  it("rebuilds a declared native workspace through a symlinked root spelling", async () => {
    const root = await fixture(true);
    await buildSkillset(root);
    const alias = `${root}-alias`;
    await symlink(root, alias, "dir");
    try {
      await writeFile(join(root, ".skillset/rules/src/testing.md"), "# Tests\n\nCover behavior and edges.\n");
      const result = await buildSkillsetResult(alias);
      expect(result.ok).toBe(true);
      expect(await readFile(join(root, "src/AGENTS.md"), "utf8")).toContain("Cover behavior and edges");
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
      expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(`${config}workspace:\n  nativeAgents: true\n`);
    } finally {
      await rm(alias);
    }
  });

  it("keeps authored configuration unchanged during a named output repair", async () => {
    const root = await fixture();
    await buildSkillset(root);
    await writeFile(join(root, "skillset.yaml"), config);
    await rm(join(root, "src/AGENTS.md"));
    const result = await buildSkillsetResult(root, { repair: { paths: ["src/AGENTS.md"] } });
    expect(result.ok).toBe(true);
    expect(await readFile(join(root, "src/AGENTS.md"), "utf8")).toContain("Cover behavior");
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
  });

  it("keeps authored configuration unchanged during a build scoped away from repo output", async () => {
    const root = await fixture();
    const result = await buildSkillsetResult(root, { scopes: ["project"] });
    expect(result.ok).toBe(true);
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
    const repo = await buildSkillsetResult(root, { scopes: ["repo"] });
    expect(repo.ok).toBe(true);
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toContain("nativeAgents: true");
  });

  it("points a duplicate Claude placement at the authored root file", async () => {
    const root = await fixture(true);
    await writeFile(join(root, "CLAUDE.md"), "# Stray\n");
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    const duplicate = result.diagnostics.find((diagnostic) => diagnostic.code === "claude-instructions-duplicate-root");
    expect(duplicate?.message).toContain("into the authored root AGENTS.md");
    expect(duplicate?.message).not.toContain("RULES.md");
  });

  it("builds declared native guidance through a workspace directory alias", async () => {
    const root = await fixture(true);
    const aliases = await createTestFixtureRoot("native-workspace-alias-");
    const alias = join(aliases, "workspace");
    await symlink(root, alias, "junction");
    await buildSkillset(alias);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
    expect((await verifySkillset(alias)).failures).toEqual([]);
  });

  it("keeps native source bytes while deriving Claude and scoped guidance", async () => {
    const root = await fixture(true);
    const graph = await loadBuildGraph(root);
    expect(graph.rules.find((rule) => rule.rootFrontPage)?.sourcePath).toBe(join(root, "AGENTS.md"));
    const files = await buildSkillset(root);
    expect(files.map((file) => file.path)).not.toContain("AGENTS.md");
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
    expect(await readFile(join(root, ".claude/CLAUDE.md"), "utf8")).toContain("Preserve this prose");
    expect(await readFile(join(root, "src/AGENTS.md"), "utf8")).toContain("Cover behavior");
    const lock = JSON.parse(await readFile(join(root, "skillset.lock"), "utf8"));
    expect(lock.items.flatMap((item: { files: string[] }) => item.files)).not.toContain("AGENTS.md");
    expect((await verifySkillset(root)).failures).toEqual([]);
  });

  it("preserves literal leading Markdown separators in Claude projections", async () => {
    for (const prose of ["---\n\nFollow the project guide.\n", "---\n[invalid yaml\n---\nGuidance.\n"]) {
      const root = await fixture();
      await writeFile(join(root, "AGENTS.md"), prose);
      await buildSkillset(root);
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(prose);
      expect(await readFile(join(root, ".claude/CLAUDE.md"), "utf8")).toContain(prose.trimEnd());
      expect((await verifySkillset(root)).failures).toEqual([]);
    }
  });

  it("permits unhashed v4 migration without discarding managed root claims", async () => {
    for (const managed of [false, true]) {
      const root = await fixture();
      if (managed) {
        await rm(join(root, "AGENTS.md"));
        await writeFile(join(root, ".skillset/RULES.md"), "# Managed guidance\n");
      }
      await buildSkillset(root);
      const path = join(root, "skillset.lock");
      const lock = JSON.parse(await readFile(path, "utf8"));
      lock.schemaVersion = 4;
      delete lock.headerHash;
      for (const item of lock.items) delete item.provenanceHash;
      await writeFile(path, JSON.stringify(lock));
      const graph = await loadBuildGraph(root);
      expect(graph.nativeRootRuleSource !== undefined).toBe(!managed);
      await buildSkillset(root);
      expect(JSON.parse(await readFile(path, "utf8")).schemaVersion).toBe(5);
      expect((await verifySkillset(root)).failures).toEqual([]);
    }
  });

  it("rejects invalid v4 hashes and missing v5 provenance during native discovery", async () => {
    for (const version of [4, 5]) {
      const root = await fixture();
      await buildSkillset(root);
      const path = join(root, "skillset.lock");
      const lock = JSON.parse(await readFile(path, "utf8"));
      lock.schemaVersion = version;
      delete lock.headerHash;
      if (version === 4) lock.provenanceHash = `sha256:${"0".repeat(64)}`;
      await writeFile(path, JSON.stringify(lock));
      await expect(loadBuildGraph(root)).rejects.toThrow(version === 4 ? "invalid provenanceHash" : "requires headerHash");
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
    }
  });

  it("previews discovery without writes, persists it on build, and repeats cleanly", async () => {
    const root = await fixture();
    const preview = await diffSkillsetResult(root);
    expect(preview.ok).toBe(true);
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
    await buildSkillset(root);
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toContain("nativeAgents: true");
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
    expect((await verifySkillset(root)).failures).toEqual([]);
    await buildSkillset(root);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
  });

  it("does not promote orphaned generated guidance to authored source", async () => {
    const root = await fixture();
    const generated = "<!-- Generated by skillset@0.1.0 from .skillset/rules. Do not edit directly. -->\n\n# Old generated guidance\n";
    await writeFile(join(root, "AGENTS.md"), generated);
    await expect(buildSkillset(root)).rejects.toThrow("generated marker but no matching ownership");
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(generated);
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
  });

  it("materializes an aliased workspace without changing the anchor or another alias", async () => {
    const root = await fixture();
    const path = join(root, "skillset.yaml");
    const aliased = "skillset: &defaults {}\nworkspace: *defaults\ncompile: *defaults\n";
    await writeFile(path, aliased);
    expect((await diffSkillsetResult(root)).ok).toBe(true);
    expect(await readFile(path, "utf8")).toBe(aliased);
    await buildSkillset(root);
    const applied = await readFile(path, "utf8");
    expect(applied).toContain("skillset: &defaults {}");
    expect(applied).toContain("workspace:\n  nativeAgents: true");
    expect(applied).toContain("compile: *defaults");
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
  });

  it.each([
    "compile: &options {} # Compile defaults\nskillset: *options\nworkspace: *options\n",
    "workspace: &options {} # Compile defaults\ncompile: *options # Preserve alias note\n",
    "compile: # Compile defaults\n  targets: [claude]\n  instruction_front_page: repo-root\n",
  ])("preserves workspace configuration semantics when recording the source choice (%p)", async (input) => {
    const root = await fixture();
    const path = join(root, "skillset.yaml");
    const before = parseYamlRecord(input, path);
    await writeFile(path, input);
    await buildSkillset(root);
    const rewritten = await readFile(path, "utf8");
    expect(rewritten).toContain("# Compile defaults");
    if (input.includes("# Preserve alias note")) expect(rewritten).toContain("# Preserve alias note");
    expect(parseYamlRecord(rewritten, path)).toEqual({
      ...before,
      workspace: { nativeAgents: true },
    });
    expect((await verifySkillset(root)).failures).toEqual([]);
    await buildSkillset(root);
    expect(await readFile(path, "utf8")).toBe(rewritten);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
  });

  it("rejects competing front-page and unscoped rule sources", async () => {
    const root = await fixture(true);
    await writeFile(join(root, ".skillset/RULES.md"), "# Competing source\n");
    await expect(loadBuildGraph(root)).rejects.toThrow("RULES.md");
    const scoped = await fixture(true);
    await writeFile(join(scoped, ".skillset/rules/testing.md"), "# Root rule\n");
    await expect(loadBuildGraph(scoped)).rejects.toThrow("AGENTS.md");
  });

  it("leaves config and authored root untouched when another output collides", async () => {
    const root = await fixture();
    await mkdir(join(root, ".claude"));
    await writeFile(join(root, ".claude/CLAUDE.md"), "# Other authored guidance\n");
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(false);
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
  });

  it("does not turn an edited managed root into authored source", async () => {
    const root = await fixture();
    await rm(join(root, "AGENTS.md"));
    await writeFile(join(root, ".skillset/RULES.md"), "# Managed front page\n");
    await buildSkillset(root);
    await writeFile(join(root, "AGENTS.md"), "# Hand edit\n");
    const graph = await loadBuildGraph(root);
    expect(graph.root.workspace.nativeAgents).toBeUndefined();
    expect((await diffSkillsetResult(root)).data.changed).toContain("AGENTS.md");
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
  });

  it("records native-only consumers without claiming authored output", async () => {
    const root = await fixture();
    await rm(join(root, ".skillset/rules"), { recursive: true });
    await writeFile(join(root, "skillset.yaml"), "compile:\n  targets: [codex]\n");
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    expect(result.data.map((file) => file.path)).not.toContain("AGENTS.md");
    const outcome = result.renderResults.find((item) => item.standardProfile === "agent-instructions" && item.sourceUnit === "rule:RULES");
    expect(outcome?.status).toBe("externally_managed");
    expect(outcome?.outputs ?? []).toEqual([]);
    const lock = JSON.parse(await readFile(join(root, "skillset.lock"), "utf8"));
    expect(lock.items).toEqual([]);
    expect(lock.renderResults).toContainEqual(expect.objectContaining({ status: "externally_managed", sourcePath: "AGENTS.md" }));
    expect((await verifySkillset(root)).failures).toEqual([]);
    if (outcome === undefined) throw new Error("missing native root outcome");
    const cases = [{ featureId: "project-instructions", standardProfile: "agent-instructions" as const }];
    expect(checkAdapterConformance([outcome], cases).ok).toBe(true);
    for (const invalid of [
      { ...outcome, sourcePath: "other.md" },
      { ...outcome, sourceUnit: "rule:other" },
      { ...outcome, outputs: [{ path: "AGENTS.md" }] },
      { ...outcome, diagnostics: [] },
    ]) expect(checkAdapterConformance([invalid], cases).ok).toBe(false);
  });

  it("fails closed for missing declared source, symlinks, and corrupt ownership evidence", async () => {
    const missing = await fixture(true);
    await rm(join(missing, "AGENTS.md"));
    await expect(loadBuildGraph(missing)).rejects.toThrow("requires authored root AGENTS.md");
    const linked = await fixture();
    await rm(join(linked, "AGENTS.md"));
    await writeFile(join(linked, "other.md"), authored);
    await symlink("other.md", join(linked, "AGENTS.md"));
    await expect(loadBuildGraph(linked)).rejects.toThrow("regular file");
    const corrupt = await fixture();
    await writeFile(join(corrupt, "skillset.lock"), "{invalid");
    await expect(loadBuildGraph(corrupt)).rejects.toThrow();
    expect(await readFile(join(corrupt, "skillset.yaml"), "utf8")).toBe(config);
  });

  it("keeps native macros literal and rebuilds projections when authored prose changes", async () => {
    const root = await fixture();
    const literal = "# Guidance\n\n{{not_a_skillset_macro}}\n";
    await writeFile(join(root, "AGENTS.md"), literal);
    await buildSkillset(root);
    expect(await readFile(join(root, ".claude/CLAUDE.md"), "utf8")).toContain("{{not_a_skillset_macro}}");
    await writeFile(join(root, "AGENTS.md"), literal + "New guidance.\n");
    const diff = await diffSkillsetResult(root);
    expect(diff.data.changed).toContain(".claude/CLAUDE.md");
    await buildSkillset(root);
    expect(await readFile(join(root, ".claude/CLAUDE.md"), "utf8")).toContain("New guidance.");
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(literal + "New guidance.\n");
  });

  it("isolated output does not persist native selection into the live config", async () => {
    const root = await fixture();
    await buildSkillset(root, { isolated: true });
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
    expect(await Bun.file(resolveOperationalPath(createOperationalPathContext(root), ".skillset/cache/latest/.claude/CLAUDE.md")).exists()).toBe(true);
    expect(await Bun.file(join(root, ".claude/CLAUDE.md")).exists()).toBe(false);
  });

  it("rolls back native selection when an unscoped rule appears during staging or installation", async () => {
    for (const phase of ["beforeInitialInspection", "beforeWriteInstall"] as const) {
      const root = await fixture();
      const path = join(root, ".skillset/rules/late.md");
      await expect(buildSkillsetResult(root, {}, { transactionOptions: { testHooks: {
        [phase]: async () => { await writeFile(path, "# Concurrent root guidance\n"); },
      } } })).rejects.toThrow("read-only directory file set changed");
      expect(await readFile(path, "utf8")).toBe("# Concurrent root guidance\n");
      expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
      expect(await Bun.file(join(root, ".claude/CLAUDE.md")).exists()).toBe(false);
    }
  });

  it("preserves late ownership evidence and rejects changes to declared configuration", async () => {
    const root = await fixture();
    await expect(buildSkillsetResult(root, {}, { transactionOptions: { testHooks: {
      beforeInitialInspection: async () => { await writeFile(join(root, "skillset.lock"), "concurrent ownership evidence"); },
    } } })).rejects.toThrow();
    expect(await readFile(join(root, "skillset.lock"), "utf8")).toBe("concurrent ownership evidence");
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
    const declared = await fixture(true);
    const changed = config + "workspace:\n  nativeAgents: true\n# Concurrent edit\n";
    await expect(buildSkillsetResult(declared, {}, { transactionOptions: { testHooks: {
      beforeWriteInstall: async () => { await writeFile(join(declared, "skillset.yaml"), changed); },
    } } })).rejects.toThrow("read-only input changed");
    expect(await readFile(join(declared, "skillset.yaml"), "utf8")).toBe(changed);
    expect(await Bun.file(join(declared, ".claude/CLAUDE.md")).exists()).toBe(false);
  });

  it("preserves a configuration edit racing transaction staging", async () => {
    const root = await fixture();
    const changed = config + "# Concurrent author change\n";
    await expect(buildSkillsetResult(root, {}, { transactionOptions: { testHooks: {
      beforeInitialInspection: async () => {
        await writeFile(join(root, "skillset.yaml"), changed);
      },
    } } })).rejects.toThrow("preimage changed");
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(changed);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(authored);
    expect(await Bun.file(join(root, ".claude/CLAUDE.md")).exists()).toBe(false);
  });

  it("rolls back config and output if native prose changes during the transaction", async () => {
    const root = await fixture();
    const changed = "# Concurrent authored guidance\n";
    await expect(buildSkillsetResult(root, {}, { transactionOptions: { testHooks: {
      beforeWriteInstall: async () => {
        await writeFile(join(root, "AGENTS.md"), changed);
      },
    } } })).rejects.toThrow("read-only input changed");
    expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(changed);
    expect(await Bun.file(join(root, ".claude/CLAUDE.md")).exists()).toBe(false);
  });

});
