import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildSkillsetResult } from "@skillset/core";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { importSource } from "../import";

const richEvals = JSON.stringify({
  skill_name: "sessions",
  purpose: "Measure session recall.",
  evals: [{ id: 1, name: "recall", prompt: "What happened?", ground_truth: "A summary." }],
});

const portableEvals = JSON.stringify({
  skill_name: "sessions",
  evals: [{ id: 1, prompt: "What happened?", expected_output: "A summary." }],
});

async function nativePlugin(evals: string) {
  const root = await createTestFixtureRoot("skillset-import-skill-evals-");
  const sourcePath = join(root, "original");
  await Bun.write(join(root, "skillset.yaml"), "compile:\n  targets: [claude]\n");
  await Bun.write(join(sourcePath, ".claude-plugin/plugin.json"), JSON.stringify({ name: "demo", description: "Demo plugin." }));
  await Bun.write(join(sourcePath, "skills/sessions/SKILL.md"), "---\nname: sessions\ndescription: Recall past sessions.\n---\nRecall sessions.\n");
  await Bun.write(join(sourcePath, "skills/sessions/evals/evals.json"), evals);
  return { root, sourcePath };
}

test("a plugin skill evals.json that is not the portable shape is refused before claim", async () => {
  const { root, sourcePath } = await nativePlugin(richEvals);
  let claimed = false;
  await expect(importSource({ rootPath: root, sourcePath, kind: "plugin", provider: "claude", testHooks: { beforeClaim: async () => { claimed = true; } } }))
    .rejects.toThrow("skills/sessions/evals/evals.json is reserved for Skillset's portable eval declaration");
  expect(claimed).toBe(false);
  expect(await readFile(join(sourcePath, "skills/sessions/evals/evals.json"), "utf8")).toBe(richEvals);
});

test("a plugin skill evals.json in the portable shape imports and builds", async () => {
  const { root, sourcePath } = await nativePlugin(portableEvals);
  await importSource({ rootPath: root, sourcePath, kind: "plugin", provider: "claude" });
  expect((await buildSkillsetResult(root)).ok).toBe(true);
});

test("a standalone skill evals.json that is not the portable shape is refused before claim", async () => {
  const root = await createTestFixtureRoot("skillset-import-skill-evals-");
  const sourcePath = join(root, "original/sessions");
  await Bun.write(join(root, "skillset.yaml"), "compile:\n  targets: [claude]\n");
  await Bun.write(join(sourcePath, "SKILL.md"), "---\nname: sessions\ndescription: Recall past sessions.\n---\nRecall sessions.\n");
  await Bun.write(join(sourcePath, "evals/evals.json"), richEvals);
  let claimed = false;
  await expect(importSource({ rootPath: root, sourcePath, kind: "skill", provider: "claude", testHooks: { beforeClaim: async () => { claimed = true; } } }))
    .rejects.toThrow("evals/evals.json is reserved for Skillset's portable eval declaration");
  expect(claimed).toBe(false);
});

test("the refusal names each distinct eval problem once", async () => {
  const repeated = JSON.stringify({
    skill_name: "sessions",
    evals: [1, 2, 3].map((id) => ({ id, name: `case-${id}`, prompt: "What happened?" })),
  });
  const { root, sourcePath } = await nativePlugin(repeated);
  const error = await importSource({ rootPath: root, sourcePath, kind: "plugin", provider: "claude" }).then(() => undefined, (caught: unknown) => caught);
  const message = error instanceof Error ? error.message : "";
  expect(message.split("unsupported key name").length - 1).toBe(1);
  expect(message.split("eval expected_output is required").length - 1).toBe(1);
});
