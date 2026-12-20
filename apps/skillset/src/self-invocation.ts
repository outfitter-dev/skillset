/** How the running CLI was started: the Bun executable and its entry module. */
export interface CliRuntime {
  readonly executable: string;
  readonly main: string;
}

// Bun names a compiled binary's embedded entry `/$bunfs/root/<name>` on POSIX and `B:/~BUN/root/<name>`
// on Windows; accept either separator there.
const COMPILED_ENTRYPOINT = /^(?:\/\$bunfs\/root\/|[A-Za-z]:[\\/]~BUN[\\/]root[\\/])/u;

/**
 * The argv prefix that starts this CLI again. A compiled binary embeds its entry module, so it
 * runs as the executable alone; passing the embedded `$bunfs` path would arrive as the first
 * user argument. From source, Bun needs the entry module after the executable.
 */
export function selfInvocationArgv(runtime: CliRuntime = { executable: process.execPath, main: Bun.main }): string[] {
  return COMPILED_ENTRYPOINT.test(runtime.main) ? [runtime.executable] : [runtime.executable, runtime.main];
}
