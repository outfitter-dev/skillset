import { codex } from "@skillset/legend";
import { envVars, target } from "@skillset/legend/claude";
import {
  hooks,
  readHookPayload,
  readHookPayloadWith,
} from "@skillset/legend/hooks";
import type {
  HookFieldReading,
  HookPayloadResult,
  HooksLegend,
} from "@skillset/legend/hooks";
import { hosts, readHostEnv, readHostEnvWith } from "@skillset/legend/hosts";
import type { HostReading, HostsLegend } from "@skillset/legend/hosts";
import { payloads } from "@skillset/legend/payloads";
import type { PayloadsLegend } from "@skillset/legend/payloads";
import { placements } from "@skillset/legend/placements";
import type { PlacementsLegend } from "@skillset/legend/placements";
import { providers } from "@skillset/legend/providers";
import type { ProvidersLegend } from "@skillset/legend/providers";
import {
  readSessionEnv,
  readSessionEnvWith,
  sessions,
} from "@skillset/legend/sessions";
import type {
  SessionEnvReading,
  SessionsLegend,
} from "@skillset/legend/sessions";
import { worktrees } from "@skillset/legend/worktrees";
import type { WorktreesLegend } from "@skillset/legend/worktrees";

declare const key: string;
const legend: HooksLegend = hooks;
const version: "skillset.registry.hooks@1" = legend.schemaVersion;
const nativeName: string | undefined =
  legend.events[key]?.providers.cursor.nativeName;

// @ts-expect-error A dynamic event might not exist.
void legend.events[key].providers;
// @ts-expect-error A dynamic native event might not exist.
void legend.providers.cursor.events[key].handlerTypes;
// @ts-expect-error A dynamic alias might not exist.
void legend.providers.cursor.nativeNamesByAlias[key].length;
// @ts-expect-error A dynamic evidence record might not exist.
void legend.evidence[key].basis;
// @ts-expect-error The implementation path is not exported.
export type { HooksLegend as Internal } from "@skillset/legend/dist/hooks.js";

const payloadLegend: PayloadsLegend = payloads;
const nativeFields: readonly (string | readonly string[])[] | undefined =
  payloadLegend.fields[key]?.providers.codex.nativeFields;
const sessionLegend: SessionsLegend = sessions;
const placementLegend: PlacementsLegend = placements;
const parity: "same" | "differs" | "undocumented" =
  placementLegend.providers.codex.pluginParity.trust.parity;
const location: string | undefined =
  placementLegend.providers.claude.placements[key]?.location;
void parity;
void location;
const hookField: string | undefined =
  sessionLegend.providers.claude.envVars[key]?.hookField;

// @ts-expect-error A dynamic field might not exist.
void payloadLegend.fields[key].providers;
// @ts-expect-error A dynamic environment variable might not exist.
void sessionLegend.providers.cursor.envVars[key].role;

declare const payload: unknown;
const result: HookPayloadResult = readHookPayload("claude", payload, {
  content: false,
});
const conversation: HookFieldReading | undefined = result.ok
  ? result.fields.conversationId
  : undefined;
const conversationId: string | boolean | undefined =
  conversation?.status === "read" ? conversation.value : undefined;

// @ts-expect-error A failed read has no fields.
void result.fields;
// @ts-expect-error Only a field that was read has a value.
void conversation?.value;
// @ts-expect-error The target is one the legend covers.
void readHookPayload("gemini", payload);

declare const env: Record<string, string | undefined>;
const sessionVar: SessionEnvReading | undefined = readSessionEnv(env, {
  personal: false,
}).providers.claude?.vars.CLAUDE_CODE_SESSION_ID;
const sessionValue: string | undefined =
  sessionVar?.status === "read" ? sessionVar.value : undefined;

// @ts-expect-error Only a variable that was read has a value.
void sessionVar?.value;

const hostLegend: HostsLegend = hosts;
const providersLegend: ProvidersLegend = providers;
const t3Capabilities:
  | ("agent" | "host" | "hooks" | "worktrees")[]
  | undefined = providersLegend.providers[0]?.capabilities;
const worktreesLegend: WorktreesLegend = worktrees;
const t3WorktreeSurface: string | null | undefined =
  worktreesLegend.providers.t3code?.capabilities.setup.activatingSurface;
void t3Capabilities;
void t3WorktreeSurface;
const hostReading: HostReading | undefined = readHostEnv(env).hosts[0];
const pane: string | undefined = hostReading?.fields.pane;
const paneNames: string[] | undefined = hostLegend.hosts[0]?.fields.pane;
void paneNames;
// @ts-expect-error The environment is required.
void readHostEnv();

// Each reader also takes the legend as an argument, and the shipped data fits.
void readHookPayloadWith({ hooks, payloads }, "codex", payload);
void readHookPayloadWith({ hooks: { events: {} }, payloads }, "codex", payload);
void readSessionEnvWith(sessions, env);
void readHostEnvWith(hosts, env);

const claudeTarget: "claude" = target;
const codexFidelity: string | undefined =
  codex.payloadFields[key]?.fidelity ?? codex.hookEvents[key]?.fidelity;
const handlerEnvelope: "flat" | "grouped" = codex.hooks.config.handlerEnvelope;

// @ts-expect-error A dynamic environment variable might not exist.
void envVars[key].role;
// @ts-expect-error A provider module carries its own name only.
const wrongTarget: "codex" = target;

export {
  claudeTarget,
  codexFidelity,
  handlerEnvelope,
  wrongTarget,
  conversationId,
  hookField,
  nativeFields,
  nativeName,
  pane,
  sessionValue,
  version,
};
