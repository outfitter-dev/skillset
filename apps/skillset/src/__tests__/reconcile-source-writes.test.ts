import { expect, test } from "bun:test";
import {
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { buildSkillset, diffSkillsetResult } from "@skillset/core";
import { suggestSource } from "@skillset/core/internal/authoring";
import type { SourceSuggestionWriteReceipt } from "@skillset/core/internal/authoring";
import {
  createWorkspaceTransactionInterrupt,
  runWithWorkspaceTransactionInterrupt,
  WorkspaceTransactionInterruptedError,
} from "@skillset/core/internal/workspace-transaction-interrupt";

import { reconcileManagedPath } from "../reconcile";
import {
  commitFixture,
  contractFixture,
  runSkillsetCli,
} from "./contract-test-helpers";

const outputWinsFixture = async (name: string) => {
  const root = await contractFixture({
    ".skillset/skills/demo/SKILL.md":
      "---\nname: demo\ndescription: Demo.\n---\n\nOriginal source body.\n",
    "skillset.yaml": `skillset:\n  name: ${name}\ncompile:\n  targets: [claude]\n  session_start_hook: auto\n`,
  });
  await buildSkillset(root);
  const generatedPath = ".claude/skills/demo/SKILL.md";
  const generatedAbsolute = path.join(root, generatedPath);
  const sourceAbsolute = path.join(root, ".skillset/skills/demo/SKILL.md");
  const sourceBefore = await readFile(sourceAbsolute, "utf-8");
  const generatedBefore = await readFile(generatedAbsolute, "utf-8");
  const generatedEdit = generatedBefore.replace(
    "Original source body.",
    "Edited generated body."
  );
  await writeFile(generatedAbsolute, generatedEdit, "utf-8");
  return {
    generatedAbsolute,
    generatedEdit,
    generatedPath,
    root,
    sourceAbsolute,
    sourceBefore,
  };
};

test("SET-679: reconcile refuses unrelated automatic hook placement drift", async () => {
  const { root, generatedPath, sourceAbsolute, sourceBefore } =
    await outputWinsFixture("reconcile-hook-placement");
  await commitFixture(root);
  await writeFile(path.join(root, ".gitignore"), ".claude/skills/\n");
  const diff = await diffSkillsetResult(root);
  expect(diff.data.added).toContain(".claude/settings.json");

  await expect(
    reconcileManagedPath(root, generatedPath, {
      choice: "output",
      write: true,
    })
  ).rejects.toThrow("unrelated generated drift exists: .claude/settings.json");
  expect(await readFile(sourceAbsolute, "utf-8")).toBe(sourceBefore);
});

test("SET-679: output-wins agrees through a symlinked workspace root", async () => {
  const fixture = await outputWinsFixture("reconcile-symlinked-root");
  await writeFile(
    fixture.generatedAbsolute,
    fixture.generatedEdit.trimEnd(),
    "utf-8"
  );
  const rootAlias = path.join(
    path.dirname(fixture.root),
    `${path.basename(fixture.root)}-alias`
  );
  await symlink(fixture.root, rootAlias);
  try {
    const preview = await runSkillsetCli(
      "reconcile",
      fixture.generatedPath,
      "--root",
      rootAlias
    );
    expect(preview.exitCode).toBe(0);
    expect(preview.stdout).toContain("Generated Markdown body can be moved back");

    const applied = await runSkillsetCli(
      "reconcile",
      fixture.generatedPath,
      "--use",
      "output",
      "--yes",
      "--root",
      rootAlias
    );
    expect(applied.exitCode).toBe(0);
    expect(await readFile(fixture.sourceAbsolute, "utf-8")).toContain(
      "Edited generated body."
    );
    expect(await readFile(fixture.generatedAbsolute, "utf-8")).toEndWith("\n");
  } finally {
    await rm(rootAlias, { force: true });
  }
});

test("SET-679: unrelated in-root partial aliases do not block reconciliation", async () => {
  const root = await contractFixture({
    ".skillset/shared/partials/target.md": "Shared target.\n",
    ".skillset/skills/alpha/SKILL.md":
      "---\nname: alpha\ndescription: Alpha.\n---\n\nOriginal alpha body.\n",
    ".skillset/skills/beta/SKILL.md":
      "---\nname: beta\ndescription: Beta.\n---\n\n{{> alias}}\n",
    "skillset.yaml":
      "skillset:\n  name: reconcile-partial-alias\ncompile:\n  targets: [claude]\n",
  });
  const partialRoot = path.join(root, ".skillset/shared/partials");
  const aliasPath = path.join(partialRoot, "alias.md");
  await symlink(path.join(partialRoot, "target.md"), aliasPath);
  await buildSkillset(root);

  const generatedPath = ".claude/skills/alpha/SKILL.md";
  const generatedAbsolute = path.join(root, generatedPath);
  const generatedBefore = await readFile(generatedAbsolute, "utf-8");
  await writeFile(
    generatedAbsolute,
    generatedBefore.replace(
      "Original alpha body.",
      "Edited alpha body."
    ),
    "utf-8"
  );

  const preview = await runSkillsetCli(
    "reconcile",
    generatedPath,
    "--root",
    root
  );
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout).toContain("Generated Markdown body can be moved back");

  const applied = await runSkillsetCli(
    "reconcile",
    generatedPath,
    "--use",
    "output",
    "--yes",
    "--root",
    root
  );
  expect(applied.exitCode).toBe(0);
  expect(
    await readFile(path.join(root, ".skillset/skills/alpha/SKILL.md"), "utf-8")
  ).toContain("Edited alpha body.");

  await rm(aliasPath);
  await writeFile(path.join(root, "outside-partial.md"), "Outside partial.\n");
  await symlink(path.join(root, "outside-partial.md"), aliasPath);
  const escaped = await runSkillsetCli(
    "reconcile",
    generatedPath,
    "--root",
    root
  );
  expect(escaped.exitCode).toBe(1);
  expect(escaped.stderr).toContain("resolves outside its partial root");
});

