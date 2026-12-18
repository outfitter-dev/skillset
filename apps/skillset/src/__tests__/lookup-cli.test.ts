import { expect, test } from "bun:test";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

test("SET-347: lookup preserves finite human and JSON success and failure parity", async () => {
  const successHuman = await runSkillsetCli(
    "lookup",
    "workspace",
    "--field",
    "compile.targets",
    "--values"
  );
  const successJson = await runSkillsetCli(
    "lookup",
    "workspace",
    "--field",
    "compile.targets",
    "--values",
    "--json"
  );
  const failureHuman = await runSkillsetCli(
    "lookup",
    "workspace",
    "--field",
    "no.such.field"
  );
  const failureJson = await runSkillsetCli(
    "lookup",
    "workspace",
    "--field",
    "no.such.field",
    "--json"
  );

  expect(successHuman).toEqual({
    exitCode: 0,
    stderr: "",
    stdout:
      "skillset lookup workspace\n  fields:\n    compile.targets: array<enum> values: claude, codex, cursor\nskillset: lookup complete\n",
  });
  expect(failureHuman).toEqual({
    exitCode: 1,
    stderr: "",
    stdout:
      "skillset lookup workspace\n  error: lookup/field/not-found: workspace-config does not define field no.such.field.\nskillset: lookup reported diagnostics\n",
  });

  expect(readFiniteResult(successJson)).toMatchObject({
    command: "lookup",
    data: {
      diagnostics: [],
      fields: [
        { path: "compile.targets", values: ["claude", "codex", "cursor"] },
      ],
      subject: "workspace",
    },
    diagnostics: [],
    exitCode: 0,
    kind: "data",
    ok: true,
  });
  expect(readFiniteResult(failureJson)).toMatchObject({
    command: "lookup",
    data: {
      diagnostics: [
        {
          code: "lookup/field/not-found",
          severity: "error",
        },
      ],
      fields: [],
      subject: "workspace",
    },
    diagnostics: [
      {
        code: "lookup/field/not-found",
        severity: "error",
      },
    ],
    exitCode: 1,
    kind: "diagnostics",
    ok: false,
  });
});

test("SET-347: lookup features preserves finite human and JSON success and sparse failure parity", async () => {
  const successHuman = await runSkillsetCli("lookup", "features", "plugin-bin");
  const successJson = await runSkillsetCli(
    "lookup",
    "features",
    "plugin-bin",
    "--json"
  );
  const failureHuman = await runSkillsetCli(
    "lookup",
    "features",
    "no-such-feature"
  );
  const failureJson = await runSkillsetCli(
    "lookup",
    "features",
    "no-such-feature",
    "--json"
  );

  expect(successHuman).toEqual({
    exitCode: 0,
    stderr: "",
    stdout:
      "feature plugin-bin: Plugin Bin\n  status: implemented\n  claude: pass_through\n  codex: unsupported (Codex plugins do not expose a documented plugin-local bin contract.)\n  cursor: unsupported (Cursor plugins do not expose a documented plugin-local bin contract.)\n  docs: docs/reference/features/executables.md, docs/reference/features/feature-source-pointers.md\nskillset: listed 1 feature\n",
  });
  expect(failureHuman).toEqual({
    exitCode: 1,
    stderr: "",
    stdout: "skillset: feature no-such-feature not found\n",
  });

  expect(readFiniteResult(successJson)).toMatchObject({
    command: "lookup features",
    data: { features: [{ id: "plugin-bin", title: "Plugin Bin" }] },
    diagnostics: [],
    exitCode: 0,
    kind: "data",
    ok: true,
  });
  expect(readFiniteResult(failureJson)).toEqual(
    expect.objectContaining({
      command: "lookup features",
      data: { features: [] },
      diagnostics: [],
      exitCode: 1,
      kind: "data",
      ok: false,
    })
  );
});

test("SET-220: lookup without a subject lists static reference subjects", async () => {
  const result = await runSkillsetCli("lookup");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("skillset lookup subjects");
  expect(result.stdout).toContain("skill: Adaptive skill source frontmatter");
  expect(result.stdout).toContain("standards: Agent standards profiles");
  expect(result.stdout).toContain("--frontmatter --fields --field <path>");
});

