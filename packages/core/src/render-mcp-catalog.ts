import { createHash } from "node:crypto";
import path from "node:path";

import {
  getStandardCompatibilityEntry,
  SKILL_FILE,
} from "@skillset/provider-evidence";
import {
  isMcpResourceSegment,
  isPortableSkillDeclaration,
} from "@skillset/schema";
import type { McpRelease } from "@skillset/schema";

import { resolvePluginLicense, resolveRootLicense } from "./licenses";
import type { ResolvedLicense } from "./licenses";
import { diagnoseMcpCatalog } from "./mcp-limits";
import type { McpSkillFiles } from "./mcp-limits";
import { MCP_PLUGINS_ROOT, MCP_WORKSPACE_ROOT } from "./mcp-output";
import { SkillsetFeatureDiagnosticError } from "./operation-result";
import { compareStrings, isPathInside, logicalDiagnosticPath } from "./path";
import { renderPortableSkillTree } from "./render-agent-skills";
import type { AgentSkillLockItemFactory } from "./render-agent-skills";
import {
  lockRootsFor,
  normalizeManagedRelativePath,
  renderedFileModes,
  textFile,
} from "./render-support";
import type { LockRoot } from "./render-support";
import { compareRenderedPaths, hashRenderedFiles } from "./rendered-files-hash";
import { assertSkillMarkdownContainment } from "./rendered-markdown-links";
import { renderValidatedJson } from "./structured-output";
import type {
  BuildGraph,
  BuildScope,
  RenderedFile,
  SourcePlugin,
  SourceSkill,
} from "./types";
import { parseMarkdown, stringifyJson } from "./yaml";

const spec = getStandardCompatibilityEntry("mcp-skills-extension");
const digest = (content: Uint8Array | string) =>
  `sha256:${createHash("sha256").update(content).digest("hex")}`;

interface Catalog {
  readonly createLockItem: AgentSkillLockItemFactory;
  readonly graph: BuildGraph;
  readonly inheritedLicense: ResolvedLicense | undefined;
  readonly lockRoots: Map<string, LockRoot>;
  readonly plugin?: SourcePlugin;
  readonly release: McpRelease;
}

const relativeFile = (root: string, file: string) =>
  normalizeManagedRelativePath(path.relative(root, file));

// The authority is the literal skills directory. No hostname lookup or URL resolution.
const resourceUri = (root: string, file: string) => {
  // Explicit resource mappings can introduce new names after the source walk.
  const segments = path.relative(root, file).split(path.sep);
  if (!segments.every(isMcpResourceSegment)) {
    throw new SkillsetFeatureDiagnosticError({
      code: "mcp-standard",
      featureId: "skills",
      message: `${spec.proposal} requires an unambiguous resource path in the portable catalog.`,
      path: file,
    });
  }
  return `skill://${segments.map(encodeURIComponent).join("/")}`;
};

const renderSkill = async (
  catalog: Catalog,
  skill: SourceSkill,
  root: string,
  lockRoot: string
) => {
  const { graph, plugin } = catalog;
  const directory = path.join(
    root,
    "skills",
    ...(skill.groupPath ?? []),
    path.basename(path.dirname(skill.sourcePath))
  );
  const tree = await renderPortableSkillTree({
    catalog: true,
    graph,
    inheritedLicense: catalog.inheritedLicense,
    ...(plugin === undefined ? {} : { plugin }),
    skill,
    standardProfile: "agent-skills",
    targetSkillDir: directory,
  });
  if (tree.issue !== undefined) {
    throw new SkillsetFeatureDiagnosticError({
      code: "mcp-standard",
      featureId: "skills",
      message: `${spec.proposal} requires portable Agent Skills content. ${tree.issue.message}`,
      path: tree.issue.path,
    });
  }
  const { markdown, skillLicense, sourceDir } = tree;
  // A release has its own writer. Do not add it to the inherent file projection.
  const files: RenderedFile[] = tree.baseline
    .map(({ outputProjection: _projection, ...file }) => file)
    .toSorted(compareRenderedPaths);
  const { frontmatter } = parseMarkdown(markdown.content, markdown.file.path);
  const inventory: McpSkillFiles = {
    directory,
    files,
    name: String(frontmatter.name),
    source: logicalDiagnosticPath(graph.rootPath, skill.sourcePath),
  };
  const resourceDigests: Record<string, string> = {};
  const resources = files.map((file) => {
    const hash = digest(file.content);
    resourceDigests[relativeFile(lockRoot, file.path)] = hash;
    return {
      digest: hash,
      size: file.content.byteLength,
      uri: resourceUri(root, file.path),
    };
  });
  const entry = {
    frontmatter,
    resources,
    uri: resourceUri(root, path.join(directory, SKILL_FILE)),
  };
  const publications = [{ entry, inventory }];
  // Nested skills share bytes and lock ownership with the enclosing skill. Keep the
  // enclosing inventory complete and never publish a supporting filename on its own.
  for (const file of files) {
    if (
      file.path === markdown.file.path ||
      path.basename(file.path) !== SKILL_FILE
    ) {
      continue;
    }
    const { frontmatter: nested } = parseMarkdown(
      new TextDecoder().decode(file.content),
      file.path
    );
    const folder = path.dirname(file.path);
    if (!isPortableSkillDeclaration(nested, path.basename(folder))) {
      continue;
    }
    const prefix = `${resourceUri(root, folder)}/`;
    const nestedFiles = files.filter((candidate) =>
      isPathInside(folder, candidate.path)
    );
    for (const member of nestedFiles) {
      if (!member.path.endsWith(".md")) {
        continue;
      }
      assertSkillMarkdownContainment(
        new TextDecoder().decode(
          member.content.subarray(member.markdownBodyOffset ?? 0)
        ),
        relativeFile(folder, member.path),
        member.sourcePath ?? member.path
      );
    }
    publications.push({
      entry: {
        frontmatter: nested,
        resources: resources.filter(({ uri }) => uri.startsWith(prefix)),
        uri: resourceUri(root, file.path),
      },
      inventory: {
        directory: folder,
        files: nestedFiles,
        name: String(nested.name),
        source: inventory.source,
      },
    });
  }
  const lock = await catalog.createLockItem({
    files,
    graph,
    kind: "mcp-skill",
    license: skillLicense,
    outputAnchorPath: markdown.file.path,
    outputRoot: lockRoot,
    ...(plugin === undefined ? {} : { plugin }),
    preprocessDependencies: markdown.preprocessDependencies,
    resources: markdown.resources,
    skill,
    sourceDir,
    transforms: [],
  });
  return { files, lock: { ...lock, resourceDigests }, publications };
};

