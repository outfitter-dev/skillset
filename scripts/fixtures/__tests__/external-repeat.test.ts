import { expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { repeatStage } from "../external";
import {
  CHANGE_STATE_PATH,
  compareAdoptionSnapshots,
  isRepeatIdentical,
  normalizeChangeState,
  snapshotAdoption,
} from "../external-repeat";

const changeState = (version: string, updatedAt: string): string =>
  `${JSON.stringify({
    schemaVersion: 2,
    scopes: { "plugin:demo": { sourceHash: "sha256:abc", updatedAt, version } },
    sourceMoveCursor: null,
  }, null, 2)}\n`;

async function writeTree(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

test("change state event times are the only normalization", () => {
  const first = normalizeChangeState(changeState("1.0.0", "2026-12-01T00:00:00.000Z"));
  expect(normalizeChangeState(changeState("1.0.0", "2026-12-27T10:00:00.000Z"))).toBe(first);
  expect(normalizeChangeState(changeState("1.1.0", "2026-12-01T00:00:00.000Z"))).not.toBe(first);
  expect(normalizeChangeState("not json")).toBe("not json");
});

test("two adoptions that differ only in event times are identical", async () => {
  const root = await createTestFixtureRoot("external-repeat-same");
  for (const [run, updatedAt] of [["a", "2026-12-01T00:00:00.000Z"], ["b", "2026-12-27T10:00:00.000Z"]] as const) {
    await writeTree(join(root, run), {
      ".skillset/cache/latest/ignored.txt": run,
      ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo\n",
      [CHANGE_STATE_PATH]: changeState("1.0.0", updatedAt),
      "out/skillset.lock": "{}\n",
      "skillset.yaml": "skillset:\n  name: root\n",
    });
  }
  const comparison = compareAdoptionSnapshots(
    await snapshotAdoption(join(root, "a"), join(root, "a/out")),
    await snapshotAdoption(join(root, "b"), join(root, "b/out"))
  );
  expect(isRepeatIdentical(comparison)).toBe(true);
  expect(repeatStage(comparison, 4)).toEqual({
    detail: "repeat adoption: 4 adopted and generated file(s) identical",
    ok: true,
    stage: "compare",
  });
});

test("changed, missing, added and mode-changed files fail the repeat", async () => {
  const root = await createTestFixtureRoot("external-repeat-drift");
  await writeTree(join(root, "a"), {
    ".skillset/plugins/demo/run.sh": "echo hi\n",
    ".skillset/plugins/demo/gone.md": "gone\n",
    "out/skillset.lock": '{"sourceHash":"a"}\n',
    "skillset.yaml": "skillset:\n  name: root\n",
  });
  await writeTree(join(root, "b"), {
    ".skillset/plugins/demo/run.sh": "echo hi\n",
    "out/new.md": "new\n",
    "out/skillset.lock": '{"sourceHash":"b"}\n',
    "skillset.yaml": "skillset:\n  name: root\n",
  });
  await chmod(join(root, "b/.skillset/plugins/demo/run.sh"), 0o755);

  const comparison = compareAdoptionSnapshots(
    await snapshotAdoption(join(root, "a"), join(root, "a/out")),
    await snapshotAdoption(join(root, "b"), join(root, "b/out"))
  );
  expect(comparison).toEqual({
    changed: [".skillset/plugins/demo/run.sh", "generated/skillset.lock"],
    firstOnly: [".skillset/plugins/demo/gone.md"],
    secondOnly: ["generated/new.md"],
  });
  expect(repeatStage(comparison, 4)).toEqual({
    detail:
      "repeat adoption not deterministic; changed: .skillset/plugins/demo/run.sh, generated/skillset.lock; first only: .skillset/plugins/demo/gone.md; second only: generated/new.md",
    ok: false,
    stage: "compare",
  });
});