test("SET-406: lookup standards distinguishes adopted profiles from targets", async () => {
  const text = await runSkillsetCli("lookup", "standards");
  const json = await runSkillsetCli("lookup", "standards", "--json");
  const invalid = await runSkillsetCli(
    "lookup",
    "standards",
    "--compat",
    "codex",
    "--json"
  );
  const unknown = await runSkillsetCli(
    "lookup",
    "standards",
    "not-a-profile",
    "--json"
  );
  const wrongView = await runSkillsetCli(
    "lookup",
    "standards",
    "--schema",
    "--json"
  );

  expect(text.exitCode).toBe(0);
  expect(text.stdout).toContain("agent-skills: adopted (unversioned)");
  expect(text.stdout).toContain("standalone-skills: required");
  expect(text.stdout).toContain("evidence: specification https://");
  expect(json.exitCode).toBe(0);
  expect(readResultData(json.stdout)).toMatchObject({
    compatibility: [],
    standards: [
      { id: "agent-instructions", lifecycle: "adopted" },
      { id: "agent-plugins-1.0", lifecycle: "adopted" },
      { id: "agent-skills", lifecycle: "adopted" },
    ],
    subject: "standards",
    targets: [],
  });
  expect(invalid.exitCode).toBe(1);
  expect(readResultData(invalid.stdout)).toMatchObject({
    diagnostics: [
      { code: "lookup/standards/target-not-applicable", severity: "error" },
    ],
    standards: [],
  });
  expect(unknown.exitCode).toBe(1);
  expect(readResultData(unknown.stdout)).toMatchObject({
    diagnostics: [
      { code: "lookup/standards/aspect-not-found", severity: "error" },
    ],
    standards: [],
  });
  expect(wrongView.exitCode).toBe(1);
  expect(readResultData(wrongView.stdout)).toMatchObject({
    diagnostics: [
      { code: "lookup/standards/view-not-applicable", severity: "error" },
    ],
    standards: [],
  });
});

test("SET-392: lookup activation exposes registry-backed provider facts", async () => {
  const text = await runSkillsetCli("lookup", "activation", "mcp", "--compat", "codex");
  const json = await runSkillsetCli(
    "lookup",
    "activation",
    "plugin",
    "--compat",
    "claude,cursor",
    "--json"
  );

  expect(text.exitCode).toBe(0);
  expect(text.stdout).toContain("[codex] mcp-server: unverified");
  expect(text.stdout).toContain("codex.mcp.list: passive, codex mcp list --json");
  expect(text.stdout).toContain("claims discoverable");
  expect(text.stdout).toContain("forbids authenticated");
  expect(text.stdout).toContain(
    "reason [discoverable] codex.mcp.not-discoverable"
  );

  expect(json.exitCode).toBe(0);
  const report = readResultData(json.stdout) as {
    readonly activation: readonly {
      readonly capability: string;
      readonly evidence: { readonly providerVersion: string };
      readonly target: string;
    }[];
    readonly compatibility: readonly unknown[];
    readonly targets: readonly string[];
  };
  expect(report.activation.map((descriptor) => [descriptor.target, descriptor.capability])).toEqual([
    ["claude", "plugin-dependency"],
    ["cursor", "plugin-dependency"],
  ]);
  expect(report.activation[0]?.evidence.providerVersion).toBe("2.1.219");
  expect(report.compatibility).toEqual([]);
  expect(report.targets).toEqual(["claude", "cursor"]);
});

test("SET-524: lookup locations exposes versioned static paths and unknowns", async () => {
  const known = await runSkillsetCli("lookup", "locations", "claude-code-cli", "--compat", "claude");
  const unknown = await runSkillsetCli("lookup", "locations", "chatgpt-web", "--compat", "codex", "--json");

  expect(known.exitCode).toBe(0);
  expect(known.stdout).toContain("[claude] claude-code-cli 2.1.269 (verified 2026-09-11)");
  expect(known.stdout).toContain("plugin-storage: ~/.claude/plugins/cache/<marketplace>/<plugin>/<version>");
  expect(known.stdout).toContain("runtime-hook: <project>/.claude/settings.json (Shared project SessionStart");
  expect(known.stdout).toContain("runtime-hook: <project>/.claude/settings.local.json (Local");
  expect(known.stdout).toContain("runtime-hook: ~/.claude/settings.json (User");
  const hooks = known.stdout.split("\n").filter((line) => line.includes("runtime-hook:"));
  expect(hooks).toHaveLength(3);
  for (const hook of hooks) {
    expect(hook).toContain("2.1.346 (verified 2026-12-12)");
  }
  expect(known.stdout).not.toContain("argv");

  expect(unknown.exitCode).toBe(0);
  const report = readResultData(unknown.stdout) as {
    readonly locations: readonly {
      readonly facts: readonly { readonly status: string }[];
      readonly surface: string;
    }[];
  };
  expect(report.locations).toHaveLength(1);
  expect(report.locations[0]?.surface).toBe("chatgpt-web");
  expect(report.locations[0]?.facts.every((fact) => fact.status === "unknown")).toBe(true);
});

