/**
 * Stay quiet when the reader of standard output goes away, as `head` does.
 * Without a handler, the runtime prints the write error with a stack trace.
 * `then` runs once, for a command that has more to do than its one write.
 */
export function onClosedOutput(then: () => void = () => {}): void {
  let closed = false;
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    if (closed) return;
    closed = true;
    then();
  });
}
