import { z } from "zod";

export type Target = "claude" | "codex" | "bb" | "cursor" | "t3code";
export const TARGETS: readonly Target[] = [
  "claude",
  "codex",
  "bb",
  "cursor",
  "t3code",
];

const command = z.string().min(1, "commands must not be empty");
const commandList = z.array(command);

const osTable = z.strictObject({ run: commandList });

const setupSchema = z.strictObject({
  linux: osTable.optional(),
  macos: osTable.optional(),
  run: commandList.optional(),
  windows: osTable.optional(),
});

const teardownSchema = z.strictObject({ run: commandList });

const shareSchema = z.strictObject({
  copy: z.array(z.string().min(1)).optional(),
  link: z.array(z.string().min(1)).optional(),
});

const claudeSchema = z.strictObject({
  mode: z.enum(["native", "custom"]).optional(),
});

const codexSchema = z.strictObject({
  // environment.toml requires a display name; nothing machine-independent
  // exists to derive one from (directory and remote names vary per clone),
  // so determinism demands it be authored.
  name: z
    .string()
    .min(1)
    .regex(
      // oxlint-disable-next-line no-control-regex -- display names cannot contain control characters
      /^[^\u0000-\u001F\u007F]+$/u,
      "codex name must not contain control characters"
    )
    .optional(),
});

export const configSchema = z.strictObject({
  claude: claudeSchema.optional(),
  codex: codexSchema.optional(),
  setup: setupSchema.optional(),
  share: shareSchema.optional(),
  targets: z
    .array(z.enum(TARGETS))
    .min(
      1,
      "`targets` must name at least one target — harness detection never decides"
    ),
  teardown: teardownSchema.optional(),
  version: z.literal(1, {
    error: "biner.toml `version` must be 1 (the only published config version)",
  }),
});

export interface OsCommands {
  readonly run: readonly string[];
}

/** Validated, normalized authoring config. */
export interface BinerConfig {
  readonly version: 1;
  readonly targets: readonly Target[];
  readonly setup: {
    readonly run: readonly string[];
    readonly macos?: OsCommands;
    readonly linux?: OsCommands;
    readonly windows?: OsCommands;
  };
  readonly teardown: { readonly run: readonly string[] };
  readonly share: {
    readonly copy: readonly string[];
    readonly link: readonly string[];
  };
  readonly claude: { readonly mode: "native" };
  readonly codex: { readonly name?: string };
}

export type AuthoredConfig = z.infer<typeof configSchema>;
