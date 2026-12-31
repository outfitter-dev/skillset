import { isSchemaRecord } from "./json";

export const AGENT_SKILLS_FRONTMATTER_KEYS = [
  "allowed-tools",
  "compatibility",
  "description",
  "license",
  "metadata",
  "name",
] as const;

const keys = new Set<string>(AGENT_SKILLS_FRONTMATTER_KEYS);
export const AGENT_SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Supporting Markdown only declares a portable Agent Skill when its fields and directory agree. */
export const isPortableSkillDeclaration = (
  frontmatter: Readonly<Record<string, unknown>>,
  directory: string
): boolean => {
  const { name, description, compatibility, metadata } = frontmatter;
  if (
    name !== directory ||
    directory.length > 64 ||
    !AGENT_SKILL_NAME_PATTERN.test(directory) ||
    typeof description !== "string" ||
    !description.trim() ||
    [...description].length > 1024
  ) {
    return false;
  }
  if (
    compatibility !== undefined &&
    (typeof compatibility !== "string" ||
      !compatibility ||
      [...compatibility].length > 500)
  ) {
    return false;
  }
  if (
    metadata !== undefined &&
    (!isSchemaRecord(metadata) ||
      Object.values(metadata).some((value) => typeof value !== "string"))
  ) {
    return false;
  }
  return Object.entries(frontmatter).every(
    ([key, value]) =>
      keys.has(key) && (key === "metadata" || typeof value === "string")
  );
};
