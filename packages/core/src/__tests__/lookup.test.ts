import { describe, expect, it } from "bun:test";
import { getProviderHookEvidence, getProviderSchemaSnapshot } from "@skillset/provider-evidence";

import {
  listLookupFields,
  listLookupSubjects,
  listLookupViews,
  lookupSkillsetReference,
} from "@skillset/core";

describe("lookupSkillsetReference", () => {
  it("lists lookup subjects when no subject is selected", () => {
    const report = lookupSkillsetReference();

    expect(report.subject).toBeUndefined();
    expect(report.subjects.map((subject) => subject.subject)).toEqual([
      "capability",
      "activation",
      "locations",
      "skill",
      "agent",
      "rule",
      "workspace",
      "hooks",
      "plugin",
      "standards",
    ]);
    expect(report.diagnostics).toEqual([]);
  });

  it("lists standard lifecycle and pinned evidence without provider identity", () => {
    const report = lookupSkillsetReference({ subject: "standards" });

    expect(report.diagnostics).toEqual([]);
    expect(
      report.standards.map(({ id, lifecycle }) => ({ id, lifecycle }))
    ).toEqual([
      { id: "agent-instructions", lifecycle: "adopted" },
      { id: "agent-plugins-1.0", lifecycle: "adopted" },
      { id: "agent-skills", lifecycle: "adopted" },
    ]);
    expect(report.standards[1]).toMatchObject({
      envelopes: [
        { expectation: "required", featureId: "plugin-assets" },
        { expectation: "required", featureId: "plugin-manifests" },
        { expectation: "required", featureId: "plugin-mcp" },
        { expectation: "required", featureId: "plugin-readme" },
        { expectation: "required", featureId: "plugin-scripts" },
        { expectation: "required", featureId: "plugin-skills" },
        { expectation: "required", featureId: "plugin-src" },
      ],
      id: "agent-plugins-1.0",
      version: "1.0.0",
    });
    expect(report.standards[1]?.evidence).not.toHaveLength(0);
    expect(report.compatibility).toEqual([]);
  });

  it("rejects provider filters for standards lookup", () => {
    const report = lookupSkillsetReference({
      subject: "standards",
      targets: ["codex"],
    });

    expect(report.standards).toEqual([]);
    expect(report.diagnostics).toEqual([
      {
        code: "lookup/standards/target-not-applicable",
        message:
          "standards lookup is independent of provider targets; remove --compat target filters.",
        severity: "error",
      },
    ]);
  });

  it("rejects unknown profiles and non-compat standards views", () => {
    const unknown = lookupSkillsetReference({
      aspects: ["not-a-profile"],
      subject: "standards",
    });
    const wrongView = lookupSkillsetReference({
      subject: "standards",
      views: ["schema"],
    });

    expect(unknown.standards).toEqual([]);
    expect(unknown.diagnostics).toEqual([
      {
        code: "lookup/standards/aspect-not-found",
        message: "standards lookup does not define profile not-a-profile.",
        severity: "error",
      },
    ]);
    expect(wrongView.diagnostics).toEqual([
      {
        code: "lookup/standards/view-not-applicable",
        message:
          "standards lookup exposes registry compatibility facts; use --compat.",
        severity: "error",
      },
    ]);
  });

  it("derives applicable views from the owned lookup contracts", () => {
    expect(listLookupViews("activation")).toEqual(["compat"]);
    expect(listLookupViews("locations")).toEqual(["compat"]);
    expect(listLookupViews("skill")).toEqual([
      "fields",
      "frontmatter",
      "values",
      "compat",
      "examples",
      "schema",
    ]);
    expect(listLookupViews("workspace")).toEqual([
      "fields",
      "values",
      "examples",
      "schema",
    ]);
    expect(listLookupViews("hooks")).toEqual([
      "fields",
      "values",
      "events",
      "compat",
      "examples",
      "schema",
    ]);
    expect(listLookupViews("plugin")).toEqual(["compat"]);
    expect(listLookupViews("standards")).toEqual(["compat"]);
  });

  it("returns registry-backed activation facts with target and capability lenses", () => {
    const report = lookupSkillsetReference({
      aspects: ["mcp"],
      subject: "activation",
      targets: ["codex"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.compatibility).toEqual([]);
    expect(report.activation).toEqual([
      expect.objectContaining({
        capability: "mcp-server",
        evidence: expect.objectContaining({
          providerName: "Codex",
          providerVersion: "0.146.0-alpha.3.1",
        }),
        target: "codex",
      }),
    ]);
    expect(report.activation[0]?.inspectors).toEqual([
      expect.objectContaining({
        effect: "passive",
        id: "codex.mcp.list",
        surface: expect.objectContaining({
          argv: ["codex", "mcp", "list", "--json"],
        }),
      }),
    ]);
  });

  it("keeps activation lookup static and asymmetric across every provider", () => {
    const report = lookupSkillsetReference({ subject: "activation" });

    expect(new Set(report.activation.map(({ target }) => target))).toEqual(
      new Set(["claude", "codex", "cursor"])
    );
    expect(
      report.activation.flatMap(({ inspectors, target }) =>
        inspectors.map(({ effect }) => `${target}:${effect}`)
      )
    ).toEqual(
      expect.arrayContaining([
        "claude:active",
        "claude:passive",
        "codex:passive",
        "cursor:active",
        "cursor:none",
      ])
    );
  });

  it("exposes static provider-location evidence without command surfaces", () => {
    const report = lookupSkillsetReference({
      aspects: ["codex-cli"],
      subject: "locations",
      targets: ["codex"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.locations).toEqual([
      expect.objectContaining({
        providerVersion: "0.154.0",
        surface: "codex-cli",
        target: "codex",
        verifiedAt: "2026-09-11",
      }),
    ]);
    expect(JSON.stringify(report.locations)).not.toContain("argv");
    expect(JSON.stringify(report.locations)).not.toContain("executable");
  });

  it("returns explicit unknown surface facts", () => {
    const report = lookupSkillsetReference({
      aspects: ["chatgpt-web"],
      subject: "locations",
      targets: ["codex"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.locations).toHaveLength(1);
    expect(report.locations[0]?.facts.every((fact) => fact.status === "unknown")).toBe(true);
  });

  it("rejects provider and surface mismatches", () => {
    const report = lookupSkillsetReference({
      aspects: ["cursor-ide"],
      subject: "locations",
      targets: ["claude"],
    });

    expect(report.locations).toEqual([]);
    expect(report.diagnostics).toContainEqual({
      code: "lookup/locations/surface-target-mismatch",
      message:
        "locations lookup surface cursor-ide belongs to cursor, which is not in the selected targets.",
      severity: "error",
    });
  });

  it("projects surface owners from implicit and multi-provider target sets", () => {
    const implicit = lookupSkillsetReference({
      aspects: ["claude-code-cli"],
      subject: "locations",
    });
    const multiple = lookupSkillsetReference({
      aspects: ["claude-code-cli", "cursor-ide"],
      subject: "locations",
      targets: ["claude", "cursor"],
    });

    expect(implicit.diagnostics).toEqual([]);
    expect(implicit.locations.map((entry) => entry.target)).toEqual([
      "claude",
    ]);
    expect(multiple.diagnostics).toEqual([]);
    expect(multiple.locations.map((entry) => entry.target)).toEqual([
      "claude",
      "cursor",
    ]);
  });

  it("rejects unknown activation aspects without widening the result", () => {
    const report = lookupSkillsetReference({
      aspects: ["unknown"],
      subject: "activation",
    });

    expect(report.activation).toEqual([]);
    expect(report.diagnostics).toEqual([
      {
        code: "lookup/activation/aspect-not-found",
        message: "activation lookup does not define aspect unknown.",
        severity: "error",
      },
    ]);
  });

  it("rejects schema-shaped views for registry-backed activation facts", () => {
    for (const views of [["fields"], ["schema"]] as const) {
      const report = lookupSkillsetReference({
        subject: "activation",
        views,
      });

      expect(report.activation).toEqual([]);
      expect(report.diagnostics).toEqual([
        {
          code: "lookup/activation/view-not-applicable",
          message:
            "activation lookup exposes registry compatibility facts; use --compat.",
          severity: "error",
        },
      ]);
    }
  });

  it("derives subjects applicable to a partial view request", () => {
    expect(
      listLookupSubjects({ views: ["frontmatter"] }).map(
        (subject) => subject.subject
      )
    ).toEqual(["skill", "agent", "rule"]);
    expect(
      listLookupSubjects({ views: ["events"] }).map(
        (subject) => subject.subject
      )
    ).toEqual(["hooks"]);
    expect(
      listLookupSubjects({ views: ["fields"] }).map(
        (subject) => subject.subject
      )
    ).toEqual(["skill", "agent", "rule", "workspace", "hooks"]);
    expect(
      listLookupSubjects({ field: "compile.targets" }).map(
        (subject) => subject.subject
      )
    ).toEqual(["workspace"]);
    expect(
      listLookupSubjects({ field: " compile.targets " }).map(
        (subject) => subject.subject
      )
    ).toEqual(["workspace"]);
    expect(
      listLookupSubjects({ field: "does.not.exist" }).map(
        (subject) => subject.subject
      )
    ).toEqual(["skill", "agent", "rule", "workspace", "hooks"]);
    expect(
      listLookupSubjects({
        aspects: ["adaptive"],
        field: "context.env",
      }).map((subject) => subject.subject)
    ).toEqual(["hooks"]);
  });

  it("lists selectable nested field paths from the active schema contract", () => {
    const workspace = listLookupFields({ subject: "workspace" });
    expect(workspace).toContainEqual(
      expect.objectContaining({
        contractId: "workspace-config",
        path: "compile.targets",
        type: "array<enum>",
      })
    );

    const adaptiveHooks = listLookupFields({
      aspects: ["adaptive"],
      subject: "hooks",
    });
    expect(adaptiveHooks).toContainEqual(
      expect.objectContaining({
        contractId: "adaptive-hook",
        path: "context.env",
      })
    );
    expect(listLookupFields({ subject: "plugin" })).toEqual([]);
  });

  it("derives skill frontmatter fields from the shared schema contract", () => {
    const report = lookupSkillsetReference({
      subject: "skill",
      views: ["frontmatter"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.fields.map((field) => field.path)).toEqual([
      "allowed_tools",
      "bin",
      "claude",
      "codex",
      "compatibility",
      "cursor",
      "dependencies",
      "description",
      "dialect",
      "hooks",
      "implicit_invocation",
      "mcp",
      "metadata",
      "model",
      "name",
      "resources",
      "schema",
      "skillset",
      "summary",
      "supports",
      "title",
      "tools",
      "version",
    ]);
    expect(report.fields.find((field) => field.path === "resources")).toEqual(expect.objectContaining({
      contractId: "skill-frontmatter",
      required: false,
    }));
  });

  it("describes nested workspace field values without dotted concept names", () => {
    const report = lookupSkillsetReference({
      field: "compile.targets",
      subject: "workspace",
      views: ["values"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.fields).toEqual([
      expect.objectContaining({
        contractId: "workspace-config",
        path: "compile.targets",
        required: false,
        type: "array<enum>",
        values: ["claude", "codex", "cursor"],
      }),
    ]);
  });

  it("returns top-level values when values has no field selection", () => {
    const report = lookupSkillsetReference({
      subject: "workspace",
      views: ["values"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.fields.length).toBeGreaterThan(0);
    expect(report.fields).toContainEqual(
      expect.objectContaining({
        path: "compile",
      })
    );
  });

  it("returns hook event facts from provider capabilities and schema snapshots", () => {
    const snapshot = getProviderSchemaSnapshot("codex-hook-event-schemas");
    const evidence = getProviderHookEvidence("claude");
    const report = lookupSkillsetReference({
      subject: "hooks",
      targets: ["claude", "codex"],
      views: ["events"],
    });

    expect(snapshot?.summary).toMatchObject({ schemaCount: 24 });
    expect(evidence.providerRef).toBe("claude-hooks-overlay");
    expect(report.diagnostics).toEqual([]);
    expect(report.events.map((event) => `${event.target}:${event.name}`)).toEqual(expect.arrayContaining([
      "claude:PreCompact",
      "claude:PostCompact",
      "codex:PreToolUse",
    ]));
    expect(report.events.find((event) => event.target === "claude" && event.name === "PreCompact")).toEqual(expect.objectContaining({
      canBlock: true,
      handlerTypes: ["command", "http", "mcp_tool"],
      matcherEvaluation: "exact-values",
      matcherKind: "compact-trigger",
      matcherValues: ["manual", "auto"],
      outputFields: expect.arrayContaining(["continue", "stopReason"]),
      providerRef: "claude-hooks-overlay",
      target: "claude",
    }));
    expect(report.events.find((event) => event.target === "codex" && event.name === "PreToolUse")).toEqual(expect.objectContaining({
      canBlock: true,
      handlerTypes: ["command", "mcp_tool"],
      matcherEvaluation: "provider-native",
      matcherKind: "tool",
      matcherValues: [],
      providerRef: "codex-hook-event-schemas",
      outputFields: ["decision", "hookSpecificOutput", "reason", "systemMessage"],
      rawOutputFields: expect.arrayContaining(["continue", "decision", "hookSpecificOutput", "stopReason", "suppressOutput"]),
      target: "codex",
      unsupportedOutputFields: ["continue", "stopReason", "suppressOutput"],
      fields: expect.arrayContaining([
        { name: "cwd", required: true },
        { name: "tool_name", required: true },
      ]),
    }));
    expect(report.events.find((event) => event.target === "codex" && event.name === "PreCompact")).toEqual(expect.objectContaining({
      matcherEvaluation: "exact-values",
      matcherKind: "compact-trigger",
      matcherValues: ["manual", "auto"],
      target: "codex",
    }));
  });

  it("selects adaptive hook contract and compatibility through a hook aspect", () => {
    const report = lookupSkillsetReference({
      aspects: ["adaptive"],
      subject: "hooks",
      targets: ["codex"],
      views: ["fields", "examples", "compat"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.fields.map((field) => `${field.contractId}:${field.path}`)).toEqual([
      "adaptive-hook:claude",
      "adaptive-hook:codex",
      "adaptive-hook:context",
      "adaptive-hook:cursor",
      "adaptive-hook:description",
      "adaptive-hook:events",
      "adaptive-hook:match",
      "adaptive-hook:name",
      "adaptive-hook:providers",
      "adaptive-hook:run",
      "adaptive-hook:status",
    ]);
    expect(report.examples.map((example) => example.contractId)).toEqual(["adaptive-hook"]);
    expect(report.compatibility).toEqual([
      expect.objectContaining({
        featureId: "adaptive-hooks",
        target: "codex",
      }),
    ]);

    expect(lookupSkillsetReference({
      aspects: ["attachments"],
      subject: "hooks",
      targets: ["claude"],
      views: ["compat"],
    }).compatibility.map((item) => item.featureId)).toEqual(["adaptive-hooks"]);
  });

  it("reports runtime context compatibility through toolkit hook aspects", () => {
    const report = lookupSkillsetReference({
      aspects: ["toolkit"],
      field: "context.env",
      subject: "hooks",
      targets: ["claude", "codex", "cursor"],
      views: ["fields", "values", "compat"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.fields).toEqual([
      expect.objectContaining({
        contractId: "adaptive-hook",
        path: "context.env",
        type: "array<enum>",
        values: ["hook.event", "provider", "session.id"],
      }),
    ]);
    expect(report.compatibility).toEqual([
      expect.objectContaining({
        featureId: "runtime-context",
        note: expect.stringContaining("raw Claude environment remains available"),
        status: "transformed",
        target: "claude",
      }),
      expect.objectContaining({
        featureId: "runtime-context",
        note: expect.stringContaining("raw Codex environment remains available"),
        status: "transformed",
        target: "codex",
      }),
      expect.objectContaining({
        featureId: "runtime-context",
        note: expect.stringContaining("raw Cursor environment remains available"),
        status: "transformed",
        target: "cursor",
      }),
    ]);

    expect(lookupSkillsetReference({
      aspects: ["context", "runtime"],
      subject: "hooks",
      targets: ["codex"],
      views: ["compat"],
    }).compatibility.map((item) => item.featureId)).toEqual(["runtime-context"]);
  });

  it("derives plugin aspect compatibility from the feature registry", () => {
    const report = lookupSkillsetReference({
      aspects: ["bin"],
      subject: "plugin",
      targets: ["codex"],
      views: ["compat"],
    });

    expect(report.diagnostics).toEqual([]);
    expect(report.compatibility).toEqual([
      expect.objectContaining({
        featureId: "plugin-bin",
        featureTitle: "Plugin Bin",
        status: "unsupported",
        target: "codex",
      }),
    ]);
    expect(report.compatibility[0]?.reason).toContain("Codex plugins");
  });

  it("represents invalid view combinations as structured diagnostics", () => {
    const workspace = lookupSkillsetReference({
      subject: "workspace",
      views: ["frontmatter"],
    });
    const skill = lookupSkillsetReference({
      subject: "skill",
      views: ["events"],
    });

    expect(workspace.diagnostics).toContainEqual({
      code: "lookup/frontmatter/not-applicable",
      message: "Workspace configuration uses fields; use --fields or --field instead of --frontmatter.",
      severity: "error",
    });
    expect(skill.diagnostics).toContainEqual({
      code: "lookup/events/not-applicable",
      message: "skill lookup does not have hook events; use subject hooks for --events.",
      severity: "error",
    });
  });
});


describe("capability lookup", () => {
  it("resolves native aliases and selected providers through existing authorities", () => {
    const report = lookupSkillsetReference({ subject: "capability", aspects: ["developer_instructions"], targets: ["codex"] });
    expect(report.diagnostics).toEqual([]);
    expect(report.capabilities).toHaveLength(1);
    expect(report.capabilities[0]).toMatchObject({ capabilityId: "project-agents", featureId: "project-agents", target: "codex", destination: { id: "codex-subagent" }, canonical: { contracts: ["agent-frontmatter"] } });
    expect(report.capabilities[0]?.evidence.length).toBeGreaterThan(0);
  });
  it("keeps unavailable destination rows visible without inventing semantic proof", () => {
    const report = lookupSkillsetReference({ subject: "capability", aspects: ["plugin-agents"], targets: ["codex"] });
    expect(report.capabilities[0]).toMatchObject({ realization: { destinationSupport: "unsupported" }, fidelity: "unavailable" });
    expect(report.capabilities[0]?.limitations.join(" ")).toContain("plugin agents");
  });
  it("rejects unknown aliases and unsupported views", () => {
    expect(lookupSkillsetReference({ subject: "capability", aspects: ["not-a-capability"] }).diagnostics[0]?.code).toBe("lookup/capability/not-found");
    expect(lookupSkillsetReference({ subject: "capability", views: ["fields"] }).diagnostics[0]?.code).toBe("lookup/capability/view-not-applicable");
  });
});
