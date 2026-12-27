export const CLI_COMMANDS = [
  "build", "change", "check", "create", "dev", "diff", "distribute", "draft",
  "eval", "explain", "hooks", "import", "init",
  "list", "lookup", "marketplace", "move", "new", "promote", "release",
  "reconcile", "refactor", "rename", "report", "resolve", "restore", "status", "test", "trial", "update",
] as const;

export type CliCommand = (typeof CLI_COMMANDS)[number];

export const CLI_LEAF_SUBCOMMANDS: Readonly<Partial<Record<CliCommand, readonly string[]>>> = {
  change: ["add", "amend", "check", "history", "ignore", "list", "migrate", "reason", "refresh", "show", "split", "status"],
  distribute: ["plan"],
  eval: ["list", "run", "status", "tail"],
  hooks: ["context", "print", "run", "setup"],
  lookup: ["features"],
  marketplace: ["check", "update"],
  release: ["amend", "apply", "audit", "plan"],
  report: ["show"],
  test: ["list", "status", "tail", "worker"],
  trial: ["brief", "check", "facts", "fix", "replay", "compare", "serve"],
};

const CLI_COMMAND_SET = new Set<string>(CLI_COMMANDS);

export function isCliCommand(value: string | undefined): value is CliCommand {
  return value !== undefined && CLI_COMMAND_SET.has(value);
}

export function renderExpectedCliCommands(): string {
  const last = CLI_COMMANDS.at(-1);
  return `${CLI_COMMANDS.slice(0, -1).join(", ")}, or ${last}`;
}