test("SET-524: lookup locations rejects a mismatched provider and surface", async () => {
  const result = await runSkillsetCli(
    "lookup",
    "locations",
    "claude-code-cli",
    "--compat",
    "codex",
    "--json"
  );

  expect(result.exitCode).toBe(1);
  const report = readResultData(result.stdout) as {
    readonly diagnostics: readonly { readonly code: string }[];
    readonly locations: readonly unknown[];
  };
  expect(report.locations).toEqual([]);
  expect(report.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "lookup/locations/surface-target-mismatch",
    })
  );
});

test("SET-524: lookup locations projects valid implicit and multi-provider owners", async () => {
  const implicit = await runSkillsetCli(
    "lookup",
    "locations",
    "claude-code-cli",
    "--json"
  );
  const multiple = await runSkillsetCli(
    "lookup",
    "locations",
    "claude-code-cli",
    "cursor-ide",
    "--compat",
    "claude,cursor",
    "--json"
  );

  expect(implicit.exitCode).toBe(0);
  expect(multiple.exitCode).toBe(0);
  for (const result of [implicit, multiple]) {
    expect(readResultData(result.stdout)).toMatchObject({ diagnostics: [] });
  }
  expect(
    (
      readResultData(implicit.stdout) as {
        readonly locations: readonly { readonly target: string }[];
      }
    ).locations.map((entry) => entry.target)
  ).toEqual(["claude"]);
  expect(
    (
      readResultData(multiple.stdout) as {
        readonly locations: readonly { readonly target: string }[];
      }
    ).locations.map((entry) => entry.target)
  ).toEqual(["claude", "cursor"]);
});

test("SET-392: lookup activation rejects unknown aspects without widening", async () => {
  const result = await runSkillsetCli("lookup", "activation", "unknown", "--json");

  expect(result.exitCode).toBe(1);
  expect(readResultData(result.stdout)).toMatchObject({
    activation: [],
    diagnostics: [
      {
        code: "lookup/activation/aspect-not-found",
        severity: "error",
      },
    ],
  });
});

test("SET-220: lookup skill frontmatter renders schema-backed fields", async () => {
  const text = await runSkillsetCli("lookup", "skill", "--frontmatter");
  const json = await runSkillsetCli("lookup", "skill", "--frontmatter", "--json");

  expect(text.exitCode).toBe(0);
  expect(text.stdout).toContain("skillset lookup skill");
  expect(text.stdout).toContain("description: string");
  expect(text.stdout).toContain("resources:");

  expect(json.exitCode).toBe(0);
  const report = readResultData(json.stdout) as {
    readonly fields: readonly { readonly contractId: string; readonly path: string }[];
  };
  expect(report.fields.map((field) => `${field.contractId}:${field.path}`)).toContain("skill-frontmatter:resources");
});

test("SET-220: lookup workspace nested field values", async () => {
  const result = await runSkillsetCli("lookup", "workspace", "--field", "compile.targets", "--values", "--json");

  expect(result.exitCode).toBe(0);
  const report = readResultData(result.stdout) as {
    readonly fields: readonly { readonly path: string; readonly values?: readonly string[] }[];
  };
  expect(report.fields).toEqual([
    expect.objectContaining({
      path: "compile.targets",
      values: ["claude", "codex", "cursor"],
    }),
  ]);
});

test("SET-220: lookup hooks events and Codex compatibility", async () => {
  const result = await runSkillsetCli("lookup", "hooks", "--events", "--compat", "codex");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("[codex] PreToolUse matcher: tool/provider-native handlers: command");
  expect(result.stdout).toContain("required: cwd");
  expect(result.stdout).toContain("output: decision, hookSpecificOutput, reason, systemMessage unsupported output: continue, stopReason, suppressOutput");
  expect(result.stdout).toContain("[codex] PreCompact matcher: compact-trigger/exact-values values: manual, auto");
  expect(result.stdout).toContain("[codex] plugin-hooks: pass_through");
  expect(result.stdout).toContain("[codex] adaptive-hooks:");
});