test("SET-679: output-wins refuses a source reached through a symlinked parent", async () => {
  const { root, generatedPath, sourceBefore } = await outputWinsFixture(
    "reconcile-source-boundary"
  );
  const skillsPath = path.join(root, ".skillset/skills");
  const outside = path.join(
    root,
    "..",
    `${path.basename(root)}-outside-skills`
  );
  await mkdir(outside);
  try {
    await rename(path.join(skillsPath, "demo"), path.join(outside, "demo"));
    await rm(skillsPath, { recursive: true });
    await symlink(outside, skillsPath);
    const sourceAbsolute = path.join(outside, "demo/SKILL.md");

    const preview = await runSkillsetCli(
      "reconcile",
      generatedPath,
      "--root",
      root
    );
    expect(preview.exitCode).toBe(1);
    expect(preview.stderr).toContain(
      "workspace inspection refuses a symbolic link at .skillset/skills"
    );
    const applied = await runSkillsetCli(
      "reconcile",
      generatedPath,
      "--use",
      "output",
      "--yes",
      "--root",
      root
    );
    expect(applied.exitCode).toBe(1);
    expect(applied.stderr).toContain(
      "workspace inspection refuses a symbolic link at .skillset/skills"
    );
    expect(await readFile(sourceAbsolute, "utf-8")).toBe(sourceBefore);
  } finally {
    await rm(outside, { force: true, recursive: true });
  }
});

test("SET-679: selected source ancestry stays strict for in-root aliases", async () => {
  const { root, generatedPath, sourceBefore } = await outputWinsFixture(
    "reconcile-selected-source-alias"
  );
  const skillsPath = path.join(root, ".skillset/skills");
  const relocatedSkills = path.join(root, ".skillset/relocated-skills");
  await mkdir(relocatedSkills);
  await rename(path.join(skillsPath, "demo"), path.join(relocatedSkills, "demo"));
  await rm(skillsPath, { recursive: true });
  await symlink(relocatedSkills, skillsPath);

  const preview = await runSkillsetCli(
    "reconcile",
    generatedPath,
    "--root",
    root
  );
  expect(preview.exitCode).toBe(1);
  expect(preview.stderr).toContain(
    "refusing to traverse symbolic link: .skillset/skills"
  );
  expect(
    await readFile(path.join(relocatedSkills, "demo/SKILL.md"), "utf-8")
  ).toBe(sourceBefore);
});

test("SET-679: output-wins reports the exact source preimage and installed bytes", async () => {
  const { root, generatedPath, generatedEdit, sourceAbsolute, sourceBefore } =
    await outputWinsFixture("reconcile-source-preimage");
  let receipt: SourceSuggestionWriteReceipt | undefined;

  const report = await suggestSource(root, generatedPath, {
    onSourceWrite: (write) => {
      receipt = write;
    },
    write: true,
  });
  expect(report.wrote).toBe(true);
  expect(receipt?.sources).toMatchObject([{ before: sourceBefore, path: sourceAbsolute }]);
  expect(receipt?.generated).toEqual({
    content: generatedEdit,
    path: path.join(root, generatedPath),
  });
  expect(receipt?.sources[0]?.after).toBe(await readFile(sourceAbsolute, "utf-8"));
});

