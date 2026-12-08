import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

export const legendDir = "packages/legend";
export const legendSource = "docs/reference/legend/v1";

/** One published subpath per subject: data, schema, ESM export and types. */
export const legendSubjects = [
  { name: "hooks", type: "HooksLegend" },
  { name: "hosts", type: "HostsLegend" },
  { name: "payloads", type: "PayloadsLegend" },
  { name: "placements", type: "PlacementsLegend" },
  { name: "providers", type: "ProvidersLegend" },
  { name: "sessions", type: "SessionsLegend" },
  { name: "worktrees", type: "WorktreesLegend" },
] as const;

export const legendJsonFiles = legendSubjects.flatMap(({ name }) => [
  `${name}.json`,
  `${name}.schema.json`,
]);

const buildSubject = async (
  root: string,
  dist: string,
  { name, type }: (typeof legendSubjects)[number]
) => {
  const dataPath = path.join(root, legendSource, `${name}.json`);
  const schemaPath = path.join(root, legendSource, `${name}.schema.json`);
  const [data, schema] = await Promise.all([
    readFile(dataPath, "utf-8"),
    readFile(schemaPath, "utf-8"),
  ]);
  const declarationSource = Buffer.from(
    JSON.stringify({ ...JSON.parse(schema), title: type })
  );
  const banner = `// Generated from ${name}.schema.json.`;
  const generated =
    await Bun.$`bun run --bun --silent json2ts --no-format --strictIndexSignatures --bannerComment ${banner} < ${declarationSource}`
      .cwd(root)
      .quiet();

  await Promise.all([
    copyFile(dataPath, path.join(dist, `${name}.json`)),
    copyFile(schemaPath, path.join(dist, `${name}.schema.json`)),
    writeFile(
      path.join(dist, `${name}.js`),
      // Marked pure so a bundler drops a legend the consumer never reads.
      `export const ${name} = /* @__PURE__ */ JSON.parse(${JSON.stringify(data.trim())});\n`
    ),
    writeFile(
      path.join(dist, `${name}.d.ts`),
      `${generated.text()}\nexport declare const ${name}: ${type};\n`
    ),
  ]);
};

/**
 * Readers ride in the subject's own module, so the tarball keeps one file set
 * per subject. Each reader source has no imports; the entry binds it to the
 * legend data shipped beside it.
 */
const readerOptions = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2022,
} as const;

const readers = [
  {
    declaration:
      '/** `readHookPayloadWith` bound to the legends in this package. */\nexport declare const readHookPayload: (target: "claude" | "codex" | "cursor", payload: unknown, options?: ReadHookPayloadOptions) => HookPayloadResult;\n',
    implementation:
      "export const readHookPayload = (target, payload, options) =>\n  readHookPayloadWith({ hooks, payloads }, target, payload, options);\n",
    imports: 'import { payloads } from "./payloads.js";\n',
    source: "src/read-hook-payload.ts",
    subject: "hooks",
  },
  {
    declaration:
      "/** `readHostEnvWith` bound to the legend in this package. */\nexport declare const readHostEnv: (env: Readonly<Record<string, string | undefined>>) => HostEnvResult;\n",
    implementation:
      "export const readHostEnv = (env) => readHostEnvWith(hosts, env);\n",
    imports: "",
    source: "src/read-host-env.ts",
    subject: "hosts",
  },
  {
    declaration:
      "/** `readSessionEnvWith` bound to the legend in this package. */\nexport declare const readSessionEnv: (env: Readonly<Record<string, string | undefined>>, options?: ReadSessionEnvOptions) => SessionEnvResult;\n",
    implementation:
      "export const readSessionEnv = (env, options) =>\n  readSessionEnvWith(sessions, env, options);\n",
    imports: "",
    source: "src/read-session-env.ts",
    subject: "sessions",
  },
] as const;

/** Reader sources the build reads, relative to `legendDir`. A staged build needs each one. */
export const legendReaderSources = readers.map(({ source }) => source);