const renderMcpCatalog = async (catalog: Catalog): Promise<RenderedFile[]> => {
  const { graph, plugin, release } = catalog;
  const skills = plugin?.skills ?? graph.standaloneSkills;
  if (skills.length === 0) {
    return [];
  }
  if (spec.status === "retired") {
    throw new Error(
      `skillset: ${spec.proposal} is retired. Remove compile.mcp before rebuilding.`
    );
  }
  const lockRoot = plugin === undefined ? MCP_WORKSPACE_ROOT : MCP_PLUGINS_ROOT;
  const root = plugin === undefined ? lockRoot : path.join(lockRoot, plugin.id);
  const lock = lockRootsFor(catalog.lockRoots, lockRoot, "workspace");
  const trees = [];
  for (const skill of skills) {
    // Keep file descriptors bounded during large releases, as in the other renderers.
    // oxlint-disable-next-line no-await-in-loop
    trees.push(await renderSkill(catalog, skill, root, lockRoot));
  }
  const entries = trees
    .flatMap(({ publications }) => publications)
    .toSorted((a, b) => compareStrings(a.entry.uri, b.entry.uri));
  const manifestPath = path.join(root, "manifest.json");
  const manifest = {
    ...release,
    schemaVersion: 1,
    skills: entries.map(({ entry }) => entry),
  };
  const sourcePath = logicalDiagnosticPath(
    graph.rootPath,
    plugin?.configPath ?? graph.rootConfigPath
  );
  const file: RenderedFile = {
    ...textFile(manifestPath, renderValidatedJson(manifest, manifestPath)),
    mcpDiagnostics: diagnoseMcpCatalog(
      manifestPath,
      entries.map(({ inventory }) => inventory),
      sourcePath
    ),
  };
  const outputPath = relativeFile(lockRoot, manifestPath);
  lock.items.push(...trees.map(({ lock: item }) => item), {
    fileModes: renderedFileModes(lockRoot, [file]),
    files: [outputPath],
    kind: "mcp-manifest",
    name: plugin?.id ?? "workspace",
    outputHash: hashRenderedFiles(lockRoot, [file]),
    outputPath,
    ...(plugin === undefined ? {} : { plugin: plugin.id }),
    renderInputsHash: spec.contentHash,
    role: "bundle",
    sourceHash: digest(
      stringifyJson({
        ...release,
        sources: trees.map(({ lock: item }) => item.sourceHash),
      })
    ),
    sourcePath,
    version: release.version,
  });
  return [file, ...trees.flatMap(({ files }) => files)];
};

export const renderMcpCatalogs = async (
  graph: BuildGraph,
  lockRoots: Map<string, LockRoot>,
  createLockItem: AgentSkillLockItemFactory,
  scopes?: readonly BuildScope[]
): Promise<RenderedFile[]> => {
  const release = graph.root.compile.mcp;
  const workspace = scopes === undefined || scopes.includes("repo");
  const plugins = scopes === undefined || scopes.includes("plugins");
  if (!release || !(workspace || plugins)) {
    return [];
  }
  const catalog = { createLockItem, graph, lockRoots, release };
  const rootLicense = await resolveRootLicense(graph);
  const files = workspace
    ? await renderMcpCatalog({ ...catalog, inheritedLicense: rootLicense })
    : [];
  if (!plugins) {
    return files;
  }
  // Plugins share one output lock. Finish each inventory in graph order.
  for (const plugin of graph.plugins) {
    // oxlint-disable-next-line no-await-in-loop
    const inheritedLicense = await resolvePluginLicense(
      graph,
      plugin,
      rootLicense
    );
    files.push(
      // oxlint-disable-next-line no-await-in-loop
      ...(await renderMcpCatalog({ ...catalog, inheritedLicense, plugin }))
    );
  }
  return files;
};
