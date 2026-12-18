import { describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  applyNextVersionToManifests,
  decideNextPublish,
  isNextVersion,
  nextPrereleaseVersion,
  supersededSourceReason,
} from "../next-release";
import { distTagForVersion } from "../publish";
import { RELEASE_PACKAGE_SPECS } from "../release-packages";
import { createTestFixtureRoot } from "../test-helpers/fixture-root";

function releaseManifests(version: string) {
  const manifests: Record<string, Record<string, unknown>> = {};
  const nativeNames = RELEASE_PACKAGE_SPECS.filter(
    (spec) => spec.role === "native"
  ).map((spec) => spec.name);
  for (const spec of RELEASE_PACKAGE_SPECS) {
    manifests[spec.directory] = {
      name: spec.name,
      version,
      ...(spec.role === "launcher"
        ? {
            optionalDependencies: Object.fromEntries(
              nativeNames.map((name) => [name, version])
            ),
          }
        : {}),
    };
  }
  return manifests;
}

describe("next prerelease channel", () => {
  test("numbers prereleases from zero per pending stable version", () => {
    expect(nextPrereleaseVersion("0.29.0", [])).toBe("0.29.0-next.0");
    expect(
      nextPrereleaseVersion("0.29.0", [
        "0.28.0",
        "0.28.0-next.7",
        "0.29.0-next.0",
        "0.29.0-next.2",
        "0.29.0-beta.9",
      ])
    ).toBe("0.29.0-next.3");
  });

  test("skips past an abandoned partial prerelease on any package", () => {
    // A native package can hold next.4 while the launcher stops at next.3.
    expect(
      nextPrereleaseVersion("0.29.0", ["0.29.0-next.3", "0.29.0-next.4"])
    ).toBe("0.29.0-next.5");
  });

  test("refuses a prerelease base and only accepts next versions", () => {
    expect(() => nextPrereleaseVersion("0.29.0-next.1", [])).toThrow(
      "stable base version"
    );
    expect(isNextVersion("0.29.0-next.0")).toBe(true);
    expect(isNextVersion("0.29.0-next.01")).toBe(false);
    expect(isNextVersion("0.29.0")).toBe(false);
    expect(isNextVersion("0.29.0-beta.1")).toBe(false);
  });

  test("every next version maps to the next dist-tag, never latest", () => {
    expect(distTagForVersion("0.29.0-next.0")).toBe("next");
    expect(distTagForVersion("1.0.0-next.12")).toBe("next");
  });

  test("applies one exact version to all eight manifests and launcher pins", () => {
    const updated = applyNextVersionToManifests(
      releaseManifests("0.28.0"),
      "0.29.0-next.2"
    );
    for (const spec of RELEASE_PACKAGE_SPECS) {
      expect(updated[spec.directory]?.version).toBe("0.29.0-next.2");
    }
    const launcher = updated["apps/skillset"]?.optionalDependencies as Record<
      string,
      string
    >;
    expect(Object.values(launcher)).toEqual(
      Array(Object.keys(launcher).length).fill("0.29.0-next.2")
    );
    expect(() =>
      applyNextVersionToManifests(releaseManifests("0.28.0"), "0.29.0")
    ).toThrow("Refusing to apply 0.29.0");
  });

  test("publishes only when package-facing paths changed since the last next tag", () => {
    const base = {
      force: false,
      pendingVersion: "0.29.0",
      previousTag: "v0.29.0-next.1",
    };
    expect(
      decideNextPublish({ ...base, pendingVersion: undefined, changedFiles: [] })
        .publish
    ).toBe(false);
    expect(
      decideNextPublish({
        ...base,
        changedFiles: [
          { path: "docs/development/package-releases.md", status: "M" },
          { path: ".changeset/new-thing.md", status: "A" },
        ],
      }).publish
    ).toBe(false);
    expect(
      decideNextPublish({
        ...base,
        changedFiles: [{ path: "packages/core/src/index.ts", status: "M" }],
      }).publish
    ).toBe(true);
    expect(
      decideNextPublish({
        ...base,
        changedFiles: [
          { path: "packages/core/src/moved.ts", status: "D" },
          { path: "docs/moved.ts", status: "A" },
        ],
      }).publish
    ).toBe(true);
    expect(
      decideNextPublish({
        ...base,
        previousTag: undefined,
        changedFiles: undefined,
      }).publish
    ).toBe(true);
    expect(
      decideNextPublish({ ...base, force: true, changedFiles: [] }).publish
    ).toBe(true);
  });
});

describe("next channel source freshness", () => {
  const older = "a".repeat(40);
  const newer = "b".repeat(40);

  test("publishes only the commit that is main right now", () => {
    expect(
      supersededSourceReason({ mainHeadSha: newer, sourceSha: newer })
    ).toBeUndefined();
  });

  test("refuses a rerun of an older SHA after main has moved", () => {
    expect(
      supersededSourceReason({ mainHeadSha: newer, sourceSha: older })
    ).toContain("no longer main");
  });

  test("fails closed when the main head cannot be read", () => {
    expect(
      supersededSourceReason({ mainHeadSha: undefined, sourceSha: older })
    ).toContain("could not read the current main head");
  });
});

describe.skipIf(process.platform === "win32")("next publish guard", () => {
  const source = "a".repeat(40);
  const newer = "b".repeat(40);

  test.each([
    {
      conclusion: "allows the current source",
      exit: 0,
      log: "is still the main head",
      main: source,
      output: "should_publish=true\n",
    },
    {
      conclusion: "skips a superseded source",
      exit: 0,
      log: "is no longer main",
      main: newer,
      output: "should_publish=false\n",
    },
    {
      conclusion: "fails when the main head is unavailable",
      exit: 1,
      log: "could not read the current main head",
      main: "",
      output: "",
    },
    {
      conclusion: "rejects a malformed source",
      exit: 1,
      log: "guard requires a full commit SHA in --source-sha",
      main: newer,
      output: "",
      sourceSha: "main",
    },
  ])("$conclusion", async ({ main, exit, output, log, sourceSha = source }) => {
    const root = await createTestFixtureRoot("skillset-next-guard-");
    const outputPath = path.join(root, "output");
    await writeFile(outputPath, "");
    await writeFile(
      path.join(root, "git"),
      `#!/bin/sh
[ "$*" = "ls-remote --exit-code origin refs/heads/main" ] || exit 2
[ -n "${main}" ] || exit 1
printf '%s\\trefs/heads/main\\n' "${main}"
`,
      { mode: 0o755 }
    );
    const child = Bun.spawn(
      [
        process.execPath,
        path.join(import.meta.dir, "..", "next-release.ts"),
        "guard",
        "--source-sha",
        sourceSha,
      ],
      {
        env: {
          ...process.env,
          GITHUB_OUTPUT: outputPath,
          PATH: `${root}${path.delimiter}${process.env.PATH ?? ""}`,
        },
        stderr: "pipe",
      }
    );
    const [exitCode, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ]);
    expect(exitCode, stderr).toBe(exit);
    expect(stderr).toContain(log);
    expect(await readFile(outputPath, "utf-8")).toBe(output);
  });
});
