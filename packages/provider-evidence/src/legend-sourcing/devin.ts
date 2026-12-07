/**
 * Devin CLI. The release archive holds the documentation for that release and
 * a manual page for every command, and its manifest publishes a checksum. So
 * every fact here is tied to one release, without running anything signed in.
 *
 * The documentation is Markdown written for people. Only its tables are read,
 * and the two documents that describe hook events must agree. A layout this
 * cannot read is an error, never an empty result.
 */
import { codeSpans, markdownTables, type MarkdownTable } from "./markdown";
import {
  sortFacts,
  type JsonValue,
  type SourcedFact,
  type SourcedRelease,
} from "./snapshot";

const DOCS_SOURCE = "bundled-docs";
const MAN_SOURCE = "man-pages";

/** `devin 3000.16.16 (37875ab7ce1e)`. */
const VERSION_LINE = /^devin ([0-9][0-9A-Za-z.+_-]{0,63}) \(([0-9a-f]{7,40})\)$/;

export const parseDevinVersion = (output: string): SourcedRelease => {
  const [, version, build] = VERSION_LINE.exec(output.trim()) ?? [];
  if (version === undefined || build === undefined) {
    throw new Error("unrecognized `devin --version` output");
  }
  return { build, version };
};

const hookFact = (key: string, value: JsonValue): SourcedFact => ({
  key,
  source: DOCS_SOURCE,
  subject: "hooks",
  value,
});

const under = (table: MarkdownTable, heading: string): boolean =>
  table.headings.includes(heading);

const firstColumn = (table: MarkdownTable, name: string): boolean =>
  table.header[0] === name;

const only = (tables: MarkdownTable[], what: string): MarkdownTable => {
  const [table, ...rest] = tables;
  if (table === undefined || rest.length > 0) {
    throw new Error(`devin docs: expected one table for ${what}, found ${tables.length}`);
  }
  return table;
};

/** The one code span that names the row. */
const named = (cell: string, what: string): string => {
  const [name, ...rest] = codeSpans(cell);
  if (name === undefined || rest.length > 0) {
    throw new Error(`devin docs: cannot read the name of a ${what} from "${cell}"`);
  }
  return name;
};

const fieldRows = (table: MarkdownTable): JsonValue =>
  table.rows
    .map((row) => ({
      description: row[1] ?? "",
      name: named(row[0] ?? "", "field"),
    }))
    .sort((left, right) => (left.name < right.name ? -1 : 1));

const EVENTS_HEADING = "Hook Events";
const COMMON_HEADING = "Command Hooks";
const LOCATIONS_HEADING = "Where Hooks Live";
const TOOLS_HEADING = "Tool names you can match";

/**
 * `overview` and `lifecycle` are `extensibility/hooks/overview.mdx` and
 * `extensibility/hooks/lifecycle-hooks.mdx` from the release's documentation.
 */
export const extractDevinHookFacts = (
  overview: string,
  lifecycle: string
): SourcedFact[] => {
  const overviewTables = markdownTables(overview);
  const lifecycleTables = markdownTables(lifecycle);

  const eventsTable = only(
    overviewTables.filter(
      (table) => under(table, EVENTS_HEADING) && firstColumn(table, "Event")
    ),
    "hook events"
  );
  const events = eventsTable.rows.map((row) => ({
    name: named(row[0] ?? "", "hook event"),
    when: row[1] ?? "",
  }));
  if (events.length === 0) throw new Error("devin docs: no hook events");

  const payloads = events.map(({ name }) =>
    hookFact(
      `payload.${name}`,
      fieldRows(
        only(
          lifecycleTables.filter(
            (table) => under(table, name) && firstColumn(table, "Field")
          ),
          `the fields of ${name}`
        )
      )
    )
  );

  const common = only(
    overviewTables.filter(
      (table) => under(table, COMMON_HEADING) && firstColumn(table, "Field")
    ),
    "the fields every hook receives"
  );

  const locations = overviewTables
    .filter(
      (table) => under(table, LOCATIONS_HEADING) && firstColumn(table, "Location")
    )
    .flatMap((table) =>
      table.rows.map((row) => {
        // A location may name the same file on another platform after the first.
        const [path, ...alternates] = codeSpans(row[0] ?? "");
        if (path === undefined) {
          throw new Error(`devin docs: a hook location has no path: "${row[0]}"`);
        }
        return hookFact(`location.${path}`, {
          alternates,
          description: row[1] ?? "",
          scope: table.headings.at(-1) ?? "",
        });
      })
    );
  if (locations.length === 0) throw new Error("devin docs: no hook locations");

  const tools = only(
    lifecycleTables.filter(
      (table) => under(table, TOOLS_HEADING) && firstColumn(table, "Category")
    ),
    "tool names"
  ).rows.flatMap((row) =>
    codeSpans(row[1] ?? "").map((tool) =>
      hookFact(`tool.${tool}`, { category: row[0] ?? "" })
    )
  );
  if (tools.length === 0) throw new Error("devin docs: no tool names");

  return sortFacts([
    ...events.map(({ name, when }) => hookFact(`event.${name}`, { when })),
    ...payloads,
    hookFact("payload.common", fieldRows(common)),
    ...locations,
    ...tools,
  ]);
};

const MAN_PAGE = /^devin((?:-[a-z0-9]+)*)\.1$/;

/**
 * `names` are the file names under `share/man/man1`. Each page is one command,
 * and the pages for `help <command>` repeat the others and are left out. A page
 * name joins a command and its subcommands with hyphens, so it cannot say where
 * one word ends; the key keeps the name as written.
 */
export const extractDevinCliFacts = (names: readonly string[]): SourcedFact[] => {
  const commands = names.flatMap((name): string[] => {
    const [, path] = MAN_PAGE.exec(name) ?? [];
    if (path === undefined) {
      throw new Error(`devin man pages: unexpected file ${name}`);
    }
    const words = path.split("-").filter((word) => word !== "");
    return words.length === 0 || words.includes("help") ? [] : [words.join("-")];
  });
  if (commands.length === 0) throw new Error("devin man pages: no commands");
  return sortFacts(
    commands.map((command) => ({
      key: `command.${command}`,
      source: MAN_SOURCE,
      subject: "cli",
      value: { page: `devin-${command}.1` },
    }))
  );
};
