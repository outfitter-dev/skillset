import { join } from "node:path";

import { writeAtomicFileSet } from "../atomic-file-set";

// Usage: <root> <hook> <index>. Replaces three files and ends the process
// with SIGKILL at the named hook of the indexed file.
const [root, hook, index] = process.argv.slice(2);
if (root === undefined || hook === undefined || index === undefined) {
  throw new Error("usage: <root> <beforeInstall|beforeReplace> <index>");
}
const die = (at: number): void => {
  if (at !== Number(index)) return;
  process.kill(process.pid, "SIGKILL");
  Bun.sleepSync(10_000);
};
await writeAtomicFileSet(
  root,
  ["catalog/marketplace.json", "other/marketplace.json", "skillset.lock"].map((path) => ({
    content: `${path} after\n`,
    path: join(root, path),
  })),
  { [hook]: (_path: string, at: number) => die(at) }
);
process.exit(3);
