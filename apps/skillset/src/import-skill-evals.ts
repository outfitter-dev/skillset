import { dirname, join } from "node:path";
import { loadSkillEvalDeclaration } from "@skillset/core/internal/skill-eval";
import { targetNames } from "@skillset/core/internal/targets";
import type { TargetName } from "@skillset/core/internal/types";

/**
 * Refuse, before claim, a skill whose `evals/evals.json` does not match the
 * portable eval shape. Skillset reserves that path for the skill-creator
 * declaration and validates it at every build, so a richer third-party file
 * would otherwise be claimed and then fail the first build.
 */
export async function refuseNonPortableSkillEvals(
  stagingPath: string,
  skills: readonly { readonly id: string; readonly path: string }[]
): Promise<void> {
  // Import does not know which targets the workspace enables, so judge case
  // target selections against every target Skillset knows.
  const targets = Object.fromEntries(targetNames().map((target) => [target, { enabled: true }])) as Record<TargetName, { readonly enabled: boolean }>;
  for (const skill of skills) {
    const skillDirectory = dirname(join(stagingPath, skill.path));
    try {
      await loadSkillEvalDeclaration(skillDirectory, skill.id, targets);
    } catch (error) {
      const evalPath = join(dirname(skill.path), "evals", "evals.json").replaceAll("\\", "/");
      const detail = error instanceof Error ? error.message.replace(/^skillset: \S+ /, "") : String(error);
      throw new Error(`skillset: ${evalPath} is reserved for Skillset's portable eval declaration and this file does not match it (${detail}); move it elsewhere in the skill or convert it before importing. Original files are unchanged and no destination was claimed.`);
    }
  }
}
