/**
 * Antigravity CLI. The release is one binary that prints its own command line
 * and, on first run, unpacks the documentation for that release. Both work
 * signed out, so every fact here is tied to the release it was read from.
 *
 * The documentation is Markdown written for people. Only its regular parts are
 * read: the table of hook events and the example of the fields every hook
 * receives. A layout this cannot read is an error, never an empty result.
 */
import { sortFacts, type SourcedFact, type SourcedRelease } from "./snapshot";

const HELP_SOURCE = "help";
const DOCS_SOURCE = "bundled-docs";

const VERSION = /^[0-9][0-9A-Za-z.+_-]{0,63}$/;

/** `antigravity --version` prints the version and nothing else. */
export const parseAntigravityVersion = (output: string): SourcedRelease => {
  const version = output.trim();
  if (!VERSION.test(version)) {
    throw new Error("unrecognized `antigravity --version` output");
  }
  return { version };
};

const FLAG = /^ {2}(-{1,2}[A-Za-z][A-Za-z0-9-]*) {2,}(\S.*)$/;
const COMMAND = /^ {2}([a-z][a-z0-9-]*) {2,}(\S.*)$/;
const COMMANDS_HEADING = "Available subcommands:";

/** Reads the flags and subcommands from `antigravity --help`. */
export const extractAntigravityCliFacts = (help: string): SourcedFact[] => {
  const lines = help.split(/\r?\n/);
  const split = lines.indexOf(COMMANDS_HEADING);
  if (split === -1) {
    throw new Error("antigravity help: no list of subcommands");
  }
  const read = (rows: string[], pattern: RegExp, kind: string) =>
    rows.flatMap((row): SourcedFact[] => {
      const [, name, description] = pattern.exec(row) ?? [];
      return name === undefined || description === undefined
        ? []
        : [
            {
              key: `${kind}.${name}`,
              source: HELP_SOURCE,
              subject: "cli",
              value: { description: description.trim() },
            },
          ];
    });
  const flags = read(lines.slice(0, split), FLAG, "flag");
  const commands = read(lines.slice(split + 1), COMMAND, "command");
  if (flags.length === 0 || commands.length === 0) {
    throw new Error("antigravity help: no flags or no subcommands were read");
  }
  return sortFacts([...flags, ...commands]);
};

const section = (markdown: string, heading: string): string[] => {
  const lines = markdown.split(/\r?\n/);
  const start = lines.indexOf(heading);
  if (start === -1) {
    throw new Error(`antigravity docs: no "${heading}" section`);
  }
  const level = heading.indexOf(" ");
  const end = lines.findIndex(
    (line, index) =>
      index > start && /^#{1,6} /.test(line) && line.indexOf(" ") <= level
  );
  return lines.slice(start + 1, end === -1 ? undefined : end);
};

const cells = (row: string, edge: string): string[] =>
  row
    .slice(1, row.endsWith(edge) ? -1 : undefined)
    .split(edge)
    .map((cell) => cell.trim());

const EVENT_NAME = /^`([A-Za-z][A-Za-z0-9]*)`$/;

/**
 * The table wraps a cell over several lines: a row starts with `|` and the
 * lines that continue it start with `:`.
 */
const hookEvents = (markdown: string): SourcedFact[] => {
  const rows: string[][] = [];
  for (const line of section(markdown, "## Supported Event Types")) {
    if (line.startsWith("|")) {
      rows.push(cells(line, "|"));
    } else if (line.startsWith(":") && rows.length > 0) {
      const last = rows.at(-1) ?? [];
      cells(line, ":").forEach((cell, index) => {
        if (cell !== "") last[index] = `${last[index] ?? ""} ${cell}`.trim();
      });
    }
  }
  const [header, , ...body] = rows;
  if (header?.join("|") !== "Event|When it fires|Matcher target|Structure") {
    throw new Error("antigravity docs: the hook event table has new columns");
  }
  return body.map(([event, when, matcher, structure]) => {
    const [, name] = EVENT_NAME.exec(event ?? "") ?? [];
    if (name === undefined || when === undefined) {
      throw new Error("antigravity docs: unreadable hook event row");
    }
    return {
      key: `event.${name}`,
      source: DOCS_SOURCE,
      subject: "hooks",
      value: {
        matcher: matcher ?? "",
        structure: structure ?? "",
        when,
      },
    };
  });
};

/** The field names in the example payload. The example values are not facts. */
const commonInputFields = (markdown: string): SourcedFact => {
  const lines = section(markdown, "### Common Input Fields");
  const open = lines.indexOf("```json");
  const close = lines.indexOf("```", open + 1);
  if (open === -1 || close === -1) {
    throw new Error("antigravity docs: no example of the common input fields");
  }
  const parsed: unknown = JSON.parse(lines.slice(open + 1, close).join("\n"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("antigravity docs: the common input example is no object");
  }
  return {
    key: "payload.common",
    source: DOCS_SOURCE,
    subject: "hooks",
    value: { fields: Object.keys(parsed).toSorted() },
  };
};

/** `hooksDoc` is the text of the bundled `hooks.md`. */
export const extractAntigravityHookFacts = (hooksDoc: string): SourcedFact[] => {
  const events = hookEvents(hooksDoc);
  if (events.length === 0) {
    throw new Error("antigravity docs: the hook event table is empty");
  }
  return sortFacts([...events, commonInputFields(hooksDoc)]);
};
