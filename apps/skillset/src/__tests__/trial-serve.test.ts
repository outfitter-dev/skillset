import { describe, expect, test } from "bun:test";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { LintDraftReport, LintFactBrief, LintFactListing, LintValidationReport, SkillsetCliResult } from "@skillset/schema";

import {
  DRAFT_PATH,
  PACKAGE,
  PACKAGE_PATH,
  POLICY,
  POLICY_PATH,
  pathOf,
  UNRENDERABLE,
  WORKSPACE,
  WRONG_PACKAGE,
} from "../../../../packages/core/src/__tests__/lint-draft-fixture";
import { patchOf } from "../../../../packages/core/src/__tests__/lint-fix-fixture";
import { contractFixture, runSkillsetCli } from "./contract-test-helpers";
import { McpTestClient, type McpToolAnswer } from "./mcp-test-client";

const SLOW = 120_000;
const READ_ONLY_TOOLS = ["trial_facts", "trial_check", "trial_brief", "trial_preview", "trial_fix", "trial_replay", "trial_compare"];
const INTENT = "A skill that carries the alpha partial should say so.";

/** Every entry under the root with its time and bytes, to show that nothing was written, moved, or left behind. */
async function tree(root: string, at = ""): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const entry of (await readdir(join(root, at), { withFileTypes: true })).toSorted((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(at, entry.name);
    if (entry.isDirectory()) Object.assign(entries, { [`${path}/`]: "" }, await tree(root, path));
    else entries[path] = `${(await lstat(join(root, path))).mtimeMs} ${await readFile(join(root, path), "utf8")}`;
  }
  return entries;
}

