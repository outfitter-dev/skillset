import { writeFileSync } from "node:fs";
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

/**
 * Replaces one directory with a file and one file with a directory. A child
 * path is then looked up below a regular file, before or after the operation.
 */
export const shapeCrashPlan: WorkspaceTransactionPlan = {
  deletes: ["shape/dir/a.md", "shape/dir/b.md", "shape/file"],
  writes: [
    { content: "now a file\n", path: "shape/dir" },
    { content: "now a child\n", path: "shape/file/child.md" },
    { content: "z after\n", path: "shape/z.md" },
  ],
};

export async function seedShapeWorkspace(root: string): Promise<void> {
  await mkdir(join(root, "shape/dir"), { recursive: true });
  await writeFile(join(root, "shape/dir/a.md"), "a before\n");
  await writeFile(join(root, "shape/dir/b.md"), "b before\n");
  await writeFile(join(root, "shape/file"), "file before\n");
  await writeFile(join(root, "shape/z.md"), "z before\n");
}

/**
 * Replacements that start with the bytes they replace. An original that is
 * back at its path then looks like an unfinished copy of its replacement.
 */
const PREFIX_SEED = { "p/empty": "", "p/old": "old\n", "p/one": "a" };
const PREFIX_WRITES = { "p/empty": "xyz", "p/fresh": "fresh\n", "p/one": "abc" };
export const prefixCrashPlan: WorkspaceTransactionPlan = {
  deletes: ["p/old"],
  writes: Object.entries(PREFIX_WRITES).map(([path, content]) => ({ content, path })),
};

export async function seedPrefixWorkspace(root: string): Promise<void> {
  await mkdir(join(root, "p"), { recursive: true });
  for (const [path, content] of Object.entries(PREFIX_SEED)) await writeFile(join(root, path), content);
}

/** Renames a file to the same name in another case. */
export const caseCrashPlan: WorkspaceTransactionPlan = {
  moves: [{ from: "docs/readme.md", to: "docs/README.md" }],
};

/** Moves two files and rewrites each at its new name, one of them only in case. */
export const rewriteCrashPlan: WorkspaceTransactionPlan = {
  moves: [
    { from: "docs/a.md", to: "docs/b.md" },
    { from: "docs/readme.md", to: "docs/README.md" },
  ],
  writes: [
    { content: "b after\n", path: "docs/b.md" },
    { content: "README after\n", path: "docs/README.md" },
  ],
};

/** Moves two files to new names and writes a third. */
export const moveCrashPlan: WorkspaceTransactionPlan = {
  moves: [
    { from: "docs/a.md", to: "docs/b.md" },
    { from: "docs/c.md", to: "docs/d.md" },
  ],
  writes: [
    { content: "z after\n", path: "docs/z.md" },
  ],
};

export async function seedRewriteWorkspace(root: string): Promise<void> {
  await mkdir(join(root, "docs"), { recursive: true });
  await writeFile(join(root, "docs/a.md"), "a before\n");
  await writeFile(join(root, "docs/c.md"), "c before\n");
  await writeFile(join(root, "docs/readme.md"), "readme before\n");
}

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
  readonly hook: "apply" | "file-copy" | "journal-removal" | "preimage" | "rollback" | "write-install";
  readonly index: number;
  /** For `file-copy`: the copy already wrote its first byte. */
  readonly partial?: boolean;
  readonly plan?: "case" | "prefix" | "rewrite" | "shape" | "move";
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
  let copies = 0;
  const plans = { case: caseCrashPlan, crash: crashPlan, prefix: prefixCrashPlan, rewrite: rewriteCrashPlan, shape: shapeCrashPlan, move: moveCrashPlan };
  const hooks: WorkspaceTransactionTestHooks = {
    ...(point.hook === "file-copy"
      ? {
          failExclusiveCreateWrite: (path: string) => {
            if (copies === point.index) {
              // Copies of new content come first, copies of originals after them.
              const source: Record<string, string> =
                copies < Object.keys(PREFIX_WRITES).length ? PREFIX_WRITES : PREFIX_SEED;
              if (point.partial === true) writeFileSync(join(root, path), (source[path] ?? "").slice(0, 1));
              die();
            }
            copies += 1;
            return undefined;
          },
          failHardLink: () => Object.assign(new Error("unsupported"), { code: "EPERM" }),
        }
      : {}),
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
  await applyWorkspaceTransaction(root, plans[point.plan ?? "crash"], { testHooks: hooks }).catch(() => undefined);
  // Reaching this line means the crash point was past the end of the phase.
  process.exit(3);
}
