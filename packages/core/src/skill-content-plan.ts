import path from "node:path";
import { createResourceContentPlan } from "./resource-content-plan";
import { assertSkillMarkdownContainment } from "./rendered-markdown-links";
import type { BuildGraph, RenderedFile, SourcePlugin, SourceSkill, TargetName } from "./types";

interface AuthoredMarkdownSource {
  readonly sourcePath: string;
  readonly markdownBodyOffset: number;
}

export type AuthoredMarkdownSources = ReadonlyMap<string, AuthoredMarkdownSource>;

/** Plan all skill-owned Markdown before freezing its shared resource inventory. */
export async function planSkillContent(
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill,
  sourceFiles: readonly string[] = [],
  target?: TargetName
) {
  const plan = createResourceContentPlan(graph, plugin, skill.resources, skill.sourcePath, target, {
    referenceOwner: skill.sourcePath,
  });
  const body = await plan.processBody(skill.body, skill.frontmatter, skill.sourcePath, "SKILL.md");
  for (const source of sourceFiles) {
    await plan.processFile(source, path.relative(path.dirname(skill.sourcePath), source).replaceAll("\\", "/"));
  }
  const result = await plan.finish();
  const authoredSources = new Set(sourceFiles);
  const authoredMarkdownSources = new Map<string, AuthoredMarkdownSource>();
  for (const [output, document] of result.documents) {
    const sourcePath = path.relative(graph.rootPath, document.source).replaceAll("\\", "/");
    assertSkillMarkdownContainment(document.body, output, sourcePath);
    if (authoredSources.has(document.source)) {
      authoredMarkdownSources.set(output, { sourcePath, markdownBodyOffset: document.bodyOffset });
    }
  }
  return { body, ...result, authoredMarkdownSources };
}

export function withSkillContent<T extends RenderedFile>(
  file: T,
  targetSkillDir: string,
  contents: ReadonlyMap<string, Uint8Array> | undefined,
  sources?: AuthoredMarkdownSources
): T {
  const output = path.relative(targetSkillDir, file.path).replaceAll("\\", "/");
  const content = contents?.get(output);
  if (content === undefined) return file;
  return { ...file, content, ...sources?.get(output) };
}