test("SET-130: lookup skill tools exposes the realization matrix", async () => {
  const text = await runSkillsetCli("lookup", "skill", "tools", "--compat", "claude,codex,cursor");
  const json = await runSkillsetCli("lookup", "skill", "tools", "--compat", "claude,codex,cursor", "--json");

  expect(text.exitCode).toBe(0);
  expect(text.stdout).toContain("tools realization:");
  expect(text.stdout).toContain("[claude] read grant: transformed via skill-frontmatter emits: allowed-tools: Read");
  expect(text.stdout).toContain("[codex] write constrain: settings-required via agent-definition (not rendered)");
  expect(text.stdout).toContain("[cursor] mcp: unsupported via none (not rendered)");
  expect(text.stdout).toContain("[claude] mcp grant: unsupported via none (not rendered)");
  expect(text.stdout).toContain("global false only; per-server maps are rejected");

  expect(json.exitCode).toBe(0);
  const report = readResultData(json.stdout) as {
    readonly compatibility: readonly { readonly featureId: string; readonly status: string; readonly target: string }[];
    readonly realizations: readonly {
      readonly aspect: string;
      readonly direction?: string;
      readonly emits?: string;
      readonly rendered: boolean;
      readonly surface: string;
      readonly target: string;
      readonly tier: string;
    }[];
  };
  expect(report.compatibility.map((item) => `${item.target}:${item.status}`)).toEqual([
    "claude:transformed",
    "codex:metadata_only",
    "cursor:metadata_only",
  ]);

  const rendered = report.realizations.filter((row) => row.rendered);
  for (const target of ["claude", "codex", "cursor"]) {
    const aspects = new Set(rendered.filter((row) => row.target === target).map((row) => row.aspect));
    expect([...aspects].sort()).toEqual(["mcp", "read", "search", "shell", "write"]);
  }
  expect(
    report.realizations.some(
      (row) => row.target === "cursor" && row.aspect === "write" && row.tier === "settings-required"
    )
  ).toBe(true);
  expect(
    rendered
      .filter((row) => row.target === "codex")
      .every((row) => row.tier === "metadata-only" && row.surface === "metadata")
  ).toBe(true);
});

test("SET-220: lookup hooks adaptive lens shows adaptive hook fields", async () => {
  const result = await runSkillsetCli("lookup", "hooks", "adaptive", "--fields", "--schema", "--examples", "--compat", "codex", "--json");

  expect(result.exitCode).toBe(0);
  const report = readResultData(result.stdout) as {
    readonly compatibility: readonly { readonly featureId: string }[];
    readonly examples: readonly { readonly contractId: string }[];
    readonly fields: readonly { readonly contractId: string; readonly path: string }[];
    readonly schema?: { readonly id: string };
  };
  expect(report.schema?.id).toBe("adaptive-hook");
  expect(report.fields.map((field) => `${field.contractId}:${field.path}`)).toContain("adaptive-hook:run");
  expect(report.examples.map((example) => example.contractId)).toEqual(["adaptive-hook"]);
  expect(report.compatibility.map((item) => item.featureId)).toEqual(["adaptive-hooks"]);
});

test("SET-232: lookup hooks toolkit lens reports runtime context support", async () => {
  const result = await runSkillsetCli("lookup", "hooks", "toolkit", "--field", "context.env", "--values", "--compat", "cursor", "--json");

  expect(result.exitCode).toBe(0);
  const report = readResultData(result.stdout) as {
    readonly compatibility: readonly { readonly featureId: string; readonly note?: string; readonly status: string; readonly target: string }[];
    readonly fields: readonly { readonly path: string; readonly values?: readonly string[] }[];
  };
  expect(report.fields).toEqual([
    expect.objectContaining({
      path: "context.env",
      values: ["hook.event", "provider", "session.id"],
    }),
  ]);
  expect(report.compatibility).toEqual([
    expect.objectContaining({
      featureId: "runtime-context",
      note: expect.stringContaining("raw Cursor environment remains available"),
      status: "transformed",
      target: "cursor",
    }),
  ]);
});

