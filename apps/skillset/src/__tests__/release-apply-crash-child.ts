// Runs the real `applyRelease` and ends this process without any cleanup
// just before the first applied pending file is removed, or, with `build`,
// after the last one is gone and before the generated output is built. The
// name of a record stops it right after that record reached the disk. With
// `restore` the build fails and the process ends before the first file is put
// back.
import { applyRelease } from "../release";

const root = process.argv[2];
const stage = process.argv[3];
if (root === undefined) throw new Error("usage: release-apply-crash-child <root> [build|restore|ledger|history|state|releases]");

const die = (): Promise<void> => {
  process.kill(process.pid, "SIGKILL");
  return new Promise<void>(() => {});
};
await applyRelease(root, {
  afterRecord: async (record) => {
    if (record === stage) await die();
  },
  ...(stage === "build"
    ? { beforeBuild: die }
    : stage === "restore"
      ? {
          beforeBuild: () => {
            throw new Error("injected build failure");
          },
          beforeRestore: die,
        }
      : { beforePendingRemoval: die }),
});
