import { describe, expect, test } from "bun:test";

import { diagnoseMcpCatalog } from "../mcp-limits";
import type { McpSkillFiles } from "../mcp-limits";
import { textFile } from "../render-support";

const base = "mcp/workspace/skills/check";
const entry = textFile(`${base}/SKILL.md`, "x");
const skill = (
  files: McpSkillFiles["files"],
  name = "check"
): McpSkillFiles => ({
  directory: base,
  files,
  name,
  source: ".skillset/skills/check/SKILL.md",
});
const diagnose = (...skills: McpSkillFiles[]) =>
  diagnoseMcpCatalog("mcp/workspace/manifest.json", skills, "skillset.yaml");
const errors = (item: McpSkillFiles) =>
  diagnose(item).filter((issue) => issue.severity === "error");
const bytes = (length: number) => ({
  ...entry,
  content: new Uint8Array(length).fill(65),
});

describe("MCP publication limits", () => {
  test("the directory and rendered name must agree", () => {
    expect(diagnose(skill([entry]))).toEqual([]);
    expect(errors(skill([entry], "different"))).toMatchObject([
      {
        code: "mcp-standard",
        message: expect.stringContaining("different"),
        outputPath: entry.path,
      },
    ]);
  });

  test("counts SKILL.md and every file up to and including 512", () => {
    const files = [
      entry,
      ...Array.from({ length: 511 }, (_, i) => textFile(`${base}/${i}`, "")),
    ];
    expect(errors(skill(files))).toEqual([]);
    expect(
      errors(skill([...files, textFile(`${base}/last`, "")]))
    ).toMatchObject([
      { message: expect.stringContaining("512"), outputPath: entry.path },
    ]);
  });

  test("the 16 MiB cap counts bytes across the whole skill", () => {
    const full = bytes(16_777_215);
    expect(errors(skill([full, textFile(`${base}/tail`, "a")]))).toEqual([]);
    expect(errors(skill([full, textFile(`${base}/tail`, "é")]))).toMatchObject([
      { message: expect.stringContaining("16777216"), severity: "error" },
    ]);
  });

  test("the dated Claude Code text and total warnings are independent of the standard", () => {
    const full = bytes(102_400);
    expect(diagnose(skill([full]))).toEqual([]);
    expect(diagnose(skill([bytes(102_401)]))).toMatchObject([
      {
        code: "mcp-consumer",
        message: expect.stringMatching(/Claude Code.*2026-11-24.*102400/u),
        severity: "warning",
      },
    ]);
    const files = [
      full,
      ...[1, 2, 3].map((i) => ({ ...full, path: `${base}/file${i}` })),
    ];
    expect(diagnose(skill(files))).toEqual([]);
    expect(
      diagnose(skill([...files, textFile(`${base}/extra`, "1")]))
    ).toMatchObject([
      { message: expect.stringContaining("409600"), severity: "warning" },
    ]);
  });

  test("classifies current and historical file restrictions without dropping anything", () => {
    const files = [
      entry,
      textFile(`${base}/bundle.ZIP`, ""),
      textFile(`${base}/.DS_Store`, ""),
      textFile(`${base}/data.tgz`, ""),
      textFile(`${base}/dist/file.js`, ""),
      textFile(`${base}/distant/file.js`, ""),
      textFile(`${base}/asset`, "x\0y"),
      { ...entry, content: Uint8Array.of(255), path: `${base}/bad-utf8` },
    ];
    const findings = diagnose(skill(files));
    expect(findings.every((issue) => issue.severity === "warning")).toBe(true);
    expect(findings.map((issue) => issue.outputPath)).toEqual(
      [
        "bundle.ZIP",
        ".DS_Store",
        "data.tgz",
        "dist/file.js",
        "asset",
        "bad-utf8",
      ].map((file) => `${base}/${file}`)
    );
    expect(findings[0]?.message).toContain("2026-12-31");
    expect(findings[2]?.message).toContain("2026-11-24");
  });

  test("the 100-skill ceiling applies independently to each catalog", () => {
    const skills = Array.from({ length: 101 }, (_, i) => {
      const name = `demo-${i}`;
      const directory = `skills/${name}`;
      return {
        directory,
        files: [textFile(`${directory}/SKILL.md`, "x")],
        name,
        source: `.skillset/${directory}/SKILL.md`,
      };
    });
    expect(diagnose(...skills.slice(0, 100))).toEqual([]);
    expect(diagnose(...skills)).toMatchObject([
      {
        code: "mcp-consumer",
        message: expect.stringContaining("100"),
        outputPath: "mcp/workspace/manifest.json",
        path: "skillset.yaml",
      },
    ]);
    expect(
      diagnoseMcpCatalog(
        "mcp/plugins/other/manifest.json",
        skills.slice(1),
        ".skillset/plugins/other/skillset.yaml"
      )
    ).toEqual([]);
  });
});