test("SET-220: lookup plugin bin compatibility reports Codex unsupported reason", async () => {
  const result = await runSkillsetCli("lookup", "plugin", "bin", "--compat", "codex", "--json");

  expect(result.exitCode).toBe(0);
  const report = readResultData(result.stdout) as {
    readonly compatibility: readonly { readonly featureId: string; readonly reason?: string; readonly status: string; readonly target: string }[];
  };
  expect(report.compatibility).toEqual([
    expect.objectContaining({
      featureId: "plugin-bin",
      status: "unsupported",
      target: "codex",
    }),
  ]);
  expect(report.compatibility[0]?.reason).toContain("Codex plugins");
});

test("SET-220: lookup compatibility values filter non-compat views", async () => {
  const result = await runSkillsetCli("lookup", "hooks", "--events", "--compat", "cursor", "--json");

  expect(result.exitCode).toBe(0);
  const report = readResultData(result.stdout) as {
    readonly diagnostics: readonly { readonly code: string; readonly severity: string }[];
    readonly events: readonly { readonly handlerTypes: readonly string[]; readonly matcherEvaluation: string; readonly matcherKind: string; readonly matcherValues: readonly string[]; readonly name: string; readonly providerRef: string; readonly target: string }[];
    readonly targets: readonly string[];
  };
  expect(report.targets).toEqual(["cursor"]);
  expect(report.diagnostics).toEqual([]);
  expect(report.events).toContainEqual(expect.objectContaining({
    handlerTypes: ["command", "prompt"],
    matcherEvaluation: "provider-native",
    matcherKind: "session-source",
    matcherValues: [],
    name: "SessionStart",
    providerRef: "cursor-hooks-docs",
    runtimeNotes: expect.arrayContaining(["matcher-values-provider-native"]),
    target: "cursor",
  }));
});

test("lookup hooks reports Claude's native Notification payload fields", async () => {
  const result = await runSkillsetCli("lookup", "hooks", "--events", "--compat", "claude", "--json");

  expect(result.exitCode).toBe(0);
  const report = readResultData(result.stdout) as {
    readonly events: readonly {
      readonly name: string;
      readonly fields: readonly { readonly name: string }[];
    }[];
  };
  const notification = report.events.find((event) => event.name === "Notification");
  expect(notification).toMatchObject({
    matcherEvaluation: "exact-values",
    matcherValues: [
      "permission_prompt", "idle_prompt", "auth_success", "auth_storage_failure",
      "elicitation_dialog", "elicitation_url_dialog", "elicitation_complete", "elicitation_response",
      "agent_needs_input", "agent_completed", "quota_auto_resume_fired", "quota_auto_resume_stale",
      "quota_auto_resume_disabled", "plugin_notification",
    ],
  });
  const fields = notification?.fields.map((field) => field.name);
  expect(fields).toContain("notification_type");
  expect(fields).toContain("message");
  expect(fields).not.toContain("type");
});

test("SET-285: lookup provider flag aliases are retired", async () => {
  for (const flag of ["--claude", "--codex", "--cursor"] as const) {
    const result = await runSkillsetCli("lookup", "hooks", flag, "--json");
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      diagnostics: [{ message: expect.stringContaining(`unknown option ${flag}`) }],
      exitCode: 2,
      ok: false,
    });
  }
});

test("SET-220: lookup invalid combinations and targets produce helpful diagnostics", async () => {
  const invalidView = await runSkillsetCli("lookup", "workspace", "--frontmatter", "--json");
  const cursorTarget = await runSkillsetCli("lookup", "hooks", "--compat", "cursor", "--json");
  const invalidTarget = await runSkillsetCli("lookup", "hooks", "--compat", "unknown");

  expect(invalidView.exitCode).toBe(1);
  expect(JSON.parse(invalidView.stdout)).toMatchObject({
    diagnostics: [{ code: "lookup/frontmatter/not-applicable", severity: "error" }],
    kind: "diagnostics",
    ok: false,
  });
  const report = readResultData(invalidView.stdout) as {
    readonly diagnostics: readonly { readonly code: string; readonly message: string; readonly severity: string }[];
  };
  expect(report.diagnostics).toContainEqual({
    code: "lookup/frontmatter/not-applicable",
    message: "Workspace configuration uses fields; use --fields or --field instead of --frontmatter.",
    severity: "error",
  });

  expect(cursorTarget.exitCode).toBe(0);
  expect((readResultData(cursorTarget.stdout) as { readonly targets: readonly string[] }).targets).toEqual(["cursor"]);
  expect(invalidTarget.exitCode).toBe(2);
  expect(invalidTarget.stderr).toContain("unknown lookup compatibility target unknown");
});

