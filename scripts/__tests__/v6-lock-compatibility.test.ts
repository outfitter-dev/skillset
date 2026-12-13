import { expect, test } from "bun:test";
import path from "node:path";

import { createTestFixtureRoot } from "../test-helpers/fixture-root";

// Keep ordinary checks offline. The release runbook installs the published reader.
const baseline = process.env.SKILLSET_V6_BASELINE_CLI ?? "";

test.skipIf(!baseline)(
  "a shared plugin skill round-trips through v6 without letting 0.33.0 rewrite it",
  async () => {
    const previous = path.resolve(baseline);
    const candidate = path.join(import.meta.dir, "../../apps/cli/dist/cli.js");
    const root = await createTestFixtureRoot("skillset-v6-");
    const plugin = path.join(root, ".skillset/plugins/demo--x");
    // The double hyphen prevents Agent Plugins from owning this skill.
    await Bun.write(
      path.join(plugin, "skillset.yaml"),
      "skillset:\n  name: demo--x\n  description: Shared skill fixture.\n  license: none\n"
    );
    await Bun.write(
      path.join(plugin, "skills/review/SKILL.md"),
      "---\nname: review\ndescription: Review changes.\n---\n\nReview the change.\n"
    );
    const configure = (targets: string) =>
      Bun.write(
        path.join(root, "skillset.yaml"),
        `skillset:\n  name: ownership\n  license: none\ncompile:\n  targets: [${targets}]\n  unsupportedDestination: warn\n`
      );
    const run = (cli: string, command: string, exitCode = 0) => {
      const args =
        command === "--version" ? [] : ["--only", "plugins", "--root", root];
      if (command === "build") {
        args.push("--yes");
      }
      const result = Bun.spawnSync([process.execPath, cli, command, ...args], {
        cwd: root,
      });
      const output = result.stdout.toString() + result.stderr.toString();
      expect(result.exitCode, output).toBe(exitCode);
      return output;
    };
    const lock = () =>
      Bun.file(path.join(root, "plugins/skillset.lock")).json();
    const snapshot = async () => {
      const files = new Map<string, Uint8Array>();
      for await (const relative of new Bun.Glob("plugins/**/*").scan({
        cwd: root,
        dot: true,
        onlyFiles: true,
      })) {
        files.set(relative, await Bun.file(path.join(root, relative)).bytes());
      }
      return files;
    };

    expect(run(previous, "--version").trim()).toBe("0.33.0");
    await configure("claude");
    run(previous, "build");
    expect(await lock()).toMatchObject({ schemaVersion: 5 });
    run(candidate, "check");

    await configure("cursor, claude");
    run(candidate, "build");
    expect(await lock()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          consumers: [
            expect.objectContaining({ target: "claude" }),
            expect.objectContaining({ target: "cursor" }),
          ],
          kind: "plugin-skill",
          minSchemaVersion: 6,
          owner: expect.objectContaining({ target: "claude" }),
        }),
      ]),
      schemaVersion: 6,
    });
    run(candidate, "check");
    const shared = await snapshot();
    expect(shared.has("plugins/skillset.lock")).toBe(true);
    expect(shared.has("plugins/demo--x/skills/review/SKILL.md")).toBe(true);
    const expectRefusal = async (reason: string) => {
      expect(run(previous, "check", 1)).toContain(reason);
      expect(await snapshot()).toEqual(shared);
      expect(run(previous, "build", 1)).toContain(reason);
      expect(await snapshot()).toEqual(shared);
    };
    await expectRefusal("shared consumers require a standards baseline");

    // Once the old compiler can render the source, it must still reject the lock on disk.
    await configure("claude");
    await expectRefusal("unsupported schemaVersion 6");
    run(candidate, "build");
    expect(await lock()).toMatchObject({ schemaVersion: 5 });
    run(candidate, "check");
    run(previous, "check");
  }
);
