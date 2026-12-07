import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { selectLane } from "../ci-lane";

const repoRoot = join(import.meta.dir, "..", "..");

describe("CI lane selection", () => {
  test("a change inside the legend package selects the legend lane", () => {
    expect(selectLane(["packages/legend/src/read-host-env.ts"])).toBe("legend");
    expect(selectLane(["packages/legend/README.md", "packages/legend/package.json", ""])).toBe(
      "legend"
    );
    expect(selectLane(["packages/legend/src/read-host-env.ts", ".changeset/legend-hosts.md"])).toBe("legend");
  });

  test("anything outside the legend package selects the full lane", () => {
    expect(selectLane([])).toBe("full");
    expect(selectLane(["", "  "])).toBe("full");
    expect(selectLane([".changeset/legend-hosts.md"])).toBe("full");
    expect(selectLane(["packages/legend/src/read-host-env.ts", "packages/core/src/build.ts"])).toBe("full");
    expect(selectLane(["packages/legend/src/read-host-env.ts", "scripts/ci-lane.ts"])).toBe("full");
    expect(selectLane(["packages/legend/src/read-host-env.ts", ".github/workflows/ci.yml"])).toBe("full");
    expect(selectLane(["packages/legend/src/read-host-env.ts", "package.json"])).toBe("full");
    expect(selectLane(["packages/legend/src/read-host-env.ts", "docs/reference/legend/v1/hooks.json"])).toBe(
      "full"
    );
    expect(selectLane(["packages/legend/src/read-host-env.ts", ".changeset/config.json"])).toBe("full");
    expect(selectLane(["packages/legend/src/read-host-env.ts", ".changeset/README.md"])).toBe("full");
    expect(selectLane(["packages/legend/src/read-host-env.ts", ".changeset/nested/entry.md"])).toBe("full");
    expect(selectLane(["packages/legendary/src/index.ts"])).toBe("full");
    expect(selectLane(['"packages/legend/sp ace.ts"'])).toBe("full");
  });
});

describe("CI workflow lane contract", () => {
  const workflow = Bun.file(join(repoRoot, ".github/workflows/ci.yml")).text();
  const checkJob = async () => {
    const text = await workflow;
    const start = text.indexOf("\n  check:\n");
    const end = text.indexOf("\n  skillset-ci:\n");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return text.slice(start, end);
  };

  test("only pull requests select a lane, inside the required check job", async () => {
    const job = await checkJob();
    expect(job).toContain("if: github.event_name != 'pull_request' || !github.event.pull_request.draft");
    expect(job.match(/scripts\/ci-lane\.ts/gu)).toHaveLength(1);
    expect(job).toMatch(
      /- name: Select lane\n\s+id: lane\n\s+if: github\.event_name == 'pull_request'\n/u
    );
    expect((await workflow).match(/bun scripts\/ci-lane\.ts/gu)).toHaveLength(1);
  });

  test("the full check runs unless the legend lane was selected", async () => {
    const job = await checkJob();
    expect(job).toMatch(
      /if: steps\.lane\.outputs\.lane == 'legend'\n\s+run: bun run check:legend\n/u
    );
    expect(job).toMatch(/if: steps\.lane\.outputs\.lane != 'legend'\n\s+run: bun run check\n/u);
    expect(job.match(/run: bun run check\n/gu)).toHaveLength(1);
  });

  test("the legend lane keeps the checks a legend change can break", async () => {
    const { scripts } = (await Bun.file(join(repoRoot, "package.json")).json()) as {
      readonly scripts: Readonly<Record<string, string>>;
    };
    expect(scripts["check:legend"]).toBe("bun run test:sandbox -- bun run check:legend:repo");
    for (const step of [
      "bun run standalone-packages:guard",
      "bun run terminology:guard",
      "bun run typecheck",
      "scripts/__tests__/standalone-package-guard.test.ts",
      "scripts/docs/__tests__/legend-read-host-env.test.ts",
      "bun scripts/legend-smoke.ts",
      "bun run docs:check",
      "git diff --check",
    ]) {
      expect(scripts["check:legend:repo"], step).toContain(step);
    }
  });
});
