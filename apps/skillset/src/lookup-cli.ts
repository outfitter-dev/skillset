import {
  lookupSkillsetReference,
  type LookupReport,
  type LookupSubject,
  type LookupView,
} from "@skillset/core";
import type { TargetName } from "@skillset/core/internal/types";
import { RETIRED_RULE_KIND } from "@skillset/schema";

import { readLookupTarget } from "./cli-arg-values";
import {
  runFiniteCommand,
  type FiniteCommandWriter,
} from "./cli-finite-command";
import { CliUsageError } from "./cli-output";

export interface LookupCommandOptions {
  readonly aspects: readonly string[];
  readonly field?: string;
  readonly json: boolean;
  readonly subject?: LookupSubject;
  readonly targets: readonly TargetName[];
  readonly views: readonly LookupView[];
}

export function runLookupCommand(options: LookupCommandOptions): Promise<void> {
  return runFiniteCommand({
    execute: () =>
      lookupSkillsetReference({
        ...(options.aspects.length === 0 ? {} : { aspects: options.aspects }),
        ...(options.field === undefined ? {} : { field: options.field }),
        ...(options.subject === undefined ? {} : { subject: options.subject }),
        ...(options.targets.length === 0 ? {} : { targets: options.targets }),
        ...(options.views.length === 0 ? {} : { views: options.views }),
      }),
    exitCode: (report) => (lookupFailed(report) ? 1 : 0),
    json: (report) => ({
      command: "lookup",
      data: report,
      ...(lookupFailed(report)
        ? { diagnostics: report.diagnostics, kind: "diagnostics" }
        : {}),
    }),
    jsonOutput: options.json,
    renderHuman: printLookupReport,
  });
}

function lookupFailed(report: LookupReport): boolean {
  return report.diagnostics.some(
    (diagnostic) => diagnostic.severity === "error"
  );
}

export function readLookupSubject(value: string): LookupSubject {
  if (value === RETIRED_RULE_KIND) {
    throw new CliUsageError(`skillset: lookup subject ${RETIRED_RULE_KIND} is retired; use skillset lookup rule`);
  }
  if (
    value === "capability" ||
    value === "activation" ||
    value === "agent" ||
    value === "hooks" ||
    value === "locations" ||
    value === "plugin" ||
    value === "rule" ||
    value === "skill" ||
    value === "standards" ||
    value === "workspace"
  ) {
    return value;
  }
  throw new CliUsageError("skillset: expected lookup subject capability, activation, locations, skill, agent, rule, workspace, hooks, plugin, or standards");
}

export function addLookupTarget(targets: readonly TargetName[], target: TargetName): TargetName[] {
  return [...new Set([...targets, target])];
}

export function addLookupTargets(targets: readonly TargetName[], value: string): TargetName[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .reduce((current, item) => addLookupTarget(current, readLookupTarget(item)), [...targets]);
}

export function addLookupView(views: readonly LookupView[], view: LookupView): LookupView[] {
  return [...new Set([...views, view])];
}

export function setLookupField(current: string | undefined, value: string): string {
  if (current !== undefined) throw new CliUsageError("skillset: pass only one --field value");
  return value;
}

const writeLine = (writer: FiniteCommandWriter, line: string): void => {
  writer.stdout.write(`${line}\n`);
};

