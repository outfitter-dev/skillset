import { Parser } from "commonmark";
import { basename, dirname, join, resolve } from "node:path";
import { scopeForPath } from "./output-scope";
import { SkillsetFeatureDiagnosticError } from "./operation-result";
import { isPathInside, logicalDiagnosticPath } from "./path";
import { pluginBundleRoot } from "./plugin-output";
import type { LockRoot } from "./render-support";
import type { BuildGraph, BuildScope, RenderedFile } from "./types";

interface PrimaryMarkdown {
  readonly file: RenderedFile;
  readonly source: string;
  readonly boundary: string;
  readonly feature: string;
}

/** Validate complete distribution units before scoping or writing any output. */
export function assertRenderedMarkdownLinks(
  graph: BuildGraph,
  files: readonly RenderedFile[],
  lockRoots: ReadonlyMap<string, LockRoot>,
  scopes?: readonly BuildScope[]
): void {
  const inventory = new Map(files.map((file) => [resolve(graph.rootPath, file.path), file]));
  const primaries = new Map<string, PrimaryMarkdown>();
  for (const [root, lock] of lockRoots) {
    for (const item of lock.items) {
      const output = resolve(graph.rootPath, root, item.outputPath);
      const file = inventory.get(output);
      const source = resolve(graph.rootPath, item.sourcePath);
      if (["standalone-skill", "plugin-skill", "mcp-skill"].includes(item.kind) &&
        basename(output) === "SKILL.md" && file?.sourcePath !== undefined &&
        resolve(graph.rootPath, file.sourcePath) === source) {
        const boundary = dirname(output);
        primaries.set(output, { file, source, boundary, feature: "resources" });
        const sourceBoundary = dirname(source);
        for (const member of item.files) {
          const path = resolve(graph.rootPath, root, member);
          const rendered = inventory.get(path);
          if (rendered?.sourcePath === undefined || rendered.markdownBodyOffset === undefined || !isPathInside(boundary, path)) continue;
          const renderedSource = resolve(graph.rootPath, rendered.sourcePath);
          if (!isPathInside(sourceBoundary, renderedSource)) continue;
          primaries.set(path, { file: rendered, source: renderedSource, boundary, feature: "resources" });
        }
      }
      if (item.kind !== "plugin") continue;
      const plugin = graph.plugins.find((entry) => entry.id === item.name);
      if (plugin === undefined) continue;
      // Standard package records have workspace ownership and the same shared root.
      const boundary = resolve(graph.rootPath, pluginBundleRoot(root,
        lock.target === "workspace" ? "codex" : lock.target, plugin));
      for (const member of item.files) {
        const path = resolve(graph.rootPath, root, member);
        const rendered = inventory.get(path);
        if (rendered === undefined) continue;
        if (path === join(boundary, "README.md")) {
          primaries.set(path, { file: rendered, source: join(plugin.path, "README.md"), boundary, feature: "plugin-readme" });
        } else if (rendered.sourcePath !== undefined && path.endsWith(".md") &&
          isPathInside(join(plugin.path, "subagents"), resolve(graph.rootPath, rendered.sourcePath))) {
          primaries.set(path, { file: rendered, source: resolve(graph.rootPath, rendered.sourcePath), boundary, feature: "plugin-agents" });
        }
      }
    }
  }
  const parser = new Parser();
  const decoder = new TextDecoder();
  for (const [output, primary] of primaries) {
    if (scopes !== undefined && !scopes.includes(scopeForPath(graph, primary.file.path))) continue;
    const { content, markdownBodyOffset } = primary.file;
    // Nested documents have a known boundary from before expansion. For other
    // files, strip only a complete header, including an empty one, without parsing YAML.
    const body = markdownBodyOffset === undefined
      ? (typeof content === "string" ? content : decoder.decode(content))
          .replace(/^\uFEFF?---\r?\n(?:[^\r\n]*\r?\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u, "")
      : decoder.decode(content.subarray(markdownBodyOffset));
    const walker = parser.parse(body).walker();
    for (let event = walker.next(); event !== null; event = walker.next()) {
      if (!event.entering || (event.node.type !== "link" && event.node.type !== "image")) continue;
      const raw = event.node.destination ?? "";
      const local = localDestination(raw);
      if (local === undefined) continue;
      const target = resolve(dirname(output), local);
      const contained = isPathInside(primary.boundary, target, { allowEqual: true });
      // Directories exist only when the planned package contains a descendant file.
      const directory = /(?:\/|(?:^|\/)\.{1,2})$/u.test(local);
      const exists = (!directory && inventory.has(target)) || [...inventory.keys()].some((path) => isPathInside(target, path) && isPathInside(primary.boundary, path));
      if (contained && exists) continue;
      throw new SkillsetFeatureDiagnosticError({
        code: "bundle-markdown-link-missing",
        featureId: primary.feature,
        path: logicalDiagnosticPath(graph.rootPath, primary.source),
        message: `skillset: bundle Markdown link ${JSON.stringify(raw)} in ${logicalDiagnosticPath(graph.rootPath, primary.source)} resolves outside or is missing from its emitted distribution (${logicalDiagnosticPath(graph.rootPath, output)})`,
      });
    }
  }
}

/** Nested Markdown may climb to its skill root, but never to a sibling skill. */
export function assertSkillMarkdownContainment(
  body: string,
  outputFile: string,
  sourcePath: string
): void {
  const boundary = resolve("/skillset-skill");
  const output = resolve(boundary, outputFile);
  const walker = new Parser().parse(body).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    if (!event.entering || (event.node.type !== "link" && event.node.type !== "image")) continue;
    const raw = event.node.destination ?? "";
    const local = localDestination(raw);
    if (local === undefined || isPathInside(boundary, resolve(dirname(output), local), { allowEqual: true })) continue;
    throw new SkillsetFeatureDiagnosticError({
      code: "skill-file-reference-escape",
      featureId: "resources",
      path: sourcePath,
      message: `skillset: ${sourcePath} links to ${JSON.stringify(raw)}, which escapes the skill directory; copy the resource inside the skill instead of referencing another skill`,
    });
  }
}

/** The decoded path of a link destination that names a file beside its document, or nothing for a URL, an anchor or a dynamic path. */
export function localDestination(raw: string): string | undefined {
  if (raw === "" || raw.startsWith("#") || raw.startsWith("//") || /^[a-z][a-z\d+.-]*:/iu.test(raw)) return undefined;
  // Dynamic paths are not statically verifiable and must not be mistaken for missing files.
  if (/[${}<>`]/u.test(raw)) return undefined;
  const path = raw.split(/[?#]/u, 1)[0] ?? "";
  if (path === "") return undefined;
  try {
    const decoded = decodeURIComponent(path);
    return /[${}<>`]/u.test(decoded) ? undefined : decoded;
  } catch {
    return undefined;
  }
}
