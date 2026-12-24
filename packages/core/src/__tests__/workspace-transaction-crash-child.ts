import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import {
  applyWorkspaceTransaction,
  type WorkspaceTransactionPlan,
  type WorkspaceTransactionTestHooks,
} from "../workspace-transaction";
import { WORKSPACE_TRANSACTION_JOURNAL_PREFIX } from "../workspace-transaction-journal";

/**
 * A workspace and one plan that between them use every kind of operation:
 * replaced files (one of them a hand-kept settings file), a delete, a
 * directory move with a write into the moved tree, a copy, new files in new
 * directories, a stream append and a new-file append.
 */
export const USER_SETTINGS =
  '{\n  "permissions": { "deny": ["Bash(rm -rf *)"] },\n  "hooks": { "Stop": [{ "command": "say done" }] }\n}\n';

export async function seedCrashWorkspace(root: string): Promise<void> {
  const files: Record<string, string> = {
    ".claude/settings.json": USER_SETTINGS,
    "ledger.jsonl": '{"id":"trunk"}\n',
    "out/a.md": "a before\n",
    "out/b.md": "b before\n",
    "out/c.md": "c before\n",
    "skillset.lock": "lock before\n",
    "source/notes/NOTES.md": "notes\n",
    "source/review/SKILL.md": "review before\n",
    "source/review/extra/helper.md": "helper\n",
    "stale/old.md": "old\n",
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

export const crashPlan: WorkspaceTransactionPlan = {
  appends: [
    { path: "ledger.jsonl", records: () => [{ id: "ours-1" }, { id: "ours-2" }] },
    {
      newFile: { current: async () => "", fileName: () => "event.jsonl" },
      path: "events/pending",
      records: () => [{ id: "event" }],
    },
  ],
  copies: [{ from: "source/notes", to: "source/notes-copy" }],
  deletes: ["stale/old.md"],
  moves: [{ from: "source/review", to: "source/audit" }],
  removeEmptyParents: true,
  writes: [
    { content: '{\n  "hooks": {}\n}\n', path: ".claude/settings.json" },
    { content: "a after\n", path: "out/a.md" },
    { content: "b after\n", path: "out/b.md" },
    { content: "new\n", expectedAbsent: true, path: "out/new/deep/fresh.md" },
    { content: "lock after\n", path: "skillset.lock" },
    { content: "audit after\n", path: "source/audit/SKILL.md" },
  ],
};

/** Every file under `root` with its bytes, plus every directory, sorted. */
export async function snapshotTree(root: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const key = relative(root, path);
      if (entry.isDirectory()) {
        snapshot[`${key}/`] = "<directory>";
        await walk(path);
      } else {
        snapshot[key] = await readFile(path, "utf8");
      }
    }
  };
  await walk(root);
  return Object.fromEntries(Object.entries(snapshot).toSorted(([left], [right]) => (left < right ? -1 : 1)));
}

export async function journalsAt(root: string): Promise<readonly string[]> {
  return (await readdir(root)).filter((name) => name.startsWith(WORKSPACE_TRANSACTION_JOURNAL_PREFIX));
}

/**
 * Where the child stops. `kill` ends the process with SIGKILL at the named
 * hook; `fail` throws there so the rollback starts, and `killRollback` then
 * ends the process part-way through that rollback.
 */
export interface CrashPoint {
  readonly fail?: number;
  readonly hook: "apply" | "journal-removal" | "preimage" | "rollback" | "write-install";
  readonly index: number;
}

const die = (): never => {
  process.kill(process.pid, "SIGKILL");
  // SIGKILL is not delivered synchronously on every platform.
  Bun.sleepSync(10_000);
  throw new Error("unreachable");
};

if (import.meta.main) {
  const [root, encoded] = process.argv.slice(2);
  if (root === undefined || encoded === undefined) throw new Error("usage: <root> <crash point json>");
  const point = JSON.parse(encoded) as CrashPoint;
  let installs = 0;
  const hooks: WorkspaceTransactionTestHooks = {
    beforeApply: (_operation, index) => {
      if (point.hook === "apply" && index === point.index) die();
      if (point.fail === index) throw new Error("injected failure");
    },
    beforeJournalRemoval: () => {
      if (point.hook === "journal-removal") die();
    },
    beforePreimageStage: (_path, index) => {
      if (point.hook === "preimage" && index === point.index) die();
    },
    beforeRollback: (_action, index) => {
      if (point.hook === "rollback" && index === point.index) die();
    },
    beforeWriteInstall: () => {
      if (point.hook === "write-install" && installs === point.index) die();
      installs += 1;
    },
  };
  await applyWorkspaceTransaction(root, crashPlan, { testHooks: hooks }).catch(() => undefined);
  // Reaching this line means the crash point was past the end of the phase.
  process.exit(3);
}
