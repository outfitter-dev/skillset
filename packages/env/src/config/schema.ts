import { parseToml } from "../toml";

import { resolveIntentCoverage } from "../capabilities";
import { err, ok } from "./result";
import type { Result } from "./result";
import { validateCopyPattern } from "./schema-patterns";
import { validateSharedPaths } from "./schema-share";
import { configSchema, TARGETS } from "./schema-types";
import type { AuthoredConfig, BinerConfig } from "./schema-types";

export { TARGETS } from "./schema-types";
export type { BinerConfig, Target, OsCommands } from "./schema-types";

// Consumer lists in refusals come from capability facts, not hand-kept text.
const supporters = (intent: "share.copy" | "share.link"): string => {
  const names = TARGETS.filter(
    (target) => resolveIntentCoverage([target], intent) === "represented"
  );
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")}, or ${names.at(-1)}`
    : (names[0] ?? "no current target");
};

const normalizeConfig = (
  cfg: AuthoredConfig,
  copy: string[],
  link: string[]
): BinerConfig => ({
  claude: { mode: "native" },
  codex: cfg.codex?.name === undefined ? {} : { name: cfg.codex.name },
  setup: {
    run: cfg.setup?.run ?? [],
    ...(cfg.setup?.macos ? { macos: cfg.setup.macos } : {}),
    ...(cfg.setup?.linux ? { linux: cfg.setup.linux } : {}),
    ...(cfg.setup?.windows ? { windows: cfg.setup.windows } : {}),
  },
  share: { copy, link },
  targets: cfg.targets,
  teardown: { run: cfg.teardown?.run ?? [] },
  version: 1,
});

/** Validate a source-independent v1 environment declaration. */
export const parseBinerValue = (raw: unknown): Result<BinerConfig> => {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      errors: parsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
        return `biner.toml ${path}${issue.message}`;
      }),
      ok: false,
    };
  }

  const cfg = parsed.data;
  const errors: string[] = [];

  const dupes = cfg.targets.filter((t, i) => cfg.targets.indexOf(t) !== i);
  if (dupes.length > 0) {
    errors.push(
      `targets: duplicate entries: ${[...new Set(dupes)].join(", ")}`
    );
  }

  if (cfg.claude?.mode === "custom") {
    errors.push(
      '[claude] mode = "custom" is not available in v0.1 — custom worktree hooks arrive in ' +
        'phase 3 with the GitButler VCS adapter. Use mode = "native" (the default).'
    );
  }

  const copy = cfg.share?.copy ?? [];
  for (const pattern of copy) {
    errors.push(...validateCopyPattern(pattern));
  }

  if (
    copy.length > 0 &&
    resolveIntentCoverage(cfg.targets, "share.copy") === "unrepresented"
  ) {
    errors.push(
      `[share] copy: selected consumers (${cfg.targets.join(", ")}) cannot represent copy; select ${supporters("share.copy")}, or remove [share].copy`
    );
  }
  if (
    (cfg.share?.link?.length ?? 0) > 0 &&
    resolveIntentCoverage(cfg.targets, "share.link") === "unrepresented"
  ) {
    errors.push(
      `[share] link: selected consumers (${cfg.targets.join(", ")}) do not expose a verified native share-by-link surface; select ${supporters("share.link")}, or remove [share].link`
    );
  }

  const link = validateSharedPaths(copy, cfg.share?.link ?? [], errors);

  if (errors.length > 0) {
    return { errors, ok: false };
  }

  return ok(normalizeConfig(cfg, copy, link));
};

/** Parse and validate a `biner.toml` source string. */
export const parseBinerConfig = (source: string): Result<BinerConfig> => {
  let raw: unknown;
  try {
    raw = parseToml(source);
  } catch (error) {
    return err(
      `biner.toml is not valid TOML: ${error instanceof Error ? error.message : error}`
    );
  }

  return parseBinerValue(raw);
};
