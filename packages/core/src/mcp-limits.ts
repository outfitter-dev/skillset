import { isUtf8 } from "node:buffer";
import path from "node:path";

import {
  getStandardCompatibilityEntry,
  getStandardConsumerProfile,
  SKILL_FILE,
} from "@skillset/provider-evidence";

import { skillsetDiagnostic } from "./operation-result";
import type { SkillsetDiagnostic } from "./operation-result";
import type { RenderedFile } from "./types";

const spec = getStandardCompatibilityEntry("mcp-skills-extension");
const current = getStandardConsumerProfile("claude-code-mcp-skills");
const previous = getStandardConsumerProfile(
  "claude-code-mcp-skills-2026-11-24"
);

export interface McpSkillFiles {
  readonly directory: string;
  readonly files: readonly RenderedFile[];
  readonly name: string;
  readonly source: string;
}

const consumerWarning = (
  profile: typeof current | typeof previous,
  outputPath: string,
  message: string
): SkillsetDiagnostic =>
  skillsetDiagnostic({
    code: "mcp-consumer",
    message: `${profile.consumer} (${profile.status}, ${profile.observedAt}): ${outputPath} ${message}`,
    outputPath,
    severity: "warning",
  });

const fileWarning = (
  directory: string,
  file: RenderedFile
): SkillsetDiagnostic | undefined => {
  const name = path.basename(file.path);
  const matches = (ext: string) => name.toLowerCase().endsWith(ext);
  if (
    current.rejectedNames.includes(name) ||
    current.rejectedExtensions.some(matches)
  ) {
    return consumerWarning(
      current,
      file.path,
      "is unsupported by the skill scan."
    );
  }
  if (previous.rejectedExtensions.some(matches)) {
    return consumerWarning(previous, file.path, "is an archive.");
  }
  const folders = new Set(
    path.relative(directory, file.path).split(/[\\/]/u).slice(0, -1)
  );
  const excluded = previous.rejectedDirectories.find((folder) =>
    folders.has(folder)
  );
  if (excluded !== undefined) {
    return consumerWarning(
      previous,
      file.path,
      `is inside a rejected ${excluded}/ folder.`
    );
  }
  if (
    previous.rejectBinary &&
    (file.content.includes(0) || !isUtf8(file.content))
  ) {
    return consumerWarning(
      previous,
      file.path,
      "contains binary or non-UTF-8 data."
    );
  }
  if (file.content.byteLength > previous.limits.maxTextFileBytes) {
    return consumerWarning(
      previous,
      file.path,
      `is ${file.content.byteLength} bytes, above ${previous.limits.maxTextFileBytes} bytes per text file.`
    );
  }
};

const checkSkill = ({
  directory,
  files,
  name,
  source,
}: McpSkillFiles): SkillsetDiagnostic[] => {
  const issues: SkillsetDiagnostic[] = [];
  const outputPath = path.join(directory, SKILL_FILE);
  const error = (message: string) =>
    skillsetDiagnostic({
      code: "mcp-standard",
      message: `${spec.proposal} (${spec.extensionId}): ${outputPath} ${message}`,
      outputPath,
      severity: "error",
    });
  if (
    spec.skillFormat.directoryNameMatchesSkillName &&
    path.basename(directory) !== name
  ) {
    issues.push(
      error(`must be in a directory matching frontmatter name "${name}".`)
    );
  }
  if (files.length > spec.limits.maxResourcesPerSkill) {
    issues.push(
      error(
        `has ${files.length} resources, above ${spec.limits.maxResourcesPerSkill} per skill.`
      )
    );
  }
  let size = 0;
  for (const file of files) {
    size += file.content.byteLength;
    const warning = fileWarning(directory, file);
    if (warning !== undefined) {
      issues.push(warning);
    }
  }
  if (size > spec.limits.maxTotalResourceBytesPerSkill) {
    issues.push(
      error(
        `totals ${size} bytes, above ${spec.limits.maxTotalResourceBytesPerSkill} bytes per skill.`
      )
    );
  }
  if (size > previous.limits.maxTotalResourceBytesPerSkill) {
    issues.push(
      consumerWarning(
        previous,
        outputPath,
        `totals ${size} bytes, above ${previous.limits.maxTotalResourceBytesPerSkill} bytes per skill.`
      )
    );
  }
  return issues.map((issue) => ({ ...issue, path: source }));
};

/** Judge only the files the catalog exposes, after Markdown and shared resources expand. */
export const diagnoseMcpCatalog = (
  manifest: string,
  skills: readonly McpSkillFiles[],
  catalogSource: string
): SkillsetDiagnostic[] => {
  const issues = skills.flatMap(checkSkill);
  if (skills.length > current.limits.maxSkillsPerServer) {
    issues.push({
      ...consumerWarning(
        current,
        manifest,
        `lists ${skills.length} skills, above ${current.limits.maxSkillsPerServer} per server.`
      ),
      path: catalogSource,
    });
  }
  return issues;
};
