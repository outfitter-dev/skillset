import { parseToml } from "./toml";

import { capability, resolveConfiguredCoverage } from "./capabilities";
import type { IntentCoverageReport } from "./capabilities";
import { ok } from "./config/result";
import { parseBinerConfig, parseBinerValue } from "./config/schema";
import type { Target } from "./config/schema";
import { hasProvenanceMarker } from "./emit/provenance";
import { detectHost } from "./host";
import type { HostInfo } from "./host";
import type { DriftReport } from "./ownership/drift";
import { check } from "./pipeline-check";
import { readRepoFile, readRepoFileResult } from "./pipeline-io";
import type { Env, SourceInput } from "./pipeline-types";
import {
  CODEX_ENV_PATH,
  isAppOwnedEnvironment,
} from "./surfaces/codex-environment";
import { CLAUDE_SETTINGS_PATH } from "./surfaces/native";

export interface DoctorReport {
  readonly host: HostInfo;
  readonly configOk: boolean;
  readonly configErrors: readonly string[];
  readonly checkErrors: readonly string[];
  readonly targets: readonly Target[];
  readonly notes: readonly string[];
  readonly drift: DriftReport | null;
  /** Compiled intent/consumer coverage — representation, never execution evidence. */
  readonly coverage: readonly IntentCoverageReport[];
}

/** `doctor`: read-only diagnostics; works pre-trust and without biner.toml. */
// oxlint-disable-next-line complexity -- preserve the verified Biner compatibility branches
export const doctor = (
  repoRoot: string,
  env: Env,
  harnessOverride?: string,
  input?: SourceInput
): DoctorReport => {
  const host = detectHost(env, harnessOverride);
  const notes: string[] = [];
  const sourceRead =
    input === undefined
      ? readRepoFileResult(repoRoot, "biner.toml")
      : ok(input.source);

  if (!sourceRead.ok || sourceRead.value === null) {
    return {
      checkErrors: [],
      configErrors: sourceRead.ok
        ? [`no biner.toml in ${repoRoot}`]
        : sourceRead.errors,
      configOk: false,
      coverage: [],
      drift: null,
      host,
      notes: ["run `biner init` to discover surfaces and create one"],
      targets: [],
    };
  }
  const source = sourceRead.value;

  const config =
    input === undefined
      ? parseBinerConfig(source)
      : parseBinerValue(input.value);
  if (!config.ok) {
    return {
      checkErrors: [],
      configErrors: config.errors,
      configOk: false,
      coverage: [],
      drift: null,
      host,
      notes,
      targets: [],
    };
  }

  const cfg = config.value;
  if (cfg.targets.includes("claude")) {
    if (cfg.teardown.run.length > 0) {
      notes.push(
        `claude: [teardown] is not compiled — ${capability("claude", "teardown").caveat}`
      );
    }
    if (
      cfg.setup.run.length > 0 ||
      cfg.setup.macos !== undefined ||
      cfg.setup.linux !== undefined
    ) {
      notes.push(
        `claude: setup runs via ${capability("claude", "setup").lifecyclePath}. ${capability("claude", "setup").caveat}`
      );
    }
    const settings = readRepoFile(repoRoot, CLAUDE_SETTINGS_PATH);
    if (
      settings !== null &&
      /"WorktreeCreate"/u.test(settings) &&
      cfg.share.copy.length > 0
    ) {
      notes.push(
        "claude: a WorktreeCreate hook exists in settings.json — custom hooks DISABLE " +
          ".worktreeinclude processing, so [share] copy would not run for --worktree. " +
          "Remove the hook or drop the copy entries."
      );
    }
  }
  if (cfg.targets.includes("codex")) {
    const codexSetup = capability("codex", "setup");
    notes.push(
      `codex: setup and observed cleanup apply to ${codexSetup.platformBoundary}. ` +
        `${codexSetup.caveat} Run [setup] manually outside that boundary.`
    );
    if (cfg.share.copy.length > 0) {
      notes.push(
        `codex: [share] copy uses .worktreeinclude for ${capability("codex", "share.copy").platformBoundary}. ${capability("codex", "share.copy").caveat}`
      );
    }
    const envFile = readRepoFile(repoRoot, CODEX_ENV_PATH);
    if (
      envFile !== null &&
      !hasProvenanceMarker(envFile) &&
      !isAppOwnedEnvironment(envFile)
    ) {
      notes.push(
        `codex: ${CODEX_ENV_PATH} exists but matches neither the app schema nor biner ` +
          `provenance — unrecognized shape; apply will refuse (fail closed).`
      );
    }
    if (envFile !== null && hasProvenanceMarker(envFile)) {
      try {
        const parsed = parseToml(envFile);
        if (parsed["actions"] !== undefined) {
          notes.push(
            `codex: ${CODEX_ENV_PATH} carries app-added [[actions]] — biner preserves ` +
              `them through managed rewrites (they are app content, not compiled from biner.toml).`
          );
        }
      } catch {
        // unparseable managed file will surface as drift/refusal elsewhere
      }
    }
  }
  if (cfg.targets.includes("bb")) {
    notes.push(
      `bb: setup runs via ${capability("bb", "setup").lifecyclePath}. ${capability("bb", "setup").caveat} ` +
        "Commands run through bb's native lifecycle and must be idempotent."
    );
    if (cfg.teardown.run.length > 0) {
      notes.push(
        `bb: [teardown] is not compiled — ${capability("bb", "teardown").caveat}`
      );
    }
  }
  if (cfg.targets.includes("cursor")) {
    if (
      cfg.setup.run.length > 0 ||
      cfg.setup.macos !== undefined ||
      cfg.setup.linux !== undefined
    ) {
      const setupFact = capability("cursor", "setup");
      notes.push(
        `cursor: setup runs via ${setupFact.lifecyclePath}. ${setupFact.caveat}`
      );
    }
    if (cfg.teardown.run.length > 0) {
      notes.push(
        `cursor: [teardown] is not compiled — ${capability("cursor", "teardown").caveat}`
      );
    }
  }
  if (cfg.targets.includes("t3code")) {
    if (
      cfg.setup.run.length > 0 ||
      cfg.setup.macos !== undefined ||
      cfg.setup.linux !== undefined
    ) {
      const setupFact = capability("t3code", "setup");
      notes.push(
        `t3code: setup runs via ${setupFact.lifecyclePath}. ${setupFact.caveat}`
      );
    }
    if (cfg.teardown.run.length > 0) {
      const teardownFact = capability("t3code", "teardown");
      notes.push(
        `t3code: teardown runs via ${teardownFact.lifecyclePath}. ${teardownFact.caveat}`
      );
    }
  }

  const checked = check(repoRoot, env, input);
  return {
    checkErrors: checked.ok ? [] : checked.errors,
    configErrors: [],
    configOk: true,
    coverage: resolveConfiguredCoverage(cfg),
    drift: checked.ok ? checked.value.report : null,
    host,
    notes,
    targets: cfg.targets,
  };
};