function printLookupReport(
  report: LookupReport,
  writer: FiniteCommandWriter
): void {
  if (report.subject === undefined) {
    writeLine(writer, "skillset lookup subjects");
    for (const subject of report.subjects) {
      writeLine(writer, `  ${subject.subject}: ${subject.description}`);
      writeLine(writer, `    views: ${subject.defaultViews.join(", ")}`);
    }
    writeLine(
      writer,
      "  flags: --frontmatter --fields --field <path> --values --events --compat [claude|codex|cursor...] --examples --schema --json"
    );
    writeLine(
      writer,
      `skillset: listed ${report.subjects.length} lookup subjects`
    );
    return;
  }

  writeLine(
    writer,
    `skillset lookup ${report.subject}${report.aspects.length === 0 ? "" : ` ${report.aspects.join(" ")}`}`
  );
  for (const diagnostic of report.diagnostics) {
    writeLine(
      writer,
      `  ${diagnostic.severity}: ${diagnostic.code}: ${diagnostic.message}`
    );
  }
  if (report.capabilities.length > 0) {
    for (const row of report.capabilities) {
      writeLine(writer, `  [${row.target}] ${row.capabilityId}/${row.featureId}: ${row.fidelity}`);
      if (row.semanticScope !== undefined) writeLine(writer, `    scope: ${row.semanticScope}`);
      writeLine(writer, `    source: ${row.canonical.shape}`);
      writeLine(writer, `    realization: ${row.realization.description}`);
      const destination =
        row.destination === undefined && row.providerDefault !== undefined
          ? ""
          : `destination: ${row.destination?.id ?? "no format snapshot"}; `;
      writeLine(
        writer,
        `    ${destination}support: ${row.realization.destinationSupport}`
      );
      if (row.providerDefault !== undefined && row.compilerOutput !== undefined) {
        writeLine(
          writer,
          `    provider default: ${row.providerDefault} (bundled plugin format)`
        );
        writeLine(
          writer,
          `    compiler output: ${row.compilerOutput} (shared package when rendered)`
        );
      }
      for (const limitation of row.limitations) writeLine(writer, `    limitation: ${limitation}`);
      writeLine(writer, `    evidence: ${row.evidence.map(({ id }) => id).join(", ") || "none"}`);
    }
  }
  if (report.fields.length > 0) {
    writeLine(writer, "  fields:");
    for (const field of report.fields) {
      const required = field.required ? " required" : "";
      const values =
        field.values === undefined
          ? ""
          : ` values: ${field.values.map(formatLookupValue).join(", ")}`;
      writeLine(writer, `    ${field.path}: ${field.type}${required}${values}`);
    }
  }
  if (report.events.length > 0) {
    writeLine(writer, "  events:");
    for (const event of report.events) {
      const required = event.fields
        .filter((field) => field.required)
        .map((field) => field.name);
      const suffix =
        required.length === 0 ? "" : ` required: ${required.join(", ")}`;
      const handlers =
        event.handlerTypes.length === 0
          ? ""
          : ` handlers: ${event.handlerTypes.join(", ")}`;
      const values =
        event.matcherValues.length === 0
          ? ""
          : ` values: ${event.matcherValues.join(", ")}`;
      const outputs =
        event.outputFields.length === 0
          ? ""
          : ` output: ${event.outputFields.join(", ")}`;
      const unsupportedOutputs =
        event.unsupportedOutputFields.length === 0
          ? ""
          : ` unsupported output: ${event.unsupportedOutputFields.join(", ")}`;
      const blocking = event.canBlock ? " blocks" : "";
      writeLine(
        writer,
        `    [${event.target}] ${event.name} matcher: ${event.matcherKind}/${event.matcherEvaluation}${values}${handlers}${suffix}${outputs}${unsupportedOutputs}${blocking}`
      );
    }
  }
  if (report.compatibility.length > 0) {
    writeLine(writer, "  compatibility:");
    for (const item of report.compatibility) {
      const reason = item.reason === undefined ? "" : ` (${item.reason})`;
      const note = item.note === undefined ? "" : ` note: ${item.note}`;
      writeLine(
        writer,
        `    [${item.target}] ${item.featureId}: ${item.status}${reason}${note}`
      );
    }
  }
  if (report.activation.length > 0) {
    writeLine(writer, "  activation:");
    for (const descriptor of report.activation) {
      writeLine(
        writer,
        `    [${descriptor.target}] ${descriptor.capability}: ${descriptor.observationFallback}`
      );
      writeLine(
        writer,
        `      evidence: ${descriptor.evidence.providerName} ${descriptor.evidence.providerVersion} (verified ${descriptor.evidence.verifiedAt})`
      );
      for (const inspector of descriptor.inspectors) {
        const surface =
          inspector.surface.kind === "unavailable"
            ? "unavailable"
            : inspector.surface.argv.join(" ");
        writeLine(
          writer,
          `      ${inspector.id}: ${inspector.effect}, ${surface}; claims ${inspector.allowedClaims.join(", ") || "none"}; forbids ${inspector.forbiddenClaims.join(", ") || "none"}`
        );
      }
      for (const reason of descriptor.reasons) {
        writeLine(
          writer,
          `      reason [${reason.stage}] ${reason.code}: ${reason.message}`
        );
      }
      for (const action of descriptor.actions) {
        writeLine(
          writer,
          `      next: ${action.label}${action.mutatesProviderState ? " (changes provider state)" : ""}`
        );
      }
    }
  }
  if (report.locations.length > 0) {
    writeLine(writer, "  locations:");
    for (const entry of report.locations) {
      writeLine(writer, `    [${entry.target}] ${entry.surface} ${formatLocationVerification(entry)}`);
      for (const fact of entry.facts) {
        if (fact.status === "unknown") {
          writeLine(writer, `      ${fact.kind}: unknown (${fact.reason})`);
          continue;
        }
        const note = fact.note === undefined ? "" : ` (${fact.note})`;
        const verification = fact.verification === undefined
          ? ""
          : ` — ${formatLocationVerification(fact.verification)}`;
        writeLine(writer, `      ${fact.kind}: ${fact.path}${note}${verification}`);
      }
      writeLine(writer, `      sources: ${entry.sources.map((source) => source.url).join(", ")}`);
    }
  }
  if (report.standards.length > 0) {
    writeLine(writer, "  standards:");
    for (const profile of report.standards) {
      writeLine(
        writer,
        `    ${profile.id}: ${profile.lifecycle} (${profile.version})`
      );
      writeLine(writer, `      ${profile.summary}`);
      for (const envelope of profile.envelopes) {
        writeLine(
          writer,
          `      ${envelope.featureId}: ${envelope.expectation} (${envelope.note})`
        );
      }
      writeLine(
        writer,
        `      evidence: ${profile.evidence.map((evidence) => `${evidence.kind} ${evidence.url} (observed ${evidence.observedAt})`).join(", ")}`
      );
    }
  }
  if (report.realizations.length > 0) {
    writeLine(writer, "  tools realization:");
    for (const row of report.realizations) {
      const direction = row.direction === undefined ? "" : ` ${row.direction}`;
      const emits = row.emits === undefined ? "" : ` emits: ${row.emits}`;
      const rendered = row.rendered ? "" : " (not rendered)";
      const diagnostic =
        row.diagnostic === undefined ? "" : ` note: ${row.diagnostic}`;
      writeLine(
        writer,
        `    [${row.target}] ${row.aspect}${direction}: ${row.tier} via ${row.surface}${rendered}${emits}${diagnostic}`
      );
    }
  }
  if (report.examples.length > 0) {
    writeLine(writer, "  examples:");
    for (const example of report.examples) {
      writeLine(writer, `    ${example.path}: ${example.description}`);
    }
  }
  if (report.schema !== undefined) {
    writeLine(writer, `  schema: ${report.schema.id} (${report.schema.title})`);
  }
  writeLine(
    writer,
    `skillset: lookup ${lookupFailed(report) ? "reported diagnostics" : "complete"}`
  );
}

function formatLocationVerification(evidence: {
  readonly providerVersion: string;
  readonly verifiedAt: string;
}): string {
  return `${evidence.providerVersion} (verified ${evidence.verifiedAt})`;
}

function formatLookupValue(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}
