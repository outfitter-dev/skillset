import { expect, test } from "bun:test";
import {
  chmod,
  link,
  mkdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import {
  buildSkillsetResult,
  diffSkillsetResult,
  ISOLATED_OUT_ROOT,
} from "../build";
import { supportsGeneratedFileModes } from "../generated-file-mode";
import { resolveRepoOperationalCachePath } from "../operational-cache";
import {
  projectSessionStartPath,
  SESSION_START_COMMAND,
} from "../render-project-hooks";
import { applyWorkspaceTransaction } from "../workspace-transaction";

const original = '{ "foreign" : "old" }\n';
const other = '{ "foreign" : "new" }\n';

const fixture = async (
  target: "claude" | "codex",
  mode = "on",
  { isolated = false, island = false, toDefault = false } = {}
) => {
  const root = await createTestFixtureRoot("skillset-hook-case-");
  const xdg = {
    env: { XDG_CACHE_HOME: path.join(root, "cache") },
    homeDir: root,
  };
  const options = isolated ? { isolated: true, xdg } : {};
  const dest = isolated
    ? path.join(resolveRepoOperationalCachePath(root, xdg), "latest")
    : root;
  const config = (projectRoot: string | undefined, hook: string) =>
    `compile:\n  targets: [${target}]\n  session_start_hook: ${hook}\n${
      projectRoot === undefined
        ? ""
        : `${target}:\n  projectRoot: ${projectRoot}\n`
    }`;
  const fromRoot = toDefault ? ".Claude" : "case-root/Provider";
  const toRoot = toDefault ? undefined : "case-root/provider";
  const old = projectSessionStartPath(target, fromRoot);
  const next = projectSessionStartPath(target, toRoot);
  const from = path.join(dest, old);
  const to = path.join(dest, next);
  const lock = path.join(dest, "skillset.lock");
  await Bun.write(path.join(root, "skillset.yaml"), config(fromRoot, "on"));
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/skillset.yaml"),
    "skillset:\n  name: demo\n"
  );
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/skills/a/SKILL.md"),
    "---\nname: a\ndescription: A.\n---\nA.\n"
  );
  const source = path.join(root, ".skillset/_claude/settings.json");
  await Bun.write(island ? source : from, original);
  expect(await buildSkillsetResult(root, options)).toMatchObject({ ok: true });
  expect(await readFile(from, "utf-8")).toContain(SESSION_START_COMMAND);
  const alias = await Bun.file(to).exists();
  await writeFile(path.join(root, "skillset.yaml"), config(toRoot, mode));
  return { alias, from, lock, next, old, options, root, source, to };
};

for (const target of ["claude", "codex"] as const) {
  for (const mode of ["on", "off"] as const) {
    test(`${target} moves only the owned hook across a case-only root change (${mode})`, async () => {
      const { alias, from, lock, next, root, to } = await fixture(target, mode);
      if (!alias) {
        await Bun.write(to, other);
      }
      if (supportsGeneratedFileModes()) {
        await chmod(from, 0o600);
      }
      const moved = await buildSkillsetResult(root);
      expect(moved.ok).toBe(true);
      // Mixing native separators with lock paths can delete this unrelated
      // managed skill as "stale" on one build and resurrect it on the next.
      const skill = "plugins/demo/skills/a/SKILL.md";
      expect(moved.writes.deletedPaths).toEqual([]);
      expect(moved.data.map((file) => file.path)).toContain(skill);
      expect(await Bun.file(path.join(root, skill)).exists()).toBe(true);
      const before = await readFile(from, "utf-8");
      const after = await readFile(to, "utf-8");
      expect(before).toContain('"foreign" : "old"');
      if (supportsGeneratedFileModes()) {
        const info = await stat(from);
        // oxlint-disable-next-line no-bitwise -- Isolate POSIX permission bits.
        expect(info.mode & 0o777).toBe(0o600);
      }
      if (!alias) {
        expect(before).not.toContain(SESSION_START_COMMAND);
        expect(after).toContain('"foreign" : "new"');
      }
      expect(after.split(SESSION_START_COMMAND).length - 1).toBe(
        mode === "on" ? 1 : 0
      );
      const data = (await Bun.file(lock).json()) as {
        items: { kind: string; outputPath: string }[];
      };
      const claims = data.items.filter(
        (item) => item.kind === "settings-entry"
      );
      expect(claims.map((item) => item.outputPath)).toEqual(
        mode === "on" ? [next] : []
      );
      expect(await buildSkillsetResult(root)).toMatchObject({
        ok: true,
        writes: { deletedPaths: [], writtenPaths: [] },
      });
      const diff = await diffSkillsetResult(root);
      expect(diff.data).toEqual({
        added: [],
        changed: [],
        missing: [],
        removed: [],
      });
    });
  }
}

