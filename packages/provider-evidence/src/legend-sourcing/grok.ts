/**
 * Grok Build. The released binary describes itself: `grok --version` names the
 * release and its build commit, and `grok inspect --json` reports the agents,
 * config layers and other vendors' files it reads. Both work signed out.
 *
 * `inspect` reports the machine it ran on too. Only facts about the app are
 * kept: the home directory is rewritten to `~`, and the working directory,
 * trust state and anything discovered in a project are left out.
 */
import { sortFacts, type SourcedFact, type SourcedRelease } from "./snapshot";

const INSPECT_SOURCE = "inspect";

/**
 * `grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]`. The legacy CLI
 * printed `grok 1.0.104 (c886b8920efa)`.
 */
const VERSION_LINE =
  /^grok ([0-9][0-9A-Za-z.+_-]*) \(([0-9a-f]{7,40})(?:, public [0-9][0-9A-Za-z.+_-]*)?\)(?: \[[a-z-]+\])?$/;

/** Parses the one line `grok --version` prints. */
export const parseGrokVersion = (output: string): SourcedRelease => {
  const match = VERSION_LINE.exec(output.trim());
  const [, version, build] = match ?? [];
  if (version === undefined || build === undefined) {
    throw new Error("unrecognized `grok --version` output");
  }
  return { build, version };
};

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fieldsList = (value: unknown, name: string): readonly Fields[] => {
  if (!Array.isArray(value) || !value.every(isFields)) {
    throw new Error(`grok inspect: ${name} is not a list of objects`);
  }
  return value;
};

const text = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value === "") {
    throw new Error(`grok inspect: ${name} is not text`);
  }
  return value;
};

const homeRelative = (path: string, home: string): string =>
  path === home || path.startsWith(`${home}/`)
    ? `~${path.slice(home.length)}`
    : path;

const builtinAgents = (inspect: Fields): SourcedFact[] =>
  fieldsList(inspect["agents"], "agents")
    .filter(
      ({ source }) => isFields(source) && source["type"] === "builtin"
    )
    .map((agent) => ({
      key: `builtin.${text(agent["name"], "agents[].name")}`,
      source: INSPECT_SOURCE,
      subject: "agents",
      value: { description: text(agent["description"], "agents[].description") },
    }));

/** Only defaults are facts about the app. A cell set by config is the machine's. */
const compatCells = (inspect: Fields): SourcedFact[] => {
  const compat = inspect["externalCompat"];
  if (!isFields(compat)) {
    throw new Error("grok inspect: externalCompat is not an object");
  }
  return fieldsList(compat["cells"], "externalCompat.cells")
    .filter((cell) => cell["source"] === "default")
    .map((cell) => {
      const { enabled } = cell;
      if (typeof enabled !== "boolean") {
        throw new Error("grok inspect: externalCompat.cells[].enabled");
      }
      const vendor = text(cell["vendor"], "externalCompat.cells[].vendor");
      const surface = text(cell["surface"], "externalCompat.cells[].surface");
      return {
        key: `${vendor}.${surface}`,
        source: INSPECT_SOURCE,
        subject: "compat",
        value: { enabledByDefault: enabled },
      };
    });
};

const configLayers = (inspect: Fields, home: string): SourcedFact[] => {
  const sources = inspect["configSources"];
  if (!isFields(sources)) {
    throw new Error("grok inspect: configSources is not an object");
  }
  return fieldsList(sources["layers"], "configSources.layers")
    .filter((layer) => layer["role"] === "user")
    .map((layer) => ({
      key: "config.user",
      source: INSPECT_SOURCE,
      subject: "settings",
      value: {
        path: homeRelative(text(layer["path"], "configSources.layers[].path"), home),
      },
    }));
};

const managedSettings = (inspect: Fields): SourcedFact[] => {
  const permissions = inspect["permissions"];
  if (!isFields(permissions)) {
    throw new Error("grok inspect: permissions is not an object");
  }
  return [
    {
      key: "config.managed",
      source: INSPECT_SOURCE,
      subject: "settings",
      value: {
        path: text(
          permissions["managedSettingsPath"],
          "permissions.managedSettingsPath"
        ),
      },
    },
  ];
};

/**
 * `inspect` is the parsed output of `grok inspect --json` run signed out in an
 * empty directory with `home` as the home directory.
 */
export const extractGrokInspectFacts = (
  inspect: unknown,
  home: string
): SourcedFact[] => {
  if (!isFields(inspect)) throw new Error("grok inspect: not an object");
  return sortFacts([
    ...builtinAgents(inspect),
    ...compatCells(inspect),
    ...configLayers(inspect, home),
    ...managedSettings(inspect),
  ]);
};

/** The reported version must be the release the facts are filed under. */
export const grokInspectVersion = (inspect: unknown): string => {
  if (!isFields(inspect)) throw new Error("grok inspect: not an object");
  return text(inspect["grokVersion"], "grokVersion");
};