const appendReader = async (
  root: string,
  dist: string,
  reader: (typeof readers)[number]
) => {
  const fileName = path.basename(reader.source);
  const source = await readFile(
    path.join(root, legendDir, reader.source),
    "utf-8"
  );
  const js = ts.transpileModule(source, {
    compilerOptions: { ...readerOptions, removeComments: true },
    fileName,
  });
  const declarations = ts.transpileDeclaration(source, {
    compilerOptions: { ...readerOptions, declaration: true },
    fileName,
    reportDiagnostics: true,
  });
  if ((declarations.diagnostics?.length ?? 0) > 0) {
    throw new Error(`${fileName} needs explicit types on its exports.`);
  }
  const jsPath = path.join(dist, `${reader.subject}.js`);
  const typesPath = path.join(dist, `${reader.subject}.d.ts`);
  const [data, types] = await Promise.all([
    readFile(jsPath, "utf-8"),
    readFile(typesPath, "utf-8"),
  ]);
  await Promise.all([
    writeFile(
      jsPath,
      `${reader.imports}${data}${js.outputText}${reader.implementation}`
    ),
    writeFile(
      typesPath,
      `${types}${declarations.outputText}${reader.declaration}`
    ),
  ]);
};

/** The provider names the legend covers, read from the hooks legend. */
export const legendTargets = async (root: string): Promise<string[]> => {
  const hooks: { targets: string[] } = JSON.parse(
    await readFile(path.join(root, legendSource, "hooks.json"), "utf-8")
  );
  return hooks.targets;
};

/**
 * One module per provider, holding that provider's column of each legend, and
 * a root module that names them. They are views over the subject modules, so
 * each fact still ships once.
 */
const providerModule = (target: string) => {
  const key = JSON.stringify(target);
  const js = `// Generated. ${target}'s part of each legend.
import { hooks as hooksLegend } from "./hooks.js";
import { payloads } from "./payloads.js";
import { sessions } from "./sessions.js";
const column = (entries) =>
  Object.fromEntries(
    Object.entries(entries).map(([name, entry]) => [name, entry.providers[${key}]])
  );
export const target = ${key};
export const hooks = hooksLegend.providers[${key}];
export const hookEvents = column(hooksLegend.events);
export const payloadFields = column(payloads.fields);
export const envVars = sessions.providers[${key}].envVars;
export const ${target} = { envVars, hookEvents, hooks, payloadFields, target };
`;
  const types = `// Generated. ${target}'s part of each legend.
import type { HooksLegend } from "./hooks.js";
import type { PayloadsLegend } from "./payloads.js";
import type { SessionsLegend } from "./sessions.js";
/** The provider's name in every legend. */
export declare const target: ${key};
/** Native hook config, handler and event facts. */
export declare const hooks: HooksLegend["providers"][${key}];
/** How each legend hook event relates to this provider, by legend event name. */
export declare const hookEvents: {
  [event: string]: NonNullable<HooksLegend["events"][string]>["providers"][${key}] | undefined;
};
/** The native hook payload fields behind each legend field, by legend field name. */
export declare const payloadFields: {
  [field: string]: NonNullable<PayloadsLegend["fields"][string]>["providers"][${key}] | undefined;
};
/** The session environment variables this provider sets, by variable name. */
export declare const envVars: SessionsLegend["providers"][${key}]["envVars"];
/** The exports above as one object. */
export declare const ${target}: {
  readonly envVars: typeof envVars;
  readonly hookEvents: typeof hookEvents;
  readonly hooks: typeof hooks;
  readonly payloadFields: typeof payloadFields;
  readonly target: typeof target;
};
`;
  return { js, types };
};

const buildProviders = async (root: string, dist: string) => {
  const targets = await legendTargets(root);
  const index = targets
    .map((target) => `export { ${target} } from "./${target}.js";\n`)
    .join("");
  await Promise.all([
    writeFile(path.join(dist, "index.js"), index),
    writeFile(path.join(dist, "index.d.ts"), index),
    ...targets.flatMap((target) => {
      const { js, types } = providerModule(target);
      return [
        writeFile(path.join(dist, `${target}.js`), js),
        writeFile(path.join(dist, `${target}.d.ts`), types),
      ];
    }),
  ]);
};

export const buildLegend = async (root: string) => {
  const packageDir = path.join(root, legendDir);
  const dist = path.join(packageDir, "dist");

  await rm(dist, { force: true, recursive: true });
  await mkdir(dist, { recursive: true });
  await Promise.all([
    copyFile(path.join(root, "LICENSE"), path.join(packageDir, "LICENSE")),
    ...legendSubjects.map((subject) => buildSubject(root, dist, subject)),
  ]);
  await Promise.all(readers.map((reader) => appendReader(root, dist, reader)));
  await buildProviders(root, dist);
};

if (import.meta.main) {
  await buildLegend(path.join(import.meta.dir, ".."));
}