test("moving .Claude to the default root needs no pre-existing target file", async () => {
  const { alias, from, root, to } = await fixture("claude", "on", {
    toDefault: true,
  });
  expect(await buildSkillsetResult(root)).toMatchObject({ ok: true });
  expect(await readFile(to, "utf-8")).toContain(SESSION_START_COMMAND);
  if (!alias) {
    expect(await readFile(from, "utf-8")).not.toContain(SESSION_START_COMMAND);
  }
  expect(await Bun.file(from).json()).toMatchObject({ foreign: "old" });
  expect(await buildSkillsetResult(root)).toMatchObject({
    ok: true,
    writes: { writtenPaths: [] },
  });
});

test("a changed owned command cannot be replaced or duplicated by a case-only move", async () => {
  const { alias, from, lock, root, to } = await fixture("claude");
  const before = await readFile(from, "utf-8");
  const edited = before.replace(SESSION_START_COMMAND, "echo locally-changed");
  await writeFile(from, edited);
  const prior = await readFile(lock);
  await expect(buildSkillsetResult(root)).rejects.toThrow(
    "edited SessionStart entry"
  );
  expect(await readFile(from, "utf-8")).toBe(edited);
  expect(await readFile(lock)).toEqual(prior);
  expect(await Bun.file(to).exists()).toBe(alias);
});

test("a divergent hook blocks a case-only transition before writes", async () => {
  const { from, lock, root } = await fixture("claude");
  const bytes = await readFile(from, "utf-8");
  const edited = bytes.replace(/"type"\s*:\s*"command"/u, '"type":"custom"');
  expect(edited).toContain('"custom"');
  await writeFile(from, edited);
  const before = await readFile(lock);
  await expect(buildSkillsetResult(root)).rejects.toThrow(
    "divergent SessionStart"
  );
  expect(await readFile(from, "utf-8")).toBe(edited);
  expect(await readFile(lock)).toEqual(before);
});

for (const mode of ["on", "off"] as const) {
  test(`a failed lock update rolls back each file (hook ${mode})`, async () => {
    const { alias, from, lock, root, to } = await fixture("claude", mode);
    if (!alias && mode === "on") {
      await Bun.write(to, other);
    }
    const before = await readFile(from);
    const prior = await readFile(lock);
    await expect(
      buildSkillsetResult(
        root,
        {},
        {
          transactionOptions: {
            testHooks: {
              beforeApply(operation) {
                if (
                  operation.kind === "write" &&
                  operation.path === "skillset.lock"
                ) {
                  throw new Error("migration rollback probe");
                }
              },
            },
          },
        }
      )
    ).rejects.toThrow("migration rollback probe");
    expect(await readFile(from)).toEqual(before);
    expect(await readFile(lock)).toEqual(prior);
    if (!alias && mode === "on") {
      expect(await readFile(to, "utf-8")).toBe(other);
    }
    if (mode === "off") {
      expect(await Bun.file(to).exists()).toBe(alias);
    }
  });
}

