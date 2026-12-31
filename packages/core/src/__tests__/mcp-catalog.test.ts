import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { symlink } from "node:fs/promises";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import {
  buildSkillsetResult,
  diffSkillsetResult,
  verifySkillsetResult,
} from "../build";
import { parseCurrentGeneratedLock } from "../generated-lock";
import { explainLint } from "../lint-explain";
import { lintWorkspace } from "../lint-operation";
import { withLockProvenance } from "../lock-provenance";
import { loadBuildGraph } from "../resolver";
import { parseMarkdown } from "../yaml";

const config = "skillset:\n  name: catalog-test\ncompile:\n  targets: []\n";
const release = { commit: "a".repeat(40), version: "2.3.4" };
const withMcp = `${config}  mcp: ${JSON.stringify(release)}\n`;
const source = ".skillset/skills/(docs)/review";
const primary =
  "---\nname: review\ndescription: Review the patch.\nclaude:\n  model: sonnet\n---\n\nRead @{{shared:references/check.md}}.\n";
const manifestPath = "mcp/workspace/manifest.json";
const hash = (data: Uint8Array) =>
  `sha256:${createHash("sha256").update(data).digest("hex")}`;
const fixture = async (yaml = withMcp) => {
  const root = await createTestFixtureRoot("mcp-catalog-");
  const files: Record<string, string | Uint8Array> = {
    ".skillset/plugins/kit/skills/demo/SKILL.md":
      "---\nname: demo\ndescription: Demonstrate.\n---\n",
    ".skillset/plugins/kit/skillset.yaml":
      "skillset:\n  name: kit\n  description: Kit.\n",
    ".skillset/shared/references/check.md": "Checklist\n",
    [`${source}/SKILL.md`]: primary,
    [`${source}/scripts/review.sh`]: "#!/bin/sh\necho reviewing\n",
    [`${source}/tests/café #1%.txt`]: "é\n",
    [`${source}/references/SKILL.md`]: "Supporting note\n",
    [`${source}/attachment.bin`]: Uint8Array.of(0, 1, 255),
    ".skillset/skills/_drafts/later/SKILL.md":
      "---\nname: later\ndescription: Draft.\n---\n",
    "skillset.yaml": yaml,
  };
  await Promise.all(
    Object.entries(files).map(([file, content]) =>
      Bun.write(path.join(root, file), content)
    )
  );
  return root;
};