test("SET-679: source suggestion rolls back when generated bytes change during its transaction", async () => {
  const fixture = await outputWinsFixture(
    "reconcile-source-transaction-authority"
  );
  const concurrentOutput = fixture.generatedEdit.replace(
    "Edited generated body.",
    "Concurrent generated body."
  );

  await expect(
    suggestSource(fixture.root, fixture.generatedPath, {
      transactionOptions: {
        testHooks: {
          beforeApply: () =>
            writeFile(fixture.generatedAbsolute, concurrentOutput, "utf-8"),
        },
      },
      write: true,
    })
  ).rejects.toThrow("read-only input changed since planning");

  expect(await readFile(fixture.sourceAbsolute, "utf-8")).toBe(
    fixture.sourceBefore
  );
  expect(await readFile(fixture.generatedAbsolute, "utf-8")).toBe(
    concurrentOutput
  );
});

test("SET-679: output-wins refuses a generated symlink during preview", async () => {
  const fixture = await outputWinsFixture("reconcile-generated-boundary");
  const outside = path.join(
    fixture.root,
    "..",
    `${path.basename(fixture.root)}-generated-target.md`
  );
  await writeFile(outside, fixture.generatedEdit, "utf-8");
  try {
    await rm(fixture.generatedAbsolute);
    await symlink(outside, fixture.generatedAbsolute);
    const preview = await runSkillsetCli(
      "reconcile",
      fixture.generatedPath,
      "--root",
      fixture.root
    );
    expect(preview.exitCode).toBe(1);
    expect(preview.stderr).toContain(
      "workspace inspection refuses a symbolic link at .claude/skills/demo/SKILL.md"
    );
  } finally {
    await rm(outside, { force: true });
  }
});

test("SET-679: output-wins build preserves a concurrent source edit", async () => {
  const fixture = await outputWinsFixture("reconcile-build-source-authority");
  const concurrentSource = fixture.sourceBefore.replace(
    "Original source body.",
    "Concurrent source body."
  );

  let failure: unknown;
  try {
    await reconcileManagedPath(fixture.root, fixture.generatedPath, {
      choice: "output",
      testHooks: {
        afterSourceWrite: () =>
          writeFile(fixture.sourceAbsolute, concurrentSource, "utf-8"),
      },
      write: true,
    });
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors).toHaveLength(2);
  expect((failure as Error).message).toContain("source rollback failed");
  expect(await readFile(fixture.sourceAbsolute, "utf-8")).toBe(
    concurrentSource
  );
  expect(await readFile(fixture.generatedAbsolute, "utf-8")).toBe(
    fixture.generatedEdit
  );
});

test("SET-679: output-wins build preserves a concurrent generated edit and rolls source back", async () => {
  const fixture = await outputWinsFixture("reconcile-build-output-authority");
  const rootAlias = path.join(
    path.dirname(fixture.root),
    `${path.basename(fixture.root)}-authority-alias`
  );
  const concurrentOutput = fixture.generatedEdit.replace(
    "Edited generated body.",
    "Concurrent generated body."
  );
  await symlink(fixture.root, rootAlias);

  try {
    await expect(
      reconcileManagedPath(rootAlias, fixture.generatedPath, {
        choice: "output",
        testHooks: {
          afterSourceWrite: () =>
            writeFile(fixture.generatedAbsolute, concurrentOutput, "utf-8"),
        },
        write: true,
      })
    ).rejects.toThrow("write preimage changed since planning");
  } finally {
    await rm(rootAlias, { force: true });
  }

  expect(await readFile(fixture.sourceAbsolute, "utf-8")).toBe(
    fixture.sourceBefore
  );
  expect(await readFile(fixture.generatedAbsolute, "utf-8")).toBe(
    concurrentOutput
  );
});

test("SET-566: output-wins keeps a source edit that lands before the write", async () => {
  const { root, generatedPath, sourceAbsolute } = await outputWinsFixture("reconcile-newer-source");
  const newer = "---\nname: demo\ndescription: Demo.\n---\n\nNewer author body.\n";
  await expect(
    reconcileManagedPath(root, generatedPath, {
      choice: "output",
      testHooks: { beforeSourceWrite: () => writeFile(sourceAbsolute, newer, "utf-8") },
      write: true,
    })
  ).rejects.toThrow("would undo the newer source");
  expect(await readFile(sourceAbsolute, "utf-8")).toBe(newer);
});

