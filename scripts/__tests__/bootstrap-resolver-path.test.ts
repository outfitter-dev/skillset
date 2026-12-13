import { describe, expect, test } from "bun:test";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { createTestFixtureRoot } from "../test-helpers/fixture-root";

const pin = "1.4.0";

// Start with a usable seed but no cached interpreter. The resolver can then
// report a different executable using native Windows path syntax.
const bootstrap = async (resolved?: string, conversionFails = false) => {
  const root = await createTestFixtureRoot("skillset-resolved-bun-");
  const seed = nodePath.join(root, "seed");
  const binary = nodePath.join(root, "pinned cache", "bin", "bun.exe");
  const script = nodePath.join(root, "scripts", "bootstrap.sh");
  await Promise.all(
    [seed, nodePath.dirname(binary), nodePath.dirname(script)].map(
      (directory) => mkdir(directory, { recursive: true })
    )
  );
  await copyFile(nodePath.join(import.meta.dir, "..", "bootstrap.sh"), script);
  await writeFile(nodePath.join(root, ".bun-version"), `${pin}\n`);
  await writeFile(
    nodePath.join(seed, "bun"),
    `#!/bin/sh
if [ "$1" = --version ]; then echo ${pin}; else printf '%s\\n' "$RESOLVED"; fi
`,
    { mode: 0o755 }
  );
  await writeFile(binary, `#!/bin/sh\necho ${pin}\n`, { mode: 0o755 });
  await writeFile(
    nodePath.join(seed, "cygpath"),
    `#!/bin/sh
[ "$1" = -u ] && [ "$2" = "$RESOLVED" ] && [ -n "$CONVERTED" ] || exit 1
printf '%s\\n' "$CONVERTED"
`,
    { mode: 0o755 }
  );
  const result = Bun.spawnSync({
    cmd: [
      "/bin/bash",
      script,
      "exec",
      "--",
      "/bin/bash",
      "-c",
      "printf '%s' \"$PATH\"",
    ],
    cwd: root,
    env: {
      BUN_INSTALL: nodePath.join(root, ".bun"),
      CONVERTED: conversionFails ? "" : binary,
      HOME: root,
      PATH: seed,
      RESOLVED: resolved ?? binary,
    },
    stderr: "pipe",
    stdout: "pipe",
  });
  return { bin: nodePath.dirname(binary), result };
};

describe.skipIf(process.platform === "win32")(
  "bootstrap.sh resolved runtime",
  () => {
    for (const path of [
      String.raw`C:\Users\test user\bin\bun.exe`,
      "D:/cache/bin/bun.exe",
      String.raw`\\files\shared cache\bin\bun.exe`,
    ]) {
      test(`places the converted runtime first on PATH for ${path}`, async () => {
        const { result, bin } = await bootstrap(path);
        expect(result.stderr.toString()).toBe("");
        expect(result.exitCode).toBe(0);
        expect(result.stdout.toString().split(":")[0]).toBe(bin);
      });
    }

    test("keeps POSIX paths without consulting cygpath", async () => {
      const { result, bin } = await bootstrap(undefined, true);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString().split(":")[0]).toBe(bin);
    });

    test("stops before exec when converting a native path fails", async () => {
      const { result } = await bootstrap("D:/cache/bin/bun.exe", true);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("cygpath");
      expect(result.stdout.toString()).toBe("");
    });
  }
);