describe("managed MCP release output", () => {
  test("renders deterministic portable bytes with exactly the same resource digests in the lock", async () => {
    const roots = await Promise.all([fixture(), fixture()]);
    const catalogs = await Promise.all(
      roots.map(async (root) => {
        const built = await buildSkillsetResult(root);
        expect(built.ok).toBe(true);
        const read = (file: string) => Bun.file(path.join(root, file));
        const manifest = await read(manifestPath).json();
        expect(manifest).toMatchObject({ ...release, schemaVersion: 1 });
        expect(manifest.skills).toHaveLength(1);
        const [skill] = manifest.skills;
        expect(skill.uri).toBe("skill://skills/(docs)/review/SKILL.md");
        const directory = "mcp/workspace/skills/(docs)/review";
        const rendered = await read(`${directory}/SKILL.md`).text();
        expect(skill.frontmatter).toEqual(
          parseMarkdown(rendered, "review").frontmatter
        );
        expect(skill.frontmatter).not.toHaveProperty("claude");
        expect(skill.frontmatter).not.toHaveProperty("skillset");
        expect(rendered).toContain("@references/check.md");
        const lock = await read("mcp/workspace/skillset.lock").json();
        const item = lock.items.find(
          (candidate: { kind: string }) => candidate.kind === "mcp-skill"
        );
        const resources = await Promise.all(
          skill.resources.map(
            async (resource: { uri: string; digest: string; size: number }) => {
              const file = decodeURIComponent(
                resource.uri.slice("skill://".length)
              );
              const bytes = await read(`mcp/workspace/${file}`).bytes();
              expect(resource.digest).toBe(hash(bytes));
              expect(item.resourceDigests[file]).toBe(resource.digest);
              expect(resource.size).toBe(bytes.byteLength);
              return resource.uri;
            }
          )
        );
        expect(resources).toEqual(
          [
            "SKILL.md",
            "attachment.bin",
            "references/SKILL.md",
            "references/check.md",
            "scripts/review.sh",
            "tests/caf%C3%A9%20%231%25.txt",
          ].map((file) => `skill://skills/(docs)/review/${file}`)
        );
        expect(await read(`${directory}/attachment.bin`).bytes()).toEqual(
          Uint8Array.of(0, 1, 255)
        );
        const plugin = await read("mcp/plugins/kit/manifest.json").json();
        expect(plugin.skills.map(({ uri }: { uri: string }) => uri)).toEqual([
          "skill://skills/demo/SKILL.md",
        ]);
        const after = await buildSkillsetResult(root);
        expect(after.ok).toBe(true);
        expect(after.writes.paths).toEqual([]);
        const verified = await verifySkillsetResult(root);
        expect(verified.ok).toBe(true);
        return built.data
          .filter((file) => file.path.startsWith("mcp/"))
          .map((file) => [file.path, hash(file.content)]);
      })
    );
    expect(catalogs[0]).toEqual(catalogs[1]);
  });

  test("each catalog inherits the nearest authored license without mixing scopes", async () => {
    const root = await fixture();
    await Bun.write(
      path.join(root, ".skillset/LICENSE.txt"),
      "Workspace notice.\n"
    );
    await Bun.write(
      path.join(root, ".skillset/plugins/kit/LICENSE.txt"),
      "Plugin notice.\n"
    );
    const built = await buildSkillsetResult(root);
    expect(built.ok).toBe(true);
    const notice = (target: string) =>
      Bun.file(path.join(root, "mcp", target, "LICENSE.txt")).text();
    expect(await notice("workspace/skills/(docs)/review")).toBe(
      "Workspace notice.\n"
    );
    expect(await notice("plugins/kit/skills/demo")).toBe("Plugin notice.\n");
  });

  test("publishes a declared nested Agent Skill flat and keeps its bytes in the parent inventory", async () => {
    const root = await fixture();
    await Bun.write(
      path.join(root, source, "more/prepare/SKILL.md"),
      "---\nname: prepare\ndescription: Prepare the patch.\n---\n\nPrepare first.\n"
    );
    await Bun.write(
      path.join(root, source, "more/prepare/assets/list.txt"),
      "one\n"
    );
    await Bun.write(
      path.join(root, source, "samples/SKILL.md"),
      "---\ntitle: Example\n---\nOrdinary notes.\n"
    );
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    const { skills } = await Bun.file(path.join(root, manifestPath)).json();
    const prefix = "skill://skills/(docs)/review";
    expect(skills.map(({ uri }: { uri: string }) => uri)).toEqual([
      `${prefix}/SKILL.md`,
      `${prefix}/more/prepare/SKILL.md`,
    ]);
    const [parent, nested] = skills;
    expect(nested.frontmatter.name).toBe("prepare");
    expect(nested.resources).toHaveLength(2);
    expect(parent.resources).toEqual(expect.arrayContaining(nested.resources));
    expect(parent.resources).toContainEqual(
      expect.objectContaining({ uri: `${prefix}/samples/SKILL.md` })
    );
    expect(
      result.data.filter(
        ({ path: file }) =>
          file === "mcp/workspace/skills/(docs)/review/more/prepare/SKILL.md"
      )
    ).toHaveLength(1);
  });

  test("keeps authored sidecars, hidden files, archives and dist data without following links", async () => {
    const root = await fixture();
    const paths = [
      ".DS_Store",
      "dist/lib.zip",
      ".gitkeep",
      "agents/openai.yaml",
      "CHANGELOG.md",
    ];
    await Promise.all(
      paths.map((file) =>
        Bun.write(path.join(root, source, file), "authored\n")
      )
    );
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    const manifest = await Bun.file(path.join(root, manifestPath)).json();
    expect(
      manifest.skills[0].resources.map(({ uri }: { uri: string }) => uri)
    ).toEqual(
      expect.arrayContaining(
        paths.map((file) => `skill://skills/(docs)/review/${file}`)
      )
    );
    await symlink(
      path.join(root, "skillset.yaml"),
      path.join(root, source, "manifest-link")
    );
    await expect(buildSkillsetResult(root)).rejects.toMatchObject({
      code: "mcp-standard",
      path: expect.stringContaining("manifest-link"),
    });
    expect(
      await Bun.file(
        path.join(root, "mcp/workspace/skills/(docs)/review/manifest-link")
      ).exists()
    ).toBe(false);
  });

  test("writes isolated catalogs without touching the live tree", async () => {
    const root = await fixture();
    const isolated = await buildSkillsetResult(root, { isolated: true });
    expect(isolated.ok).toBe(true);
    expect(
      isolated.data.some(({ path: file }) => file.endsWith(`/${manifestPath}`))
    ).toBe(true);
    expect(await Bun.file(path.join(root, manifestPath)).exists()).toBe(false);
    const verified = await verifySkillsetResult(root, { isolated: true });
    expect(verified.ok).toBe(true);
  });

  test("requires each separately listed skill to contain its own Markdown references", async () => {
    const root = await fixture();
    await Bun.write(path.join(root, source, "guide.md"), "A guide.\n");
    await Bun.write(
      path.join(root, source, "more/prepare/SKILL.md"),
      "---\nname: prepare\ndescription: Prepare the patch.\n---\nRead [guide](../../guide.md).\n"
    );
    await expect(buildSkillsetResult(root)).rejects.toMatchObject({
      code: "skill-file-reference-escape",
      path: expect.stringContaining("more/prepare/SKILL.md"),
    });
    expect(await Bun.file(path.join(root, manifestPath)).exists()).toBe(false);
  });

  test("checks links expanded from shared references inside a nested skill", async () => {
    const root = await fixture();
    await Bun.write(
      path.join(root, source, "more/prepare/SKILL.md"),
      "---\nname: prepare\ndescription: Prepare the patch.\n---\nRead [guide](shared:references/check.md).\n"
    );
    await expect(buildSkillsetResult(root)).rejects.toMatchObject({
      code: "skill-file-reference-escape",
      path: expect.stringContaining("more/prepare/SKILL.md"),
    });
  });

  test("associates warnings with the source unit in explain and filtered lint", async () => {
    const root = await fixture();
    const graph = await loadBuildGraph(root);
    const explained = await explainLint(graph, `${source}/SKILL.md`);
    expect(explained.findings).toContainEqual(
      expect.objectContaining({ ruleId: "skill/mcp-consumer" })
    );
    const unrelated = await lintWorkspace(graph, {
      changes: {
        paths: {
          state: "observed",
          value: [{ kind: "modified", path: "README.md" }],
        },
        since: "HEAD",
      },
    });
    expect(
      unrelated.findings.some(({ ruleId }) => ruleId === "skill/mcp-consumer")
    ).toBe(false);
  });

  test("rejects a catalog filename containing a Unicode control that the server cannot address", async () => {
    const root = await fixture();
    await Bun.write(path.join(root, source, "notes\u0085.txt"), "notes");
    await expect(buildSkillsetResult(root)).rejects.toMatchObject({
      code: "mcp-standard",
    });
    expect(await Bun.file(path.join(root, manifestPath)).exists()).toBe(false);
  });

  test.skipIf(process.platform === "win32")(
    "rejects a plugin directory that would put its catalog on a reserved Windows device",
    async () => {
      const root = await fixture();
      const plugin = path.join(root, ".skillset/plugins/aux");
      await Bun.write(
        path.join(plugin, "skillset.yaml"),
        "skillset: {name: aux, description: Auxiliary.}\n"
      );
      await Bun.write(
        path.join(plugin, "skills/demo/SKILL.md"),
        "---\nname: demo\ndescription: Demonstrate.\n---\n"
      );
      await expect(buildSkillsetResult(root)).rejects.toMatchObject({
        code: "mcp-standard",
        path: path.join("mcp", "plugins", "aux"),
      });
    }
  );

  test.each(["notes\u0001.txt", "diagram?.svg", "Aux.md", "trailing."])(
    "checks the mapped resource name %j before writing",
    async (name) => {
      const root = await fixture();
      const document = `---\nname: review\ndescription: Review a patch.\nresources:\n  - from: shared:guide.txt\n    to: ${JSON.stringify(name)}\n---\n\nRead the guide.\n`;
      await Bun.write(path.join(root, source, "SKILL.md"), document);
      await Bun.write(
        path.join(root, ".skillset/shared/guide.txt"),
        "Notes.\n"
      );
      await expect(buildSkillsetResult(root)).rejects.toMatchObject({
        code: "mcp-standard",
      });
      expect(await Bun.file(path.join(root, manifestPath)).exists()).toBe(
        false
      );
    }
  );

  test("flags manifest and resource drift and refuses to overwrite an edit", async () => {
    const root = await fixture();
    await buildSkillsetResult(root);
    const manifest = Bun.file(path.join(root, manifestPath));
    const edited = JSON.stringify({
      ...(await manifest.json()),
      version: "9.9.9",
    });
    await Bun.write(manifest, edited);
    const asset = "mcp/workspace/skills/(docs)/review/attachment.bin";
    await Bun.write(path.join(root, asset), "other bytes");
    const diff = await diffSkillsetResult(root);
    expect(diff.data.changed).toEqual(
      expect.arrayContaining([manifestPath, asset])
    );
    const verification = await verifySkillsetResult(root);
    expect(verification.ok).toBe(false);
    const repair = await buildSkillsetResult(root, { repair: {} });
    expect(repair.repair?.preserved).toEqual(
      expect.arrayContaining([manifestPath, asset])
    );
    expect(await manifest.text()).toBe(edited);
  });

  test("rejects a partial or malformed digest table even with refreshed lock provenance", async () => {
    const root = await fixture();
    await buildSkillsetResult(root);
    const lock = await Bun.file(
      path.join(root, "mcp/workspace/skillset.lock")
    ).json();
    const item = lock.items.find(
      (candidate: { kind: string }) => candidate.kind === "mcp-skill"
    );
    expect(
      parseCurrentGeneratedLock(lock).items.find(
        (candidate) => candidate.kind === "mcp-skill"
      )?.resourceDigests
    ).toEqual(item.resourceDigests);
    item.resourceDigests[item.outputPath] = "sha256:bad";
    expect(() => parseCurrentGeneratedLock(withLockProvenance(lock))).toThrow(
      "MCP resource digest"
    );
    const { [item.outputPath]: _missing, ...partial } = item.resourceDigests;
    item.resourceDigests = partial;
    expect(() => parseCurrentGeneratedLock(withLockProvenance(lock))).toThrow(
      "must cover every MCP skill file"
    );
  });

  test("adding the catalog preserves provider invocation policy, manifests and project agents", async () => {
    const workspace =
      "skillset:\n  name: catalog-test\nclaude: true\ncodex: true\n";
    const root = await fixture(workspace);
    await Bun.write(
      path.join(root, source, "SKILL.md"),
      primary.replace("claude:", "implicit_invocation: false\nclaude:")
    );
    await Bun.write(
      path.join(root, ".skillset/subagents/check.md"),
      "---\nname: Check\ndescription: Review a diff.\n---\n\nCheck the diff.\n"
    );
    const payloads = async () => {
      const result = await buildSkillsetResult(root);
      expect(result.ok).toBe(true);
      return new Map(
        result.data
          .filter(
            ({ path: file }) =>
              !file.startsWith("mcp/") && !file.endsWith("skillset.lock")
          )
          .map(({ path: file, mode, content }) => [
            file,
            { digest: hash(content), mode },
          ])
      );
    };
    const before = await payloads();
    expect([...before.keys()]).toEqual(
      expect.arrayContaining([
        ".claude/skills/review/SKILL.md",
        ".agents/skills/review/agents/openai.yaml",
        ".codex/agents/check.toml",
        "plugins/kit/.claude-plugin/plugin.json",
        "plugins/kit/plugin.json",
      ])
    );
    await Bun.write(
      path.join(root, "skillset.yaml"),
      `${workspace}compile:\n  mcp: ${JSON.stringify(release)}\n`
    );
    expect(await payloads()).toEqual(before);
    expect(await Bun.file(path.join(root, manifestPath)).exists()).toBe(true);
  });

  test("does not require a directory at an unused catalog prefix", async () => {
    const root = await fixture(config);
    await Bun.write(path.join(root, "mcp"), "handwritten");
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    expect(await Bun.file(path.join(root, "mcp")).text()).toBe("handwritten");
  });

  test.each(["mcp/workspace", "mcp/plugins"])(
    "leaves project output below %s in the instructions scope when catalogs are off",
    async (directory) => {
      const provider = `claude: {projectRoot: ${directory}/team}\n`;
      const root = await fixture(`compile: {targets: [claude]}\n${provider}`);
      await Bun.write(
        path.join(root, ".skillset/subagents/reviewer.md"),
        "---\nname: Reviewer\ndescription: Review.\n---\nReview.\n"
      );
      const project = await buildSkillsetResult(root, { scopes: ["project"] });
      expect(project.ok).toBe(true);
      expect(project.writes.paths).toContain(
        `${directory}/team/agents/reviewer.md`
      );
      await Bun.write(
        path.join(root, "skillset.yaml"),
        `${withMcp.replace("targets: []", "targets: [claude]")}${provider}`
      );
      await expect(loadBuildGraph(root)).rejects.toThrow(
        "must not overlap active output root"
      );
    }
  );

  test("only excludes enabled or still managed catalogs from wildcard rules", async () => {
    const root = await fixture(config);
    await Bun.write(
      path.join(root, ".skillset/rules/mcp/[.]/review.md"),
      "Review changes."
    );
    await Bun.write(path.join(root, "mcp/workspace/keep"), "handwritten");
    await Bun.write(path.join(root, "mcp/plugins/keep"), "handwritten");
    const matches = async () => {
      const graph = await loadBuildGraph(root);
      return graph.rules[0]?.expandedScopes;
    };
    expect(await matches()).toEqual(["mcp/plugins", "mcp/workspace"]);
    await Bun.write(path.join(root, "skillset.yaml"), withMcp);
    expect(await matches()).toEqual([]);
    const published = await buildSkillsetResult(root, { scopes: ["plugins"] });
    expect(published.ok).toBe(true);
    await Bun.write(path.join(root, "skillset.yaml"), config);
    expect(await matches()).toEqual(["mcp/workspace"]);
    const retired = await buildSkillsetResult(root, { scopes: ["plugins"] });
    expect(retired.ok).toBe(true);
    expect(await matches()).toEqual(["mcp/plugins", "mcp/workspace"]);
  });

  test.each(["plugins", "repo"] as const)(
    "build, diff and verify skip the invalid catalog outside %s and retain its lock",
    async (selected) => {
      const root = await fixture(
        withMcp.replace("targets: []", "targets: [claude]")
      );
      const plugin = ".skillset/plugins/kit/skills/demo";
      const other = selected === "plugins" ? "workspace" : "plugins";
      const lock = Bun.file(path.join(root, "mcp", other, "skillset.lock"));
      const catalog = Bun.file(
        path.join(
          root,
          other === "workspace" ? manifestPath : "mcp/plugins/kit/manifest.json"
        )
      );
      const initial = await buildSkillsetResult(root);
      expect(initial.ok).toBe(true);
      const before = [await lock.text(), await catalog.text()];
      const skip = selected === "plugins" ? source : plugin;
      const include = selected === "plugins" ? plugin : source;
      await Bun.write(path.join(root, skip, "bad\u0085.txt"), "unservable");
      await Bun.write(path.join(root, include, "added.txt"), "added");
      const options = { scopes: [selected] };
      const build = await buildSkillsetResult(root, options);
      expect(build.ok).toBe(true);
      const included =
        selected === "plugins"
          ? "plugins/kit/skills/demo"
          : "workspace/skills/(docs)/review";
      expect(build.writes.paths).toContain(`mcp/${included}/added.txt`);
      const diff = await diffSkillsetResult(root, options);
      const verified = await verifySkillsetResult(root, options);
      const project = await buildSkillsetResult(root, { scopes: ["project"] });
      expect(diff.ok).toBe(true);
      expect(verified.ok).toBe(true);
      expect(project.ok).toBe(true);
      expect([await lock.text(), await catalog.text()]).toEqual(before);
      await expect(buildSkillsetResult(root)).rejects.toMatchObject({
        code: "mcp-standard",
      });
    }
  );

  test("stays opt-in, separates scope, and removes only previously managed files", async () => {
    const root = await fixture(config);
    const off = await buildSkillsetResult(root);
    expect(off.data.some((file) => file.path.startsWith("mcp/"))).toBe(false);
    expect(off.diagnostics.some(({ code }) => code.startsWith("mcp-"))).toBe(
      false
    );
    await Bun.write(path.join(root, "skillset.yaml"), withMcp);
    const plugins = await buildSkillsetResult(root, { scopes: ["plugins"] });
    expect(plugins.data.map(({ path: file }) => file)).toContain(
      "mcp/plugins/kit/manifest.json"
    );
    expect(plugins.data.map(({ path: file }) => file)).not.toContain(
      manifestPath
    );
    const complete = await buildSkillsetResult(root);
    expect(complete.ok).toBe(true);
    await Bun.write(path.join(root, "skillset.yaml"), config);
    await Bun.write(path.join(root, "mcp/workspace/handwritten"), "keep");
    const disabled = await buildSkillsetResult(root);
    expect(disabled.writes.deletedPaths).toContain(manifestPath);
    expect(
      await Bun.file(path.join(root, "mcp/workspace/handwritten")).text()
    ).toBe("keep");
  });

  test("reports consumer warnings through lint and blocks a mismatched skill directory before writing", async () => {
    const root = await fixture();
    const report = await lintWorkspace(await loadBuildGraph(root));
    expect(report.unrecognized).toEqual([]);
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        ruleId: "skill/mcp-consumer",
        severity: "warning",
      })
    );
    await Bun.write(
      path.join(root, source, "SKILL.md"),
      primary.replace("name: review", "name: renamed")
    );
    const plugins = await buildSkillsetResult(root, { scopes: ["plugins"] });
    expect(plugins.ok).toBe(true);
    expect(plugins.writes.paths).toContain("mcp/plugins/kit/manifest.json");
    const build = await buildSkillsetResult(root);
    expect(build.ok).toBe(false);
    expect(build.diagnostics).toContainEqual(
      expect.objectContaining({ code: "mcp-standard", severity: "error" })
    );
    expect(await Bun.file(path.join(root, manifestPath)).exists()).toBe(false);
  });
});
