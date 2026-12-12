import { names } from "./schema";

/** These CLIs put command names in a two-space indented final help section.
 * Wrapped descriptions are further indented. Only the names are evidence. */
export const commandNames = (help: string, heading: string): string[] => {
  const lines = help.split(/\r?\n/u);
  const start = lines.indexOf(heading);
  if (start === -1) {
    throw new Error(`Missing ${heading} in CLI help`);
  }
  const commands: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || line.startsWith("    ")) {
      continue;
    }
    const command =
      /^ {2}(?<command>[a-z][a-z0-9-]*(?:\|[a-z][a-z0-9-]*)*)(?:\s|$)/u.exec(
        line
      )?.groups?.command;
    if (!command) {
      throw new Error(`Unexpected command in ${heading}: ${line}`);
    }
    commands.push(...command.split("|"));
  }
  return names(commands, heading);
};
