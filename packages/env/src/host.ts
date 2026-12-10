/**
 * Harness auto-detection — describes the CURRENT RUNTIME to hooks and
 * diagnostics. It NEVER selects compilation targets; `targets` in
 * biner.toml does. Override order: --harness flag > BINER_HARNESS > detection.
 */

export type Harness =
  | "claude"
  | "codex"
  | "cursor"
  | "factory"
  | "github"
  | "t3code"
  | "generic";

export interface HostInfo {
  readonly harness: Harness;
  /** Remote/cloud contexts never get lifecycle — setup guidance only. */
  readonly remote: boolean;
}

export const detectHost = (
  env: Readonly<Record<string, string | undefined>>,
  override?: string
): HostInfo => {
  const harness = ((): Harness => {
    if (override !== undefined && override.length > 0) {
      const known: readonly Harness[] = [
        "claude",
        "codex",
        "cursor",
        "factory",
        "github",
        "t3code",
        "generic",
      ];
      const match = known.find((h) => h === override);
      if (match !== undefined) {
        return match;
      }
      return "generic";
    }
    if (
      env["T3CODE_THREAD_ID"] !== undefined ||
      env["T3CODE_PROJECT_ROOT"] !== undefined ||
      env["T3CODE_WORKTREE_PATH"] !== undefined
    ) {
      return "t3code";
    }
    if (
      env["CLAUDECODE"] !== undefined ||
      env["CLAUDE_PROJECT_DIR"] !== undefined
    ) {
      return "claude";
    }
    if (env["CODEX_WORKTREE_PATH"] !== undefined) {
      return "codex";
    }
    if (env["CURSOR_AGENT"] !== undefined) {
      return "cursor";
    }
    if (env["FACTORY_PROJECT_DIR"] !== undefined) {
      return "factory";
    }
    if (env["GITHUB_WORKSPACE"] !== undefined) {
      return "github";
    }
    return "generic";
  })();
  return { harness, remote: env["CLAUDE_CODE_REMOTE"] !== undefined };
};
