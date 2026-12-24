// Runs the real `applyRelease` and ends this process without any cleanup
// just before the first applied pending file is removed.
import { applyRelease } from "../release";

const root = process.argv[2];
if (root === undefined) throw new Error("usage: release-apply-crash-child <root>");

await applyRelease(root, {
  beforePendingRemoval: () => {
    process.kill(process.pid, "SIGKILL");
    return new Promise<void>(() => {});
  },
});
