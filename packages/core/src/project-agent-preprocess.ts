import path from "node:path";

import { readString } from "./config";
import type { PreprocessContext } from "./preprocess";
import { preprocessText, resolveMarkedPathReferences } from "./preprocess";
import type { SourceProjectAgent, TargetName } from "./types";

// Source inventory must visit the same inputs as the writer. Native prompt
// fields resolve links only. Codex folds the prompt into its instruction body.
export const preprocessProjectAgentText = async (
  agent: SourceProjectAgent,
  target: TargetName,
  inputs: Pick<
    PreprocessContext,
    | "preprocessDependencies"
    | "recordReference"
    | "renderPathReference"
    | "rootPath"
    | "sourceRoot"
  >
) => {
  const { options } = agent.targets[target];
  const context = {
    ...inputs,
    frontmatter: agent.frontmatter,
    // The prompt and the body are separate extracts of one agent file.
    isFragment: true,
    sourcePath: agent.sourcePath,
  };
  const prompt =
    readString(options, "initialPrompt") ??
    readString(agent.frontmatter, "initialPrompt");
  if (target === "codex") {
    const validate = (value?: string) => {
      if (value?.includes("</initial_prompt>")) {
        throw new Error(
          `skillset: ${path.relative(inputs.rootPath, agent.sourcePath)} initialPrompt must not contain </initial_prompt>`
        );
      }
    };
    validate(prompt);
    const instructions =
      readString(options, "developer_instructions") ?? agent.body;
    const body = await preprocessText(instructions, context);
    const initialPrompt =
      prompt === undefined ? undefined : await preprocessText(prompt, context);
    validate(initialPrompt);
    return { body, initialPrompt };
  }
  const initialPrompt =
    prompt === undefined
      ? undefined
      : await resolveMarkedPathReferences(prompt, context);
  return { body: await preprocessText(agent.body, context), initialPrompt };
};
