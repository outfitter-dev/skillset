import { hooks } from "@skillset/legend/hooks";
import type { HooksLegend } from "@skillset/legend/hooks";
import { payloads } from "@skillset/legend/payloads";
import type { PayloadsLegend } from "@skillset/legend/payloads";
import { sessions } from "@skillset/legend/sessions";
import type { SessionsLegend } from "@skillset/legend/sessions";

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
const nativeFields: string[] | undefined =
  payloadLegend.fields[key]?.providers.codex.nativeFields;
const sessionLegend: SessionsLegend = sessions;
const hookField: string | undefined =
  sessionLegend.providers.claude.envVars[key]?.hookField;

// @ts-expect-error A dynamic field might not exist.
void payloadLegend.fields[key].providers;
// @ts-expect-error A dynamic environment variable might not exist.
void sessionLegend.providers.cursor.envVars[key].role;

export { hookField, nativeFields, nativeName, version };
