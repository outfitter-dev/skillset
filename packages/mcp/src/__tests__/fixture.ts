import { createHash } from "node:crypto";
import path from "node:path";

import type {
  Skill,
  SkillResourceEntry,
} from "@modelcontextprotocol/core/ext/skills";
import { buildSkillsetResult } from "@skillset/core";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

export const collection = "/gh/example/field-notes";
export const release = { commit: "abcde123".repeat(5), version: "1.2.3" };
export const digest = (data: Uint8Array | string) =>
  `sha256:${createHash("sha256").update(data).digest("hex")}`;
export const workspaceRoot = path.resolve(import.meta.dir, "../../../..");
export const serveArgs = ["run", "--silent", "skillset:serve"];
type Entry = Skill & { resources: SkillResourceEntry[] };
export const fixture = async () => {
  const root = await createTestFixtureRoot("mcp-serve-");
  const config = `skillset:\n  name: field-notes\ncompile:\n  targets: []\n  mcp: ${JSON.stringify(
    release
  )}\n`;
  const source = path.join(root, ".skillset/skills");
  await Bun.write(path.join(root, "skillset.yaml"), config);
  await Bun.write(
    path.join(source, "record/SKILL.md"),
    "---\nname: record\ndescription: Record field notes.\n---\n\n# Record a note\n\nRead [guide](references/guide.md).\n"
  );
  await Bun.write(
    path.join(source, "record/references/guide.md"),
    "Entry one.\r\n"
  );
  await Bun.write(
    path.join(source, "record/assets/café #1.bin"),
    Uint8Array.of(0, 1, 254, 255)
  );
  await Bun.write(
    path.join(source, "record/scripts/check.sh"),
    "#!/bin/sh\nexit 1\n"
  );
  await Bun.write(path.join(source, "record/tests/sample.txt"), "Résumé.\n");
  await Bun.write(
    path.join(source, "record/extra/prepare/SKILL.md"),
    "---\nname: prepare\ndescription: Prepare a note.\n---\n\nCheck the date.\n"
  );
  await Bun.write(
    path.join(source, "(editorial)/review/SKILL.md"),
    "---\nname: review\ndescription: Review field notes.\n---\n\nReview the notes.\n"
  );
  const result = await buildSkillsetResult(root);
  if (!result.ok) {
    throw new Error(JSON.stringify(result.diagnostics));
  }
  const directory = path.join(root, "mcp/workspace");
  const file = path.join(directory, "manifest.json");
  const text = await Bun.file(file).text();
  const manifest: {
    skills: Entry[];
    version: string;
    commit: string;
    schemaVersion: 1;
  } = JSON.parse(text);
  const bytes = (uri: string) =>
    Bun.file(
      path.join(directory, decodeURIComponent(uri.slice("skill://".length)))
    ).bytes();
  return { bytes, directory, file, manifest, root, text };
};