test("SET-566: output that only lags its source has no edit to move back", async () => {
  const { root, generatedAbsolute, generatedEdit, generatedPath, sourceAbsolute } =
    await outputWinsFixture("reconcile-stale-output");
  await writeFile(generatedAbsolute, generatedEdit.replace("Edited generated body.", "Original source body."), "utf-8");
  await writeFile(sourceAbsolute, "---\nname: demo\ndescription: Demo.\n---\n\nNewer author body.\n", "utf-8");
  expect(await suggestSource(root, generatedPath)).toMatchObject({
    message: expect.stringContaining("no edit to move back"),
    nextSteps: [expect.stringContaining("skillset build --yes")],
  });
});

test("SET-679: failed output-wins restores the exact Core preimage", async () => {
  const { root, generatedPath, sourceAbsolute } = await outputWinsFixture(
    "reconcile-core-preimage"
  );
  // A comment changes the bytes but not the render, so output can still win.
  const interveningSource =
    "---\n# reviewed\nname: demo\ndescription: Demo.\n---\n\nOriginal source body.\n";

  await expect(
    reconcileManagedPath(root, generatedPath, {
      choice: "output",
      testHooks: {
        afterSourceWrite: () => {
          throw new Error("injected post-write failure");
        },
        beforeSourceWrite: async () => {
          await writeFile(sourceAbsolute, interveningSource, "utf-8");
        },
      },
      write: true,
    })
  ).rejects.toThrow("injected post-write failure");
  expect(await readFile(sourceAbsolute, "utf-8")).toBe(interveningSource);
});

test("output-wins asked to stop after its source edit takes the edit back", async () => {
  const { root, generatedAbsolute, generatedEdit, generatedPath, sourceAbsolute, sourceBefore } =
    await outputWinsFixture("reconcile-interrupted");
  const interrupt = createWorkspaceTransactionInterrupt();
  await expect(
    runWithWorkspaceTransactionInterrupt(interrupt, () =>
      reconcileManagedPath(root, generatedPath, {
        choice: "output",
        testHooks: {
          afterSourceWrite: () => {
            expect(interrupt.activeCount).toBe(1);
            interrupt.interrupt("SIGINT");
          },
        },
        write: true,
      })
    )
  ).rejects.toBeInstanceOf(WorkspaceTransactionInterruptedError);
  expect(interrupt.activeCount).toBe(0);
  expect(await readFile(sourceAbsolute, "utf-8")).toBe(sourceBefore);
  expect(await readFile(generatedAbsolute, "utf-8")).toBe(generatedEdit);
});

test("SET-679: failed output-wins rollback preserves an edit after the Core write", async () => {
  const { root, generatedPath, sourceAbsolute } = await outputWinsFixture(
    "reconcile-rollback-preimage"
  );
  const concurrentSource =
    "---\nname: demo\ndescription: Demo.\n---\n\nConcurrent author body.\n";

  let failure: unknown;
  try {
    await reconcileManagedPath(root, generatedPath, {
      choice: "output",
      testHooks: {
        afterSourceWrite: async () => {
          await writeFile(sourceAbsolute, concurrentSource, "utf-8");
          throw new Error("injected post-write failure");
        },
      },
      write: true,
    });
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain("source rollback failed");
  expect((failure as Error).message).toContain(
    "write preimage changed since planning"
  );
  expect((failure as Error).message).toContain("injected post-write failure");
  expect(await readFile(sourceAbsolute, "utf-8")).toBe(concurrentSource);
});

test("SET-679: failed output-wins rollback refuses a symlinked source leaf", async () => {
  const { root, generatedPath, sourceAbsolute } = await outputWinsFixture(
    "reconcile-rollback-boundary"
  );
  const outside = path.join(
    root,
    "..",
    `${path.basename(root)}-rollback-target.md`
  );
  await writeFile(outside, "outside bytes\n", "utf-8");
  try {
    let failure: unknown;
    try {
      await reconcileManagedPath(root, generatedPath, {
        choice: "output",
        testHooks: {
          afterSourceWrite: async () => {
            await rm(sourceAbsolute);
            await symlink(outside, sourceAbsolute);
            throw new Error("injected post-write failure");
          },
        },
        write: true,
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("source rollback failed");
    expect((failure as Error).message).toContain(
      "refusing to traverse symbolic link: .skillset/skills/demo/SKILL.md"
    );
    expect((failure as Error).message).toContain("injected post-write failure");
    expect(await readFile(outside, "utf-8")).toBe("outside bytes\n");
  } finally {
    await rm(outside, { force: true });
  }
});
