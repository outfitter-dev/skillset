import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { readPendingChangeEntries } from "../change-entries";
import { addChangeEntry, migratePendingChangeEntries, updateChangeReason } from "../change-workflow";
import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
} from "../../../../scripts/test-helpers/git-remote";

const DIRECTIVE_LINES = [
  "Bump: major",
  "Group: linear:SET-1",
  "Ignored: yes",
  "Scope: skill:other",
  "scopes: skill:demo, skill:other",
];
const VALID_REASON = "Clarify the demo skill, whose Scope: and Bump: words sit inside a sentence.";

describe("change reasons and directive lines", () => {
  for (const line of DIRECTIVE_LINES) {
    test(`change add refuses a reason with the line ${line}`, async () => {
      const root = await fixture();
      const before = await changeFiles(root);

      await expect(add(root, `Tighten the demo instructions.\r\n${line}\nMore detail.`)).rejects.toThrow(
        `reason line 2 (${JSON.stringify(line)}) reads as a change directive`
      );

      expect(await changeFiles(root)).toEqual(before);
    });

    test(`change reason refuses a reason with the line ${line}`, async () => {
      const root = await fixture();
      const { entry } = await add(root, VALID_REASON);
      const before = await changeFiles(root);

      for (const append of [false, true]) {
        await expect(updateChangeReason(root, {
          append,
          reason: { kind: "inline", value: `${line}\nTighten the demo instructions.` },
          ref: entry.ref,
        })).rejects.toThrow("reads as a change directive");
      }

      expect(await changeFiles(root)).toEqual(before);
    });
  }

  for (const lineBreak of ["\n", "\r", "\r\n"]) {
    test(`change add refuses a group with the line break ${JSON.stringify(lineBreak)}`, async () => {
      const root = await fixture();
      const before = await changeFiles(root);

      await expect(add(root, VALID_REASON, `linear:SET-1${lineBreak}Ignored: yes`)).rejects.toThrow(
        "--group must be a single line"
      );

      expect(await changeFiles(root)).toEqual(before);
    });
  }

  test("keeps directive words inside a sentence as reason text", async () => {
    const root = await fixture();
    await add(root, VALID_REASON);

    expect(await readPendingChangeEntries(root)).toEqual([
      expect.objectContaining({ bump: "minor", ignored: false, reason: VALID_REASON, scopes: ["skill:demo"] }),
    ]);
  });

  test("change migrate refuses a frontmatter reason with a directive line", async () => {
    const root = await fixture();
    const legacy = join(root, ".skillset/changes/legacy.md");
    await mkdir(join(root, ".skillset/changes"), { recursive: true });
    await writeFile(
      legacy,
      "---\nid: abcdef123456\nbump: patch\nscope: skill:demo\nevidence:\n  sourceHash: sha256:0\n---\n\nTighten the demo.\nIgnored: yes\n",
      "utf8"
    );
    const before = await changeFiles(root);

    await expect(migratePendingChangeEntries(root, { write: true })).rejects.toThrow("reads as a change directive");

    expect(await changeFiles(root)).toEqual(before);
  });
});

async function add(root: string, reason: string, group?: string) {
  return addChangeEntry(root, {
    bump: "minor",
    ...(group === undefined ? {} : { group }),
    reason: { kind: "inline", value: reason },
    scopes: ["skill:demo"],
    since: "HEAD",
  });
}

async function changeFiles(root: string): Promise<Record<string, string>> {
  const directory = join(root, ".skillset/changes");
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => []);
  const files: Record<string, string> = {};
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[path] = await readFile(path, "utf8");
  }
  return files;
}

async function fixture(): Promise<string> {
  const disposableRoot = await createTestGitFixtureRoot("skillset-change-reason-directives-");
  const root = await mkdtemp(join(disposableRoot, "repo-"));
  const skillPath = join(root, ".skillset/skills/demo/SKILL.md");
  await mkdir(join(root, ".skillset/skills/demo"), { recursive: true });
  await writeFile(join(root, "skillset.yaml"), "skillset:\n  name: reason-directives-test\n  version: 0.1.0\nclaude: true\ncodex: false\n", "utf8");
  await writeFile(skillPath, skill("Baseline body."), "utf8");
  await initializeTestGitRepository(root, { disposableRoot });
  await writeFile(skillPath, skill("Changed body."), "utf8");
  return root;
}

function skill(body: string): string {
  return `---\nname: demo\ndescription: Demo skill.\nversion: 0.1.0\n---\n\n${body}\n`;
}
