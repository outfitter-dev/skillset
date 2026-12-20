import { describe, expect, it } from "bun:test";
import {
  chmod,
  mkdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import {
  createSourceFile,
  forEachChild,
  getModifiers,
  isFunctionDeclaration,
  isImportDeclaration,
  isStringLiteral,
  ScriptTarget,
  SyntaxKind,
  type SourceFile,
} from "typescript";

import {
  hasAdaptivePluginHookOutput,
  hasAdaptivePluginHookSources,
  renderAdaptiveFrontmatterHooks,
  renderAdaptivePluginHookFiles,
  renderNormalizedPluginHookFile,
  skillScope,
  validateHookJson,
} from "../render-hooks";
import {
  claudeMarketplaceSourcePlugins,
  cursorMarketplaceOwner,
  marketplaceLockProvenance,
  readExistingMarketplaceState,
  renderClaudeMarketplace,
  renderCursorMarketplace,
} from "../render-marketplaces";
import {
  codexInterfaceCategory,
  pluginManifestAuthor,
  pluginManifestDisplayName,
  renderCodexInterface,
  renderEffectiveOpenAiInterface,
  renderPluginManifest,
  withOptionalSurfacePaths,
} from "../render-plugin-manifest";
import { renderRules } from "../render-rules";
import { planAgentInstructionProjections } from "../render-standard-instructions";
import {
  copyPath,
  exists,
  GENERATED_BY,
  lockRootsFor,
  normalizeManagedRelativePath,
  renderedFileModes,
  textFile,
  WORKSPACE_LOCK_ROOT,
  type LockRoot,
} from "../render-support";

const OWNER_MODULES = [
  "render-hooks",
  "render-marketplaces",
  "render-plugin-manifest",
  "render-rules",
  "render-standard-instructions",
  "render-support",
] as const;

const OWNED_FUNCTIONS = {
  "render-hooks": [
    "renderAdaptivePluginHookFiles",
    "hasAdaptivePluginHookOutput",
    "hasAdaptivePluginHookSources",
    "renderAdaptiveFrontmatterHooks",
    "skillScope",
    "renderNormalizedPluginHookFile",
    "validateHookJson",
  ],
  "render-marketplaces": [
    "claudeMarketplaceSourcePlugins",
    "cursorMarketplaceOwner",
    "renderChatGptMarketplace",
    "renderClaudeMarketplace",
    "renderCursorMarketplace",
    "marketplaceLockProvenance",
    "marketplaceStateFor",
    "readExistingMarketplaceState",
  ],
  "render-plugin-manifest": [
    "renderPluginManifest",
    "renderCodexInterface",
    "renderEffectiveOpenAiInterface",
    "codexInterfaceCategory",
    "pluginManifestAuthor",
    "pluginManifestDisplayName",
    "pluginManifestListingFields",
    "withOptionalSurfacePaths",
  ],
  "render-rules": [
    "planRuleInstructionProjections",
    "readRulePaths",
    "renderRules",
    "ruleAppliesTo",
    "ruleScopeRenderResults",
    "ruleSectionTagName",
  ],
  "render-standard-instructions": ["planAgentInstructionProjections"],
  "render-support": [
    "collectFiles",
    "copyFileFromSource",
    "copyPath",
    "exists",
    "lockRootsFor",
    "normalizeManagedRelativePath",
    "renderedFileModes",
    "textFile",
  ],
} as const;

describe("render owner boundaries", () => {
  it("keeps private render leaves acyclic and out of the orchestrator", async () => {
    const sources = new Map(
      await Promise.all(
        OWNER_MODULES.map(
          async (module) =>
            [
              module,
              parseSource(
                `${module}.ts`,
                await Bun.file(join(import.meta.dir, `../${module}.ts`)).text()
              ),
            ] as const
        )
      )
    );
    const leafEdges = OWNER_MODULES.flatMap((module) => {
      const source = sources.get(module);
      if (source === undefined) return [];
      return source.statements
        .filter(isImportDeclaration)
        .map((declaration) => declaration.moduleSpecifier)
        .filter(isStringLiteral)
        .map((specifier) => specifier.text)
        .filter(
          (specifier) =>
            specifier === "./render" || specifier.startsWith("./render-")
        )
        .map((specifier) => `${module}->${specifier.slice(2)}`);
    }).sort();

    expect(leafEdges).toEqual([
      "render-hooks->render-result",
      "render-hooks->render-support",
      "render-marketplaces->render-result",
      "render-marketplaces->render-support",
      "render-plugin-manifest->render-hooks",
      "render-rules->render-result",
      "render-rules->render-standard-instructions",
      "render-rules->render-support",
    ]);
    expect(leafEdges.some((edge) => edge.endsWith("->render"))).toBe(false);
    expect(leafEdges).not.toContain("render-hooks->render-plugin-manifest");

    const orchestrator = parseSource(
      "render.ts",
      await Bun.file(join(import.meta.dir, "../render.ts")).text()
    );
    const orchestratorFunctions = declaredFunctionNames(orchestrator);
    for (const [module, functions] of Object.entries(OWNED_FUNCTIONS)) {
      const owner = sources.get(module as (typeof OWNER_MODULES)[number]);
      expect(owner).toBeDefined();
      expect(exportedFunctionNames(owner as SourceFile)).toEqual(
        [...functions].sort()
      );
      expect(
        functions.filter((functionName) =>
          orchestratorFunctions.has(functionName)
        )
      ).toEqual([]);
    }
  });

  it("keeps each owner directly importable through its private module", () => {
    expect(
      [
        claudeMarketplaceSourcePlugins,
        cursorMarketplaceOwner,
        renderClaudeMarketplace,
        renderCursorMarketplace,
        marketplaceLockProvenance,
        readExistingMarketplaceState,
        renderPluginManifest,
        renderCodexInterface,
        codexInterfaceCategory,
        pluginManifestAuthor,
        withOptionalSurfacePaths,
        renderRules,
        planAgentInstructionProjections,
        renderAdaptivePluginHookFiles,
        hasAdaptivePluginHookOutput,
        hasAdaptivePluginHookSources,
        renderAdaptiveFrontmatterHooks,
        skillScope,
        renderNormalizedPluginHookFile,
        validateHookJson,
      ].every((owner) => typeof owner === "function")
    ).toBe(true);
  });

  it("provides deterministic text, lock-root, existence, and recursive-copy primitives", async () => {
    const root = await createTestFixtureRoot("skillset-render-owners-");
    const source = join(root, "source");
    await mkdir(join(source, "nested"), { recursive: true });
    await writeFile(join(source, "z.txt"), "z\n");
    await writeFile(join(source, "a.txt"), "a\n");
    await chmod(join(source, "z.txt"), 0o755);
    await writeFile(join(source, "nested", "b.txt"), "b\n");
    await writeFile(join(source, ".DS_Store"), "ignored\n");
    await symlink(join(source, "a.txt"), join(source, "ignored-link"));

    const copied = await copyPath(source, "generated");
    expect(copied.map((file) => file.path)).toEqual([
      join("generated", "a.txt"),
      join("generated", "nested", "b.txt"),
      join("generated", "z.txt"),
    ]);
    expect(
      await Promise.all(
        copied.map((file) => new Response(file.content).text())
      )
    ).toEqual(["a\n", "b\n", "z\n"]);
    expect(copied.map((file) => file.mode)).toEqual([0o644, 0o644, 0o755]);
    expect(await copyPath(join(source, "a.txt"), "single.txt")).toEqual([
      {
        content: new TextEncoder().encode("a\n"),
        mode: 0o644,
        path: "single.txt",
      },
    ]);

    expect(await exists(source)).toBe(true);
    expect(await exists(join(root, "missing"))).toBe(false);
    expect(textFile("generated.txt", "body\n", "source.md")).toEqual({
      content: new TextEncoder().encode("body\n"),
      mode: 0o644,
      path: "generated.txt",
      sourcePath: "source.md",
    });
    expect(textFile("generated.txt", "body\n")).not.toHaveProperty(
      "sourcePath"
    );
    expect(GENERATED_BY).toMatch(/^skillset@/);
    expect(WORKSPACE_LOCK_ROOT).toBe(".");
    expect(
      normalizeManagedRelativePath("demo\\codex\\plugin.json")
    ).toBe("demo/codex/plugin.json");
    expect(
      renderedFileModes(".", [
        {
          content: new Uint8Array(),
          mode: 0o644,
          path: "demo\\codex\\plugin.json",
        },
      ])
    ).toEqual({ "demo/codex/plugin.json": "0644" });

    const roots = new Map<string, LockRoot>();
    const claude = lockRootsFor(roots, "plugins/demo", "claude");
    claude.items.push(lockItem("claude"));
    expect(lockRootsFor(roots, "plugins/demo", "claude")).toBe(claude);

    const workspace = lockRootsFor(roots, "plugins/demo", "codex");
    expect(workspace).toEqual({
      items: [lockItem("claude")],
      target: "workspace",
    });
    expect(roots.get("plugins/demo")).toBe(workspace);
  });
});

function lockItem(name: string) {
  return {
    fileModes: {},
    files: [],
    kind: "plugin" as const,
    name,
    outputHash: "output",
    outputPath: `plugins/${name}`,
    role: "bundle" as const,
    sourceHash: "source",
    sourcePath: `.skillset/plugins/${name}`,
  };
}

function parseSource(fileName: string, source: string): SourceFile {
  return createSourceFile(fileName, source, ScriptTarget.Latest, true);
}

function exportedFunctionNames(source: SourceFile): string[] {
  return source.statements
    .filter(isFunctionDeclaration)
    .filter((declaration) =>
      getModifiers(declaration)?.some(
        (modifier) => modifier.kind === SyntaxKind.ExportKeyword
      )
    )
    .flatMap((declaration) =>
      declaration.name === undefined ? [] : [declaration.name.text]
    )
    .sort();
}

function declaredFunctionNames(source: SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: Parameters<typeof forEachChild>[0]): void => {
    if (isFunctionDeclaration(node) && node.name !== undefined) {
      names.add(node.name.text);
    }
    forEachChild(node, visit);
  };
  visit(source);
  return names;
}
