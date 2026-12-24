import { writeFile } from "node:fs/promises";

import { applyWorkspaceTransaction } from "@skillset/core/internal/workspace-transaction";

import { withWorkspaceWriteSignals } from "../process-signals";

// Usage: <mode> <root> <ready file>. `write` holds a workspace write open at
// its second file until the parent has had time to signal; `late` holds it
// open after its last step, when it can no longer stop; `idle` runs no
// workspace write at all.
const [mode, root, ready] = process.argv.slice(2);
if (mode === undefined || root === undefined || ready === undefined) {
  throw new Error("usage: <write|late|idle> <root> <ready file>");
}

await withWorkspaceWriteSignals(async () => {
  if (mode === "idle") {
    await writeFile(ready, "");
    await Bun.sleep(10_000);
    return;
  }
  await applyWorkspaceTransaction(
    root,
    {
      deletes: ["stale.md"],
      writes: [
        { content: "{}\n", path: ".claude/settings.json" },
        { content: "a after\n", path: "a.md" },
        { content: "b after\n", path: "b.md" },
      ],
    },
    {
      testHooks: {
        beforeJournalRemoval: async () => {
          if (mode !== "late") return;
          await writeFile(ready, "");
          await Bun.sleep(500);
        },
        beforeWriteInstall: async (path) => {
          if (mode !== "write" || path !== "a.md") return;
          await writeFile(ready, "");
          await Bun.sleep(500);
        },
      },
    }
  );
});
console.log("finished");
