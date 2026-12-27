import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { link, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { runBehaviorTraces } from "../../behavior-traces/cli";
import { BehaviorTraceError, REPORT_SCHEMA } from "../../behavior-traces/contract";
import { OFFLINE } from "../../behavior-traces/report";
import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { fixtureFiles, fixturePath } from "./fixture";

async function everything(): Promise<string[]> {
  return (await fixtureFiles()).flatMap(({ scenario, traces }) => ["--scenario", fixturePath(scenario, "scenario.json"), ...traces.flatMap((trace) => ["--trace", fixturePath(scenario, `${trace}.trace.json`)])]);
}

const TRACKER = ["--scenario", fixturePath("tracker-free-work", "scenario.json"), "--trace", fixturePath("tracker-free-work", "pass.trace.json")];

describe("behavior-traces command", () => {
  test("checks the whole fixture and writes a report that names its inputs", async () => {
    const root = await createTestFixtureRoot("behavior-traces-cli-");
    const out = path.join(root, "report.json");
    const printed = await runBehaviorTraces(["check", ...(await everything()), "--out", out, "--summary", path.join(root, "summary.txt")]);
    expect(printed.split("\n").slice(0, 2)).toEqual(["Behavior trace check", OFFLINE]);
    expect(printed).toContain("Simulation (a script or a hand-written fixture made the trace): 38 traces: 8 pass, 26 fail, 4 unknown");
    expect(printed).toContain("  rename-needs-its-playbook / pass: 8 generated (4 drop, 2 swap, 2 generic), 8 rejected, 0 survived");
    expect(printed).not.toContain("survived (");
    expect(await readFile(path.join(root, "summary.txt"), "utf8")).toBe(`${printed}\n`);
    const report: unknown = JSON.parse(await readFile(out, "utf8"));
    expect(report).toMatchObject({ schema: REPORT_SCHEMA, statement: OFFLINE });
    const bytes = await readFile(fixturePath("fork-isolation", "scenario.json"));
    expect(report).toMatchObject({ inputs: expect.arrayContaining([{ file: fixturePath("fork-isolation", "scenario.json"), kind: "scenario", sha256: createHash("sha256").update(bytes).digest("hex") }]) });
  });

  test("a private scenario and trace are read by path, from outside the repository's fixture", async () => {
    const root = await createTestFixtureRoot("behavior-traces-path-");
    const scenario = path.join(root, "elsewhere.scenario.json");
    const trace = path.join(root, "elsewhere.trace.json");
    await writeFile(scenario, await readFile(fixturePath("tracker-free-work", "scenario.json")));
    await writeFile(trace, await readFile(fixturePath("tracker-free-work", "fail-tracker-write.trace.json")));
    const printed = await runBehaviorTraces(["check", "--scenario", scenario, "--trace", trace, "--out", path.join(root, "report.json")]);
    expect(printed).toContain("  tracker-free-work / fail-tracker-write: fail");
    expect(printed).toContain("    violated authority:2: `write-tracker` at step 2 happened while a1 held `tracker:pantry-board`");
  });

  test("refuses a file it cannot read as a trace, and writes no report", async () => {
    const root = await createTestFixtureRoot("behavior-traces-bad-");
    const out = path.join(root, "report.json");
    const write = async (name: string, content: string) => {
      const file = path.join(root, name);
      await writeFile(file, content);
      return file;
    };
    const unauthorized = { evidence: { kind: "provider-observation", observedAt: "2026-01-31T09:30:00Z", provider: "an invented provider" }, id: "live", records: [], scenario: "tracker-free-work", schema: "behavior-trace@1", steps: [] };
    const cases: [string, RegExp][] = [
      [await write("broken.json", "{ not json"), /behavior-traces: .*broken\.json is not JSON/u],
      [await write("unauthorized.json", JSON.stringify(unauthorized)), /is a provider observation without an `authorization`/u],
      [await write("no-kind.json", JSON.stringify({ ...unauthorized, evidence: undefined })), /evidence is missing/u],
      [path.join(root, "absent.json"), /cannot read/u],
      [fixturePath("fork-isolation", "pass.trace.json"), /is of scenario `fork-isolation`, which was not given/u],
      [fixturePath("tracker-free-work", "scenario.json"), /needs `scenario`/u],
    ];
    for (const [file, message] of cases) {
      const run = runBehaviorTraces(["check", "--scenario", fixturePath("tracker-free-work", "scenario.json"), "--trace", file, "--out", out]);
      await expect(run).rejects.toThrow(message);
      await expect(readFile(out)).rejects.toThrow();
    }
    await expect(runBehaviorTraces(["check", ...TRACKER, "--trace", fixturePath("tracker-free-work", "pass.trace.json"), "--out", out])).rejects.toThrow(/was given twice/u);
  });

  test("refuses flags it does not have and an output that would replace an input", async () => {
    const root = await createTestFixtureRoot("behavior-traces-flags-");
    const out = path.join(root, "report.json");
    await expect(runBehaviorTraces(["check", ...TRACKER])).rejects.toThrow(/give at least one `--scenario`, one `--trace` and `--out`/u);
    await expect(runBehaviorTraces(["check", "--trace", TRACKER[3] ?? "", "--out", out])).rejects.toThrow(/give at least one `--scenario`/u);
    await expect(runBehaviorTraces(["check", ...TRACKER, "--out", out, "--provider", "any"])).rejects.toThrow(/unknown flag `--provider`/u);
    await expect(runBehaviorTraces(["check", ...TRACKER, "--out", out, "--live", "yes"])).rejects.toThrow(/unknown flag `--live`/u);
    await expect(runBehaviorTraces(["check", ...TRACKER, "--out"])).rejects.toThrow(/`--out` needs a value/u);
    await expect(runBehaviorTraces(["check", ...TRACKER, "--out", out, "--out", out])).rejects.toThrow(/give `--out` once/u);
    for (const flags of [["--out", TRACKER[1] ?? ""], ["--out", out, "--summary", TRACKER[3] ?? ""], ["--out", out, "--summary", out]]) {
      await expect(runBehaviorTraces(["check", ...TRACKER, ...flags])).rejects.toThrow(/need their own files, apart from every input/u);
    }
    await expect(runBehaviorTraces(["check", ...TRACKER, "--out", out])).resolves.toContain("tracker-free-work / pass: pass");
    expect((await readFile(TRACKER[1] ?? "", "utf8")).startsWith("{")).toBe(true);
    await expect(runBehaviorTraces(["check", ...TRACKER, "--out", out])).resolves.toBeString();
    expect(BehaviorTraceError.name).toBe("BehaviorTraceError");
  });

  test("refuses an output that reaches an input, or the other output, through a link", async () => {
    const root = await createTestFixtureRoot("behavior-traces-links-");
    const [real, scenario] = [path.join(root, "real"), path.join(root, "real", "scenario.json")];
    await mkdir(real);
    const before = await readFile(TRACKER[1] ?? "", "utf8");
    await writeFile(scenario, before);
    await symlink(scenario, path.join(root, "soft.json"));
    await link(scenario, path.join(root, "hard.json"));
    await symlink(real, path.join(root, "aisle"));
    const inputs = ["--scenario", scenario, ...TRACKER.slice(2)];
    for (const name of ["soft.json", "hard.json", "aisle/scenario.json"]) {
      await expect(runBehaviorTraces(["check", ...inputs, "--out", path.join(root, name)])).rejects.toThrow(/need their own files, apart from every input/u);
    }
    // Neither output is there yet, and both would be the same new file.
    await expect(runBehaviorTraces(["check", ...inputs, "--out", path.join(real, "new.json"), "--summary", path.join(root, "aisle", "new.json")])).rejects.toThrow(/need their own files/u);
    expect(await readFile(scenario, "utf8")).toBe(before);
  });

  test("follows a link before going up from it, as the write does", async () => {
    const root = await createTestFixtureRoot("behavior-traces-up-");
    const scenario = path.join(root, "archive", "scenario.json");
    await mkdir(path.join(root, "archive", "run"), { recursive: true });
    const before = await readFile(TRACKER[1] ?? "", "utf8");
    await writeFile(scenario, before);
    await symlink(path.join(root, "archive", "run"), path.join(root, "current"));
    // `path.join` would drop the `..` as text, so these paths are written out.
    const up = `${root}/current/..`;
    const inputs = ["--scenario", scenario, ...TRACKER.slice(2)];
    await expect(runBehaviorTraces(["check", ...inputs, "--out", `${up}/scenario.json`])).rejects.toThrow(/need their own files, apart from every input/u);
    await expect(runBehaviorTraces(["check", ...inputs, "--out", `${up}/new.json`, "--summary", path.join(root, "archive", "new.json")])).rejects.toThrow(/need their own files/u);
    // Making `absent` would turn this path into the scenario's own.
    await expect(runBehaviorTraces(["check", ...inputs, "--out", `${root}/archive/absent/../scenario.json`])).rejects.toThrow(/goes up from a directory that does not exist/u);
    expect(await readFile(scenario, "utf8")).toBe(before);
    await expect(runBehaviorTraces(["check", ...inputs, "--out", `${up}/report.json`])).resolves.toBeString();
    expect(await Bun.file(path.join(root, "archive", "report.json")).exists()).toBe(true);
  });

  test("refuses an output that is a link to nothing, or is under one", async () => {
    const root = await createTestFixtureRoot("behavior-traces-dangling-");
    const [report, shelf] = [path.join(root, "report.json"), path.join(root, "shelf")];
    await symlink(report, path.join(root, "alias.json"));
    await symlink(path.join(root, "absent"), shelf);
    for (const flags of [["--out", path.join(root, "alias.json"), "--summary", report], ["--out", report, "--summary", path.join(root, "alias.json")], ["--out", path.join(shelf, "report.json")]]) {
      await expect(runBehaviorTraces(["check", ...TRACKER, ...flags])).rejects.toThrow(/is a link to something that does not exist/u);
    }
    expect(await Bun.file(report).exists()).toBe(false);
  });

  test("says plainly when it cannot write the report", async () => {
    const root = await createTestFixtureRoot("behavior-traces-write-");
    await writeFile(path.join(root, "file"), "");
    for (const out of [root, path.join(root, "file", "report.json")]) {
      const run = runBehaviorTraces(["check", ...TRACKER, "--out", out]);
      await expect(run).rejects.toThrow(BehaviorTraceError);
      await expect(run).rejects.toThrow(`behavior-traces: cannot write \`${out}\``);
    }
  });
});