test("an isolated case-only move reads and patches only the mirror", async () => {
  const { alias, from, old, options, root, to } = await fixture(
    "claude",
    "on",
    { isolated: true }
  );
  await Bun.write(path.join(root, old), other);
  expect(await buildSkillsetResult(root, options)).toMatchObject({ ok: true });
  expect(await readFile(path.join(root, old), "utf-8")).toBe(other);
  expect(await readFile(to, "utf-8")).toContain(SESSION_START_COMMAND);
  if (!alias) {
    expect(await readFile(from, "utf-8")).not.toContain(SESSION_START_COMMAND);
  }
  expect(await buildSkillsetResult(root, options)).toMatchObject({
    ok: true,
    writes: { writtenPaths: [] },
  });
});

for (const changed of [false, true]) {
  test(`a case-only move reconciles an authored settings island (changed=${changed})`, async () => {
    const { alias, from, lock, next, root, source, to } = await fixture(
      "claude",
      "on",
      { island: true }
    );
    if (changed) {
      await writeFile(source, other);
    }
    expect(await buildSkillsetResult(root)).toMatchObject({ ok: true });
    const settings = await Bun.file(to).json();
    expect(settings.foreign).toBe(changed ? "new" : "old");
    if (!alias) {
      expect(await Bun.file(from).json()).toMatchObject({ foreign: "old" });
      expect(await readFile(from, "utf-8")).not.toContain(
        SESSION_START_COMMAND
      );
    }
    const data = await Bun.file(lock).json();
    const claims = data.items.filter(
      (item: { kind: string }) =>
        item.kind === "settings-entry" || item.kind === "island"
    );
    expect(claims).toMatchObject([
      { kind: "settings-entry", outputPath: next },
    ]);
    expect(await buildSkillsetResult(root)).toMatchObject({
      ok: true,
      writes: { writtenPaths: [] },
    });
  });
}

test("turning the hook off while moving hands back the authored settings island", async () => {
  const { alias, from, next, root, source, to, lock } = await fixture(
    "claude",
    "off",
    {
      island: true,
    }
  );
  expect(await buildSkillsetResult(root)).toMatchObject({ ok: true });
  expect(await readFile(to, "utf-8")).not.toContain(SESSION_START_COMMAND);
  expect(await Bun.file(to).json()).toMatchObject({ foreign: "old" });
  if (!alias) {
    expect(await readFile(from, "utf-8")).not.toContain(SESSION_START_COMMAND);
  }
  const data = await Bun.file(lock).json();
  const claims = data.items.filter(
    (item: { kind: string }) =>
      item.kind === "settings-entry" || item.kind === "island"
  );
  expect(claims).toMatchObject([{ kind: "island", outputPath: next }]);
  if (!supportsGeneratedFileModes()) {
    expect(claims[0].fileModes).toEqual({ [next]: "0644" });
  }
  expect(await buildSkillsetResult(root)).toMatchObject({
    ok: true,
    writes: { writtenPaths: [] },
  });
  await writeFile(source, other);
  const updated = await buildSkillsetResult(root);
  expect(updated.ok).toBe(true);
  expect(await Bun.file(to).json()).toMatchObject({ foreign: "new" });
});

test("an authored move cannot overwrite independent foreign changes", async () => {
  const { alias, from, lock, root, source, to } = await fixture(
    "claude",
    "on",
    { island: true }
  );
  const bytes = await readFile(from, "utf-8");
  const live = bytes.replace('"old"', '"edited"');
  await Bun.write(to, live);
  await writeFile(source, other);
  const prior = await readFile(lock);
  await expect(buildSkillsetResult(root)).rejects.toThrow(
    alias
      ? "simultaneous authored island and foreign settings edits"
      : "unmanaged live file"
  );
  expect(await readFile(to, "utf-8")).toBe(live);
  expect(await readFile(lock)).toEqual(prior);
});

