import type { JsonRecord } from "./types";

/** An authored frontmatter key to edit instead of the generated one. */
export interface AuthoredField {
  readonly key: string;
  readonly sourcePath: string;
}

export type ReverseFieldShape = "claude-rule" | "cursor-rule" | "skill";

const RULE_FIELDS: Readonly<Record<"claude-rule" | "cursor-rule", ReadonlyMap<string, string>>> = {
  "claude-rule": new Map([["paths", "paths"]]),
  "cursor-rule": new Map([
    ["alwaysApply", "paths"],
    ["description", "description"],
    ["globs", "paths"],
  ]),
};

/**
 * Name the authored fields behind edited generated frontmatter. This maps
 * names only: a derived value such as a Cursor glob is never translated back,
 * because its scope directory, escaping, and order cannot be recovered.
 */
export function authoredFieldsForEdit(input: {
  readonly edited: JsonRecord;
  readonly expected: JsonRecord;
  readonly shape: ReverseFieldShape;
  readonly sourceFrontmatter: JsonRecord;
  readonly sourcePath: string;
}): readonly AuthoredField[] {
  const { edited, expected, shape, sourceFrontmatter, sourcePath } = input;
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(edited)])]
    .filter((key) => JSON.stringify(edited[key]) !== JSON.stringify(expected[key]))
    .map((key) => shape === "skill"
      ? authoredSkillKey(key, expected, sourceFrontmatter)
      : RULE_FIELDS[shape].get(key))
    .filter((key) => key !== undefined);
  return [...new Set(keys)].map((key) => ({ key, sourcePath }));
}

/**
 * A skill key maps to the same key in `SKILL.md`, unless Skillset derived it:
 * the source has no such key, so there is no one field to point at.
 */
function authoredSkillKey(
  key: string,
  expected: JsonRecord,
  sourceFrontmatter: JsonRecord
): string | undefined {
  if (Object.hasOwn(expected, key) && !Object.hasOwn(sourceFrontmatter, key)) return undefined;
  return key;
}
