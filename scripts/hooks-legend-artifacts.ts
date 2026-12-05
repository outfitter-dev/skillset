import Ajv2020 from "ajv/dist/2020";

import { buildHooksLegend, type HooksLegend } from "../packages/core/src/hooks-legend";
import { hooksLegendSchema } from "../packages/schema/src";

const LEGEND_DIR = "docs/reference/legend/v1";
const PROVIDER_DOCUMENTATION_HOSTS = new Set([
  "code.claude.com", "cursor.com", "developers.openai.com", "json.schemastore.org",
]);
const PINNED_BLOB = /^\/[^/]+\/[^/]+\/[a-f0-9]{40}\/.+/u;
const PINNED_GITHUB_BLOB = /^\/[^/]+\/[^/]+\/blob\/[a-f0-9]{40}\/.+/u;

function assertPublicSource(value: string, immutable = false): void {
  const url = new URL(value);
  const pinned = (url.hostname === "raw.githubusercontent.com" && PINNED_BLOB.test(url.pathname))
    || (url.hostname === "github.com" && PINNED_GITHUB_BLOB.test(url.pathname));
  if (url.protocol !== "https:" || url.username || url.password || url.port
    || (!pinned && (immutable || !PROVIDER_DOCUMENTATION_HOSTS.has(url.hostname)))) {
    throw new Error(`Hooks legend evidence has a non-public or unpinned URL: ${value}`);
  }
}

export function assertHooksLegendIntegrity(legend: HooksLegend): void {
  function requireEvidence(target: HooksLegend["targets"][number], refs: readonly string[]): void {
    for (const id of refs) {
      if (!Object.hasOwn(legend.evidence, id) || legend.evidence[id]?.target !== target) {
        throw new Error(`Hooks legend has an invalid evidence reference: ${target}/${id}`);
      }
    }
  }

  for (const { urls } of Object.values(legend.evidence)) {
    for (const url of urls) assertPublicSource(url);
  }
  for (const target of legend.targets) {
    const provider = legend.providers[target];
    requireEvidence(target, provider.evidenceIds);
    for (const { source } of provider.outputLimits) assertPublicSource(source);
    for (const [id, event] of Object.entries(legend.events)) {
      const relationship = event.providers[target];
      const { nativeName, fidelity } = relationship;
      requireEvidence(target, relationship.evidenceIds);
      if (nativeName === undefined) {
        if (fidelity !== "unknown" && fidelity !== "unavailable") {
          throw new Error(`Hooks legend is missing a native name: ${target}/${id}`);
        }
      } else if (!provider.events[nativeName]?.skillsetEventIds.includes(id)) {
        throw new Error(`Hooks legend is missing a reverse lookup: ${target}/${nativeName}/${id}`);
      }
    }

    for (const [name, event] of Object.entries(provider.events)) {
      requireEvidence(target, event.evidenceIds);
      for (const id of event.skillsetEventIds) {
        if (legend.events[id]?.providers[target].nativeName !== name) {
          throw new Error(`Hooks legend is missing a forward lookup: ${target}/${id}/${name}`);
        }
      }
      for (const alias of event.sourceAliases) {
        if (!provider.nativeNamesByAlias[alias]?.includes(name)) {
          throw new Error(`Hooks legend is missing an alias: ${target}/${alias}/${name}`);
        }
      }
      for (const payload of [event.input, event.output.contract]) {
        if (payload.coverage !== "field-inventory" || payload.schemaRef === undefined) continue;
        const { url } = payload.schemaRef;
        assertPublicSource(url, true);
        if (!event.evidenceIds.some((id) => legend.evidence[id]?.urls.includes(url))) {
          throw new Error(`Hooks legend schema link is not in its evidence: ${target}/${name}`);
        }
      }
    }
    for (const [alias, names] of Object.entries(provider.nativeNamesByAlias)) {
      for (const name of names) {
        if (!provider.events[name]?.sourceAliases.includes(alias)) {
          throw new Error(`Hooks legend alias does not resolve: ${target}/${alias}/${name}`);
        }
      }
    }
  }
}

export function buildHooksLegendArtifacts() {
  const legend = buildHooksLegend();
  const ajv = new Ajv2020({ strict: true });
  const validate = ajv.compile(hooksLegendSchema);
  if (!validate(legend)) {
    throw new Error(`Hooks legend does not match its schema: ${ajv.errorsText(validate.errors)}`);
  }
  assertHooksLegendIntegrity(legend);
  return [
    { path: `${LEGEND_DIR}/hooks.json`, content: `${JSON.stringify(legend, null, 2)}\n` },
    { path: `${LEGEND_DIR}/hooks.schema.json`, content: `${JSON.stringify(hooksLegendSchema, null, 2)}\n` },
  ];
}