test("a distinct hard link keeps its own entry when the old hook is removed", async () => {
  const { alias, from, root, to } = await fixture("claude");
  if (alias) {
    return;
  }
  await mkdir(path.dirname(to), { recursive: true });
  await link(from, to);
  expect(await buildSkillsetResult(root)).toMatchObject({ ok: true });
  expect(await readFile(from, "utf-8")).not.toContain(SESSION_START_COMMAND);
  expect(await readFile(to, "utf-8")).toContain(SESSION_START_COMMAND);
  expect(await Bun.file(from).json()).toMatchObject({ foreign: "old" });
  expect(await Bun.file(to).json()).toMatchObject({ foreign: "old" });
});

for (const build of ["changed", "all"] as const) {
  test(`isolated ${build} preserves a hard-linked mirror and live settings`, async () => {
    const { alias, from, old, options, root, to } = await fixture(
      "claude",
      "on",
      { isolated: true }
    );
    if (build === "all") {
      const config = path.join(root, "skillset.yaml");
      const text = await readFile(config, "utf-8");
      await writeFile(
        config,
        text.replace("compile:", "compile:\n  build: all")
      );
    }
    // A mirror entry may share an inode with the live tree or a second
    // mirror path. Only the requested directory entries may change.
    const live = path.join(root, old);
    await mkdir(path.dirname(live), { recursive: true });
    await link(from, live);
    if (!alias) {
      await mkdir(path.dirname(to), { recursive: true });
      await link(from, to);
    }
    const prior = await readFile(live);
    const moved = await buildSkillsetResult(root, options);
    expect(moved.ok).toBe(true);
    expect(moved.writes.writtenPaths).toContain(
      path.posix.join(ISOLATED_OUT_ROOT, "skillset.lock")
    );
    expect(await readFile(live)).toEqual(prior);
    expect(await readFile(to, "utf-8")).toContain(SESSION_START_COMMAND);
    if (!alias) {
      expect(await readFile(from, "utf-8")).not.toContain(
        SESSION_START_COMMAND
      );
    }
    const diff = await diffSkillsetResult(root, options);
    expect(diff.data).toEqual({
      added: [],
      changed: [],
      missing: [],
      removed: [],
    });
    expect(await buildSkillsetResult(root, options)).toMatchObject({
      ok: true,
    });
  });
}

test("an isolated lock failure restores settings and leaves the live tree alone", async () => {
  const { from, lock, old, options, root } = await fixture("claude", "off", {
    isolated: true,
  });
  const live = path.join(root, old);
  await mkdir(path.dirname(live), { recursive: true });
  await link(from, live);
  const before = await readFile(from);
  const prior = await readFile(lock);
  await expect(
    buildSkillsetResult(root, options, {
      transactionOptions: {
        testHooks: {
          beforeApply(operation) {
            if (
              operation.kind === "write" &&
              operation.path === "skillset.lock"
            ) {
              throw new Error("mirror rollback probe");
            }
          },
        },
      },
    })
  ).rejects.toThrow("mirror rollback probe");
  expect(await readFile(from)).toEqual(before);
  expect(await readFile(live)).toEqual(before);
  expect(await readFile(lock)).toEqual(prior);
  expect(await buildSkillsetResult(root, options)).toMatchObject({ ok: true });
  expect(await readFile(live)).toEqual(before);
  expect(await readFile(from, "utf-8")).not.toContain(SESSION_START_COMMAND);
});

test("ordinary case-conflicting writes remain invalid even with settings filenames", async () => {
  const root = await createTestFixtureRoot("skillset-hook-case-collision-");
  await expect(
    applyWorkspaceTransaction(root, {
      writes: [
        { content: original, path: "Provider/settings.json" },
        { content: other, path: "provider/settings.json" },
      ],
    })
  ).rejects.toThrow("ambiguous case-only planned paths");
  expect(
    await Bun.file(path.join(root, "Provider/settings.json")).exists()
  ).toBe(false);
});
