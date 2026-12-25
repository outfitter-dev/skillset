import type { LintAccess } from "./evidence";

/** One spelling for `Bash(git:*)` and `Bash(git *)`, and for an MCP server's name and all of its tools. */
const normalize = (entry: string): string =>
  entry.replace(/:\*\)$/u, " *)").replace(/^mcp__(?:(?!__)[^*])+$/u, "$&__*");

const WRITING_IN = "writing in ";

/** A grant to write anywhere below a directory. */
export const writingIn = (directory: string): string => `${WRITING_IN}${directory}`;

const isWithin = (directory: string, path: string): boolean => {
  const segments = (value: string) => value.split("/").filter((segment) => segment !== "" && segment !== ".");
  const inner = segments(path);
  return directory.startsWith("/") === path.startsWith("/") && !inner.includes("..") &&
    segments(directory).every((segment, index) => segment === inner[index]);
};

/**
 * Whether every call that `entry` matches, `pattern` matches too. When that is
 * not certain the answer is no, so a doubtful change is reported.
 */
const covers = (pattern: string, entry: string): boolean => {
  const wide = normalize(pattern);
  const narrow = normalize(entry);
  if (wide === "*" || wide === narrow) return true;
  if (wide.startsWith(WRITING_IN)) {
    return narrow.startsWith(WRITING_IN) && isWithin(wide.slice(WRITING_IN.length), narrow.slice(WRITING_IN.length));
  }
  if (wide.startsWith("mcp__")) {
    const prefix = wide.slice(0, -1);
    return wide.endsWith("*") && !prefix.includes("*") && narrow.startsWith(prefix);
  }
  const [, tool, command] = /^([^()]+)(?:\((.*)\))?$/u.exec(wide) ?? [];
  if (tool === undefined || !narrow.startsWith(`${tool}(`)) return false;
  if (command === undefined || command === "*") return true;
  // Only command rules are prefixes. A path pattern can stop at one directory.
  if ((tool !== "Bash" && tool !== "PowerShell") || !command.endsWith("*")) return false;
  const prefix = command.slice(0, -1);
  const call = narrow.slice(tool.length + 1, -1);
  return !prefix.includes("*") && (call.startsWith(prefix) || (prefix.endsWith(" ") && call === prefix.trimEnd()));
};

const missingFrom = (entries: readonly string[], kept: readonly string[]): readonly string[] =>
  entries.filter((entry) => !kept.some((other) => covers(other, entry)));

/** Each way `after` allows more than `before`, in words. Empty when it allows the same or less. */
export const widenedAccess = (before: LintAccess, after: LintAccess): readonly string[] => {
  const allowed = missingFrom(after.grants, before.grants);
  // When only the grants are left, a denial that is gone matters if a grant now reaches the tool.
  const undenied = after.denials.includes("*")
    ? before.denials.filter((entry) => entry !== "*" && after.grants.some((grant) => covers(grant, entry) || covers(entry, grant)))
    : missingFrom(before.denials.filter((entry) => entry !== "*"), after.denials);
  return [
    ...(allowed.length === 0 ? [] : [`now allows ${allowed.map((entry) => entry === "*" ? "everything" : entry).join(", ")}`]),
    ...(undenied.length === 0 ? [] : [`no longer denies ${undenied.join(", ")}`]),
    ...before.limits.filter((limit) => !after.limits.includes(limit)).map((limit) => `no longer ${limit}`),
  ];
};

/** What a target allows when several of its files describe one unit: anything that any of them allows. */
export const widestAccess = (left: LintAccess, right: LintAccess): LintAccess => ({
  denials: [
    ...left.denials.filter((entry) => right.denials.some((other) => covers(other, entry))),
    ...right.denials.filter((entry) => left.denials.some((other) => covers(other, entry))),
  ].filter((entry, index, all) => all.indexOf(entry) === index),
  grants: [...new Set([...left.grants, ...right.grants])],
  limits: left.limits.filter((limit) => right.limits.includes(limit)),
});