test("SET-283: lookup features rejects unrelated lookup filters", async () => {
  for (const flags of [
    ["--fields"],
    ["plugin-bin", "--name", "demo"],
    ["plugin-bin", "--dry-run"],
    ["plugin-bin", "--source", ".skillset"],
    ["plugin-bin", "--from", "claude"],
  ]) {
    const result = await runSkillsetCli("lookup", "features", ...flags, "--json");

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout) as {
      diagnostics: Array<{ message: string }>;
      exitCode: number;
      ok: boolean;
    };
    expect(parsed).toMatchObject({
      exitCode: 2,
      ok: false,
    });
    expect(parsed.diagnostics[0]?.message).toMatch(/expected lookup features to use only|unknown option/u);
  }
});

test("SET-283: status rejects flags outside activation, root, and JSON", async () => {
  for (const flags of [["--kind", "skill"], ["--from", "claude"], ["--name", "demo"]]) {
    const result = await runSkillsetCli("status", ...flags, "--json");

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      diagnostics: [
        {
          message:
            "skillset: status only supports --activation, --root, and --json",
        },
      ],
      exitCode: 2,
      ok: false,
    });
  }
});

async function runSkillsetCli(...args: readonly string[]): Promise<{
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}> {
  const proc = Bun.spawn({
    cmd: [...skillsetCliArgv(), ...args],
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stderr, stdout };
}

function readResultData(stdout: string): unknown {
  return (JSON.parse(stdout) as { readonly data: unknown }).data;
}

function readFiniteResult(
  result: Awaited<ReturnType<typeof runSkillsetCli>>
): Readonly<Record<string, unknown>> {
  expect(result.stderr).toBe("");
  expect(result.stdout.endsWith("\n")).toBe(true);
  expect(result.stdout.trim().split("\n")).toHaveLength(1);
  const parsed = JSON.parse(result.stdout) as Readonly<
    Record<string, unknown>
  > & {
    readonly exitCode: number;
  };
  expect(parsed.exitCode).toBe(result.exitCode);
  return parsed;
}


test("SET-890: capability lookup distinguishes native defaults and shared package output", async () => {
  const args = ["lookup", "capability", "plugin-manifests", "--compat", "codex"];
  const human = await runSkillsetCli(...args);
  expect(human.exitCode).toBe(0);
  expect(human.stdout).toContain("provider default: ./.codex-plugin/plugin.json");
  expect(human.stdout).not.toContain("no format snapshot");
  expect(human.stdout).toContain("legacy Codex plugin format");
  expect(human.stdout).toContain("compiler output: ./plugin.json");
  const cursor = await runSkillsetCli("lookup", "capability", "mcp", "--compat", "cursor", "--json");
  expect(readFiniteResult(cursor)).toMatchObject({
    command: "lookup",
    data: {
      capabilities: [{
        compilerOutput: "./.cursor-plugin/mcp.json",
        providerDefault: "./mcp.json",
        target: "cursor",
      }],
    },
    ok: true,
  });
});

test("SET-447: capability aliases compare selected providers in human and JSON output", async () => {
  const args = ["lookup", "capability", "developer_instructions", "--compat", "codex"];
  const human = await runSkillsetCli(...args);
  const json = readFiniteResult(await runSkillsetCli(...args, "--json"));
  expect(human.exitCode).toBe(0);
  expect(human.stdout).toContain("[codex] project-agents/project-agents: partial");
  expect(human.stdout).toContain("source: .skillset/subagents/*.md");
  expect(human.stdout).toContain("destination: codex-subagent");
  expect(json).toMatchObject({ command: "lookup", ok: true, data: { capabilities: [{ capabilityId: "project-agents", target: "codex", fidelity: "partial" }] } });
  const missing = await runSkillsetCli("lookup", "capability", "missing-native-alias", "--json");
  expect(missing.exitCode).toBe(1);
  expect(readFiniteResult(missing)).toMatchObject({ diagnostics: [{ code: "lookup/capability/not-found" }] });
});