/** What an agent does with its own file tools. The server never writes a draft or a package. */
async function author(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

/** The one result document of a tool call, which must also be the text it carries. */
function resultOf<Data>(answer: McpToolAnswer): SkillsetCliResult & { readonly data: Data } {
  expect(answer.content).toHaveLength(1);
  expect(JSON.parse(answer.content[0]?.text ?? "")).toEqual(answer.structuredContent);
  const result = answer.structuredContent as unknown as SkillsetCliResult & { readonly data: Data };
  expect(answer.isError).toBe(!result.ok);
  expect(result.ok).toBe(result.exitCode === 0);
  return result;
}

/** Every leaf of a document by its path, so that two documents can be compared one field at a time. */
function fields(value: unknown, at = "$", into: Record<string, unknown> = {}): Record<string, unknown> {
  if (Array.isArray(value)) {
    into[`${at}.length`] = value.length;
    for (const [index, item] of value.entries()) fields(item, `${at}[${index}]`, into);
  } else if (typeof value === "object" && value !== null) {
    into[`${at}{}`] = Object.keys(value).toSorted().join(",");
    for (const [key, item] of Object.entries(value)) fields(item, `${at}.${key}`, into);
  } else into[at] = value;
  return into;
}

async function session<Result>(root: string, flags: readonly string[], run: (client: McpTestClient) => Promise<Result>): Promise<Result> {
  const client = new McpTestClient(root, ...flags);
  try {
    await client.initialize();
    return await run(client);
  } finally {
    const { exitCode, stderr } = await client.close();
    expect(exitCode).toBe(0);
    expect(stderr).toBe(`skillset: serving lint rule tools for ${root} over stdio, ${flags.includes("--write") ? "with adoption on" : "read-only"}\n`);
  }
}

describe("skillset trial serve", () => {
  test("carries a rule from intent to adoption through a stdio client", async () => {
    // The workspace has a policy and skills, and no package or draft yet.
    const { [DRAFT_PATH]: _draft, [PACKAGE_PATH]: _package, ...files } = WORKSPACE;
    const root = await contractFixture(files);
    const client = new McpTestClient(root, "--write");

    // The server speaks first only when spoken to, and names itself.
    const hello = await client.initialize("2025-06-18");
    expect(hello).toMatchObject({ capabilities: { tools: { listChanged: false } }, protocolVersion: "2025-06-18", serverInfo: { name: "skillset" } });
    expect(hello.instructions).toContain("trial_adopt writes the reviewed rules");
    const tools = await client.tools();
    expect(tools.map(({ name }) => name)).toEqual([...READ_ONLY_TOOLS, "trial_adopt"]);
    expect(tools.filter(({ annotations }) => annotations.readOnlyHint !== true).map(({ name }) => name)).toEqual(["trial_adopt"]);

    // 1. Intent, and the facts that can answer it.
    const listing = resultOf<LintFactListing>(await client.call("trial_facts"));
    expect(listing).toMatchObject({ command: "trial facts", exitCode: 0, kind: "data" });
    expect(listing.data.status).toBe("complete");
    const headings = listing.data.facts.find(({ id }) => id === "skill/headings");
    expect(headings).toMatchObject({ kind: "headings", phases: ["source", "rendered"], readAs: "heading", subject: "skill" });
    expect(headings?.workspace[1]).toMatchObject({ observed: 22, phase: "rendered", unavailable: 0 });

    // 2. A draft, with a positive example and a nearby negative one. The first try has a wrong example.
    await author(root, PACKAGE_PATH, WRONG_PACKAGE);
    await author(root, DRAFT_PATH, "version: 1\npackages:\n  markers: ../lint/markers\nrules:\n  markers/alpha: warning\n  markers/beta: warning\n");
    const wrong = resultOf<LintValidationReport>(await client.call("trial_check", { path: DRAFT_PATH }));
    expect(wrong).toMatchObject({ command: "trial check", exitCode: 1 });
    expect(wrong.data.errors).toMatchObject([{ file: PACKAGE_PATH, where: "rules.markers/beta.examples[2]" }]);
    expect(wrong.data.errors[0]?.line).toBeGreaterThan(1);
    // The preview shows the same wrong example and can't be adopted.
    const blocked = resultOf<LintDraftReport>(await client.call("trial_preview", { draft: DRAFT_PATH }));
    expect(blocked.data.status).toBe("blocked");
    expect(blocked.diagnostics.map(({ code }) => code)).toEqual(["lint.draft-wrong-example"]);

    // 3. Refine the package until each example holds.
    await author(root, PACKAGE_PATH, PACKAGE);
    const checked = resultOf<LintValidationReport>(await client.call("trial_check", { path: "lint/markers" }));
    expect(checked.data).toMatchObject({ errors: [], kind: "package", rules: ["markers/alpha", "markers/beta"], status: "valid" });
    expect(checked.data.examples.filter(({ ruleId }) => ruleId === "markers/alpha").map(({ actual, expect: expected, name }) => [name, expected, actual])).toEqual([
      ["with the marker", "finding", "finding"],
      ["without it", "pass", "pass"],
    ]);

    // 4. Preview what one rule changes here.
    const first = resultOf<LintDraftReport>(await client.call("trial_preview", { draft: DRAFT_PATH, rules: ["markers/alpha"] }));
    expect(first).toMatchObject({ command: "trial", exitCode: 0, kind: "plan" });
    expect(first.data.status).toBe("ready");
    expect(first.data.comparison.added.filter(({ finding }) => finding.ruleId === "markers/alpha")).toHaveLength(5);
    expect(first.data.policy.changes).toEqual([
      { kind: "package", namespace: "markers", package: "./lint/markers" },
      { after: { severity: "warning" }, kind: "rule", ruleId: "markers/alpha" },
    ]);
    // The other rule of the package comes on too, and the preview says so before anything is written.
    expect(first.data.policy.activates.map(({ ruleId }) => ruleId)).toEqual(["markers/beta"]);

    // 5. Refine the draft. The earlier digest no longer names what would be written.
    await author(root, DRAFT_PATH, "version: 1\npackages:\n  markers: ../lint/markers\nrules:\n  markers/alpha: error\n  markers/beta: off\n");
    const rules = ["markers/alpha", "markers/beta"];
    const second = resultOf<LintDraftReport>(await client.call("trial_preview", { draft: DRAFT_PATH, rules }));
    expect(second.data.digest).not.toBe(first.data.digest);
    expect(second.data.policy.activates).toEqual([]);
    expect(second.data.current.status).toBe("blocked");
    const beforeAdoption = await tree(root);
    const stale = resultOf<LintDraftReport>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: first.data.digest, rules }));
    expect(stale.data.adoption).toMatchObject({ state: "refused", written: [] });
    expect(stale.data.adoption?.refusals.map(({ code }) => code)).toEqual(["stale"]);
    expect(await tree(root)).toEqual(beforeAdoption);

    // 6. Adopt exactly what was reviewed.
    const adopted = resultOf<LintDraftReport>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: second.data.digest, rules }));
    expect(adopted).toMatchObject({ command: "trial", exitCode: 0, kind: "mutation" });
    expect(adopted.data.adoption).toMatchObject({ refusals: [], state: "adopted", written: [POLICY_PATH] });
    // What was written, where each entry came from, and how to take it out again.
    const markers = { namespace: "markers", path: "lint/markers" };
    expect(adopted.data.adoption?.undo).toMatchObject({
      created: false,
      file: POLICY_PATH,
      steps: [
        { action: "remove", entry: "packages.markers", origin: { draft: DRAFT_PATH, package: markers }, wrote: "./lint/markers" },
        { action: "remove", entry: "rules.markers/alpha", origin: { draft: DRAFT_PATH, package: markers }, wrote: { severity: "error" } },
        { action: "remove", entry: "rules.markers/beta", origin: { draft: DRAFT_PATH, package: markers }, wrote: { severity: "off" } },
      ],
    });
    expect(adopted.data.draft.rules.find(({ ruleId }) => ruleId === "markers/alpha")?.after?.origins.severity).toEqual({ kind: "policy", path: POLICY_PATH });
    const after = await tree(root);
    expect(Object.keys(after)).toEqual(Object.keys(beforeAdoption));
    expect(Object.keys(after).filter((path) => after[path] !== beforeAdoption[path])).toEqual([POLICY_PATH]);
    const policy = await readFile(join(root, POLICY_PATH), "utf8");
    expect(policy).toContain("packages:\n  markers: ./lint/markers\n");
    expect(policy).toContain("  markers/alpha: error\n  markers/beta: off\n");
    expect(policy.startsWith("# The team's policy.\nversion: 1\n")).toBe(true);

    // The workspace's own lint now reports what the preview showed, and a second adoption has nothing to write.
    const again = resultOf<LintDraftReport>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: second.data.digest, rules }));
    expect(again.data.adoption).toEqual({ refusals: [], state: "unchanged", written: [] });
    const lint = await runSkillsetCli("check", "--only", "lint", "--json", "--root", root);
    expect(JSON.stringify(JSON.parse(lint.stdout).data).match(/"ruleId":"markers\/alpha"/gu)?.length).toBeGreaterThanOrEqual(5);

    // 7. A rule that no fact can answer gets a brief, and nothing else.
    const beforeBrief = await tree(root);
    const brief = resultOf<LintFactBrief>(await client.call("trial_brief", { fact: "skill/codeBlockCount", intent: INTENT, kind: "count" }));
    expect(brief).toMatchObject({ command: "trial brief", exitCode: 0 });
    expect(brief.data).toMatchObject({ intent: INTENT, status: "missing", subject: "skill" });
    expect(brief.data.fixture?.expectedError).toContain(`names "codeBlockCount", which a skill does not have`);
    expect(await tree(root)).toEqual(beforeBrief);

    expect(await client.close()).toEqual({ exitCode: 0, stderr: `skillset: serving lint rule tools for ${root} over stdio, with adoption on\n` });
    // Nothing but protocol messages went to standard output.
    expect(client.lines.length).toBeGreaterThan(10);
  }, SLOW);

  test("returns the same document as the command line, field by field", async () => {
    const files = {
      ...WORKSPACE,
      "drafts/bad.yaml": "version: 1\nrules:\n  skill/body-lines:\n    severity: loud\n",
      "drafts/comma.json": `{\n  "version": 1,\n}\n`,
      // Shortens the one description that is over the built-in limit.
      "fix.patch": await patchOf(WORKSPACE, { [pathOf("plain")]: (WORKSPACE[pathOf("plain")] ?? "").replace("Use it when asked. ".repeat(4), "") }),
      "lint/preset/skillset.lint-package.yaml": "version: 1\nnamespace: preset\npresets:\n  preset/a:\n    rules: {}\n    extends: [gone]\n",
      "skillset.lint-package.yaml": "version: 1\nnamespace: whole\n",
    };
    const root = await contractFixture(files);
    const cases: readonly { readonly args: Record<string, unknown>; readonly cli: readonly string[]; readonly exitCode: number; readonly tool: string }[] = [
      { args: {}, cli: ["trial", "facts"], exitCode: 0, tool: "trial_facts" },
      { args: { path: DRAFT_PATH }, cli: ["trial", "check", DRAFT_PATH], exitCode: 0, tool: "trial_check" },
      { args: { path: "drafts/bad.yaml" }, cli: ["trial", "check", "drafts/bad.yaml"], exitCode: 1, tool: "trial_check" },
      { args: { path: "." }, cli: ["trial", "check", "."], exitCode: 0, tool: "trial_check" },
      ...["drafts/comma.json", "lint/preset", "lint/markers/skillset.lint-package.json"].map((path) =>
        ({ args: { path }, cli: ["trial", "check", path], exitCode: 1, tool: "trial_check" })),
      { args: { path: "../outside.yaml" }, cli: ["trial", "check", "../outside.yaml"], exitCode: 1, tool: "trial_check" },
      { args: { draft: DRAFT_PATH }, cli: ["trial", DRAFT_PATH], exitCode: 0, tool: "trial_preview" },
      { args: { draft: DRAFT_PATH, rules: ["markers/alpha"] }, cli: ["trial", DRAFT_PATH, "--adopt", "markers/alpha"], exitCode: 0, tool: "trial_preview" },
      { args: { patches: ["fix.patch"] }, cli: ["trial", "fix", "fix.patch"], exitCode: 0, tool: "trial_fix" },
      { args: { patches: ["none.patch"] }, cli: ["trial", "fix", "none.patch"], exitCode: 1, tool: "trial_fix" },
      { args: { after: "HEAD", before: "none" }, cli: ["trial", "compare", "--at", "none"], exitCode: 2, tool: "trial_compare" },
      { args: { draft: DRAFT_PATH, revisions: ["none"] }, cli: ["trial", "replay", DRAFT_PATH, "--at", "none"], exitCode: 2, tool: "trial_replay" },
      { args: { draft: DRAFT_PATH, fixtures: ["."] }, cli: ["trial", "replay", DRAFT_PATH, "--fixture", "."], exitCode: 0, tool: "trial_replay" },
      { args: { draft: DRAFT_PATH, fixtures: [" "] }, cli: ["trial", "replay", DRAFT_PATH, "--fixture", " "], exitCode: 2, tool: "trial_replay" },
      { args: { patches: [" "] }, cli: ["trial", "fix", " "], exitCode: 2, tool: "trial_fix" },
      // What was given and is blank is refused by the operation, so the code and the words are the same for both.
      ...["", "  "].flatMap((blank) => [
        { args: { path: blank }, cli: ["trial", "check", blank], exitCode: 2, tool: "trial_check" },
        { args: { draft: blank }, cli: ["trial", blank], exitCode: 2, tool: "trial_preview" },
        { args: { draft: DRAFT_PATH, rules: [blank] }, cli: ["trial", DRAFT_PATH, "--adopt", blank], exitCode: 2, tool: "trial_preview" },
        {
          args: { draft: DRAFT_PATH, reviewed: blank, rules: ["markers/alpha"] },
          cli: ["trial", DRAFT_PATH, "--adopt", "markers/alpha", "--reviewed", blank, "--yes"],
          exitCode: 2,
          tool: "trial_adopt",
        },
      ]),
      { args: { draft: "drafts/none.yaml" }, cli: ["trial", "drafts/none.yaml"], exitCode: 1, tool: "trial_preview" },
      {
        args: { draft: DRAFT_PATH, reviewed: "sha256:never-printed", rules: ["markers/alpha"] },
        cli: ["trial", DRAFT_PATH, "--adopt", "markers/alpha", "--reviewed", "sha256:never-printed", "--yes"],
        exitCode: 1,
        tool: "trial_adopt",
      },
    ];
    const brief = { args: { fact: "skill/codeBlockCount", intent: INTENT, kind: "count" }, cli: ["trial", "brief", "skill/codeBlockCount", "--kind", "count", "--reason", INTENT] };
    const before = await tree(root);
    await session(root, ["--write"], async (client) => {
      for (const { args, cli, exitCode, tool } of cases) {
        const fromCli = await runSkillsetCli(...cli, "--json", "--root", root);
        const fromMcp = resultOf<unknown>(await client.call(tool, args));
        expect([cli.join(" "), fromCli.exitCode, fromCli.stderr]).toEqual([cli.join(" "), exitCode, ""]);
        expect(fields(fromMcp)).toEqual(fields(JSON.parse(fromCli.stdout)));
        expect(fromMcp.exitCode).toBe(exitCode);
      }
      // A brief reads no workspace, so the command takes no root.
      const fromCli = await runSkillsetCli(...brief.cli, "--json");
      expect(fields(resultOf<unknown>(await client.call("trial_brief", brief.args)))).toEqual(fields(JSON.parse(fromCli.stdout)));
      expect(Object.keys(fields(JSON.parse(fromCli.stdout))).length).toBeGreaterThan(100);
      for (const [fact, intent] of [["skill/codeBlockCount", ""], ["skill/codeBlockCount", " \n"], ["", INTENT]] as const) {
        const blank = await runSkillsetCli("trial", "brief", fact, "--kind", "count", "--reason", intent, "--json");
        const answer = resultOf<unknown>(await client.call("trial_brief", { fact, intent, kind: "count" }));
        expect([blank.exitCode, answer.exitCode, answer.diagnostics[0]?.code]).toEqual([2, 2, "cli.usage"]);
        expect(fields(answer)).toEqual(fields(JSON.parse(blank.stdout)));
      }
    });
    expect(await tree(root)).toEqual(before);

    // An adoption too: the same draft adopted each way in two copies of the workspace.
    const [left, right] = [await contractFixture(files), await contractFixture(files)];
    const args = ["trial", DRAFT_PATH, "--adopt", "markers/alpha", "--json", "--root"];
    const { digest } = (JSON.parse((await runSkillsetCli(...args, left)).stdout) as { readonly data: LintDraftReport }).data;
    const fromCli = await runSkillsetCli("trial", DRAFT_PATH, "--adopt", "markers/alpha", "--reviewed", digest, "--yes", "--json", "--root", left);
    const fromMcp = await session(right, ["--write"], async (client) =>
      resultOf<LintDraftReport>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: digest, rules: ["markers/alpha"] }))
    );
    expect(fromMcp.data.adoption?.state).toBe("adopted");
    expect(fields(fromMcp)).toEqual(fields(JSON.parse(fromCli.stdout)));
    expect(await readFile(join(right, POLICY_PATH), "utf8")).toBe(await readFile(join(left, POLICY_PATH), "utf8"));
  }, SLOW);

  test("a read-only client changes nothing and has no tool that writes", async () => {
    const root = await contractFixture(WORKSPACE);
    const before = await tree(root);
    await session(root, [], async (client) => {
      const tools = await client.tools();
      expect(tools.map(({ name }) => name)).toEqual(READ_ONLY_TOOLS);
      for (const { annotations, inputSchema } of tools) {
        expect(annotations).toMatchObject({ openWorldHint: false, readOnlyHint: true });
        expect(inputSchema).toMatchObject({ additionalProperties: false, type: "object" });
      }
      // No tool takes a root or any other path that could leave the workspace the server started with.
      expect(tools.flatMap(({ inputSchema }) => Object.keys(inputSchema.properties as object)).toSorted()).toEqual(["after", "before", "draft", "draft", "fact", "fixtures", "intent", "kind", "patches", "path", "revisions", "rules"]);

      const preview = resultOf<LintDraftReport>(await client.call("trial_preview", { draft: DRAFT_PATH }));
      expect(preview.data.status).toBe("ready");
      expect(resultOf<LintFactListing>(await client.call("trial_facts")).data.status).toBe("complete");
      expect(resultOf<LintValidationReport>(await client.call("trial_check", { path: DRAFT_PATH })).data.status).toBe("valid");
      expect(resultOf<LintFactBrief>(await client.call("trial_brief", { fact: "workspace/ownerCount", intent: INTENT, kind: "count" })).data.status).toBe("missing");

      // Asking for the write anyway is refused by name, even with the digest of a real preview.
      const refused = await client.request("tools/call", { arguments: { draft: DRAFT_PATH, reviewed: preview.data.digest, rules: ["markers/alpha"] }, name: "trial_adopt" });
      expect(refused.result).toBeUndefined();
      expect(refused.error).toEqual({
        code: -32_602,
        message: "Unknown tool: trial_adopt. This server is read-only, so it can't adopt rules. A person can restart it with --write, or run the command that trial_preview returns in data.adoptCommand.",
      });
      // That command is in the result this client got, whole, and it is the one the command line prints.
      const { argv, shell } = preview.data.adoptCommand ?? {};
      expect(argv?.slice(0, 5)).toEqual(["skillset", "trial", DRAFT_PATH, "--root", root]);
      expect(argv?.slice(-3)).toEqual(["--reviewed", preview.data.digest, "--yes"]);
      expect((await runSkillsetCli("trial", DRAFT_PATH, "--root", root)).stdout).toEndWith(`\n  ${shell}\n`);
      // No read-only tool takes the arguments that would make it write.
      const smuggled = resultOf<unknown>(await client.call("trial_preview", { draft: DRAFT_PATH, reviewed: preview.data.digest, rules: ["markers/alpha"], yes: true }));
      expect(smuggled).toMatchObject({ exitCode: 2, kind: "diagnostics" });
      expect(smuggled.diagnostics).toEqual([{ code: "cli.usage", message: "skillset: trial_preview takes draft, rules; received reviewed", severity: "error" }]);
      // A path outside the workspace is refused as data, and one inside that isn't a draft is only an error.
      for (const draft of ["../outside.yaml", "/etc/hostname"]) {
        const outside = resultOf<unknown>(await client.call("trial_preview", { draft }));
        expect(outside.diagnostics[0]?.message).toContain("is outside the workspace");
      }
    });
    expect(await tree(root)).toEqual(before);
    expect(await readFile(join(root, POLICY_PATH), "utf8")).toBe(POLICY);
  }, SLOW);

  test("with adoption on, a write still needs the digest of the preview that was reviewed", async () => {
    const root = await contractFixture(WORKSPACE);
    const before = await tree(root);
    await session(root, ["--write"], async (client) => {
      const rules = ["markers/alpha"];
      const preview = resultOf<LintDraftReport>(await client.call("trial_preview", { draft: DRAFT_PATH, rules }));

      const none = resultOf<unknown>(await client.call("trial_adopt", { draft: DRAFT_PATH, rules }));
      expect(none.diagnostics).toEqual([{ code: "cli.usage", message: "skillset: trial_adopt needs reviewed as text", severity: "error" }]);
      const unnamed = resultOf<unknown>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: preview.data.digest, rules: [] }));
      expect(unnamed.diagnostics[0]?.message).toBe("skillset: trial_adopt writes only the rules it is given; name each one");
      // The digest of a preview of other rules is not a review of these.
      const other = resultOf<LintDraftReport>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: preview.data.digest, rules: ["markers/beta"] }));
      expect(other.data.adoption?.refusals.map(({ code }) => code)).toEqual(["stale"]);
      expect(await tree(root)).toEqual(before);

      // A preview goes stale when anything it covered changes: here, a skill.
      await author(root, ".skillset/skills/short/SKILL.md", "---\nname: short\ndescription: Use short.\n---\n\n{{> shared:alpha.md}}\n");
      const changed = await tree(root);
      const stale = resultOf<LintDraftReport>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: preview.data.digest, rules }));
      expect(stale).toMatchObject({ exitCode: 1, kind: "plan", ok: false });
      expect(stale.data.adoption).toMatchObject({ state: "refused", written: [] });
      expect(stale.diagnostics).toMatchObject([{ code: "lint.draft-stale", severity: "error" }]);
      expect(stale.data.digest).not.toBe(preview.data.digest);
      expect(await tree(root)).toEqual(changed);
      // Reviewing again is the way through.
      const adopted = resultOf<LintDraftReport>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: stale.data.digest, rules }));
      expect(adopted.data.adoption?.state).toBe("adopted");
    });
  }, SLOW);

  test("reports incomplete, never an empty success, when the workspace can't be rendered", async () => {
    const root = await contractFixture(UNRENDERABLE);
    const before = await tree(root);
    await session(root, ["--write"], async (client) => {
      const facts = await client.call("trial_facts");
      expect(facts.isError).toBe(true);
      const listing = resultOf<LintFactListing>(facts);
      expect(listing).toMatchObject({ exitCode: 2, ok: false });
      expect(listing.data.status).toBe("incomplete");
      expect(listing.data.renderFailure?.message).toContain("shared:missing.md");
      expect(listing.diagnostics).toMatchObject([{ code: "lint.facts-incomplete", severity: "error" }]);
      expect(listing.diagnostics[0]?.message).toMatch(/^\d+ values could not be read, because the workspace could not be rendered: .*shared:missing\.md/u);
      const rendered = listing.data.facts.find(({ id }) => id === "skill/fileCount")?.workspace[0];
      expect(rendered).toMatchObject({ observed: 0, unavailable: 11 });

      const preview = resultOf<LintDraftReport>(await client.call("trial_preview", { draft: DRAFT_PATH }));
      expect(preview).toMatchObject({ exitCode: 2, ok: false });
      expect(preview.data.status).toBe("incomplete");
      expect(preview.data.comparison.complete).toBe(false);
      expect(preview.diagnostics.map(({ code }) => code)).toContain("lint.draft-incomplete");
      const adopted = resultOf<LintDraftReport>(await client.call("trial_adopt", { draft: DRAFT_PATH, reviewed: preview.data.digest, rules: ["markers/alpha"] }));
      expect(adopted.data.adoption).toMatchObject({ state: "refused", written: [] });
      expect(adopted.data.adoption?.refusals.map(({ code }) => code)).toContain("incomplete");

      // Reading a draft as data needs no render, so the check still answers in full.
      expect(resultOf<LintValidationReport>(await client.call("trial_check", { path: DRAFT_PATH })).data.status).toBe("valid");
    });
    const cli = await runSkillsetCli("trial", "facts", "--root", root);
    expect(cli.exitCode).toBe(2);
    expect(cli.stdout).toContain("    rendered: 0 values read; 11 that could not be read\n");
    expect(cli.stdout.replaceAll(/\s+/gu, " ")).toContain("skillset: incomplete; 20 facts are listed, but some values in this workspace could not be read");
    expect(await tree(root)).toEqual(before);

    // A workspace that can't load at all is an error with a reason, and the server keeps answering.
    const empty = await contractFixture({ "notes.txt": "Not a workspace." });
    await session(empty, [], async (client) => {
      for (const tool of ["trial_facts", "trial_preview"]) {
        const failed = resultOf<unknown>(await client.call(tool, tool === "trial_facts" ? {} : { draft: DRAFT_PATH }));
        expect(failed).toMatchObject({ data: {}, exitCode: 1, kind: "diagnostics", ok: false });
        expect(failed.diagnostics[0]?.message).not.toBe("");
      }
      expect((await client.request("ping")).result).toEqual({});
    });
  }, SLOW);

  test("follows the protocol from a real client, and refuses a root that isn't a directory", async () => {
    const root = await contractFixture(WORKSPACE);
    const client = new McpTestClient(root);
    expect((await client.request("ping")).result).toEqual({});
    expect((await client.request("tools/list")).error?.code).toBe(-32_600);
    expect((await client.request("server/discover", {})).error).toEqual({ code: -32_601, message: "Method not found: server/discover" });
    expect((await client.raw("{ not json", null)).error?.code).toBe(-32_700);
    // A version from after the handshake was dropped gets the newest one this server speaks.
    const hello = await client.initialize("2026-07-28");
    expect(hello.protocolVersion).toBe("2025-11-25");
    expect(hello.instructions).toContain("a person runs the command that trial_preview returns in data.adoptCommand");
    expect((await client.request("tools/call", { name: "no_such_tool" })).error).toEqual({ code: -32_602, message: "Unknown tool: no_such_tool" });
    expect((await client.request("resources/list")).error?.code).toBe(-32_601);
    expect((await client.close()).exitCode).toBe(0);

    const missing = await runSkillsetCli("trial", "serve", "--root", join(root, "none"));
    expect(missing).toMatchObject({ exitCode: 2, stdout: "" });
    expect(missing.stderr).toContain("trial serve needs a workspace directory");
    const json = await runSkillsetCli("trial", "serve", "--json", "--root", root);
    expect(json.exitCode).toBe(2);
    expect(JSON.parse(json.stdout).diagnostics[0].message).toBe("skillset: trial serve only supports --write, and --root; received --json");
  }, SLOW);
});
