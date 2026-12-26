import { compareText, type Menu } from "./contract";

/**
 * A skill id alone, or qualified the way a runtime spells it: `/skill`,
 * `$skill`, `plugin:skill`, or a sigil with a plugin. The whole name has to
 * match, so a path, a package scope and an upper-case variable never do.
 */
const SKILL_NAME = /^[/$]?(?:[a-z0-9]+(?:-[a-z0-9]+)*:)?([a-z0-9]+(?:-[a-z0-9]+)*)$/u;

/** The bare id in a name that could be a skill. Whether it is one depends on the ids the comparison knows. */
export function skillName(name: string): string | undefined {
  return SKILL_NAME.exec(name)?.[1];
}

/** Skills some compared menu knows, which a text names and `menu` does not have. */
export function unavailable(menu: Menu, knownIds: ReadonlySet<string>, names: readonly string[]): readonly string[] {
  const has = new Set(menu.skills.map(({ id }) => id));
  const ids = names.flatMap((name) => skillName(name) ?? []);
  return [...new Set(ids.filter((id) => knownIds.has(id) && !has.has(id)))].sort(compareText);
}

/** Every stale name in the menu's own text, whether or not a request loads it. */
export function staticHandoffs(menu: Menu, knownIds: ReadonlySet<string>): readonly { readonly names: readonly string[]; readonly reference?: string; readonly skill: string }[] {
  return menu.skills.flatMap((skill) => [
    { names: unavailable(menu, knownIds, skill.namedIds), skill: skill.id },
    ...skill.references.map(({ namedIds, path }) => ({ names: unavailable(menu, knownIds, namedIds), reference: path, skill: skill.id })),
  ]).filter(({ names }) => names.length > 0);
}
