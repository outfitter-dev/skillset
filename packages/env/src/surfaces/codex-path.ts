export const CODEX_ENV_PATH = ".codex/environments/environment.toml";

export const parseError = (operation: string, error: unknown): string => {
  const detail =
    error instanceof Error ? error.message : `unknown error: ${String(error)}`;
  return `${CODEX_ENV_PATH}: ${operation} failed (${detail})`;
};
