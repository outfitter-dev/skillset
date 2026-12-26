import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { LintPolicyError, type LintDraftChange, type LintPackageRef, type LintPolicySeverity, type LintRuleId, type LintRuleOptions } from "@skillset/schema";
import { parseTree, type Node } from "jsonc-parser";
import YAML from "yaml";

import { parseData } from "./lint-policy-data";

/** What to set in a policy file. Everything else in the file stays as written. */
export interface LintPolicyEdit {
  /** By namespace, as a path from the policy file or a pinned package. */
  readonly packages: Readonly<Record<string, LintPackageRef>>;
  /** By rule. An option left out keeps the value the file has. */
  readonly rules: Readonly<Record<string, LintRuleOptions>>;
}

const BYTE_ORDER_MARK = "\uFEFF";

type Data = Record<string, unknown>;
type Section = "packages" | "rules";
type SetEntry = (text: string, section: Section, key: string, value: unknown) => string;

const isRecord = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

/** What the file itself sets under a name, and never what every object inherits, such as `constructor`. */
const ownValue = (section: Data, name: string): unknown => Object.hasOwn(section, name) ? section[name] : undefined;

/** A rule's setting in one form, whichever way the file writes it. */
const optionsOf = (value: unknown): LintRuleOptions | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return { severity: value as LintPolicySeverity };
  return ordered(value as LintRuleOptions);
};

const ordered = ({ max, severity }: LintRuleOptions): LintRuleOptions =>
  ({ ...(severity === undefined ? {} : { severity }), ...(max === undefined ? {} : { max }) });

/** The shortest way to write a setting: a severity alone is one word. */
const authored = (options: LintRuleOptions): unknown =>
  options.max === undefined && options.severity !== undefined ? options.severity : ordered(options);

/** One spelling for a package, so that `./lint/acme` and `./lint/acme/` are the same. */
const packageKey = (file: string, reference: LintPackageRef): string =>
  typeof reference === "string"
    ? path.posix.join(path.posix.dirname(file), reference).replace(/\/$/u, "")
    : `${reference.name} ${reference.version}`;

/**
 * The text of a policy file with some rules and packages set, and what
 * changed. Only those entries are written: comments, order, spacing, and every
 * other setting keep their bytes. A file written in a way that can't be edited
 * like that is an error, never a rewrite. `text` is `undefined` for a file
 * that doesn't exist yet. Setting what the file already says changes nothing.
 */
export function editLintPolicy(
  file: string,
  text: string | undefined,
  edit: LintPolicyEdit
): { readonly changes: readonly LintDraftChange[]; readonly text: string } {
  // A byte order mark is not part of the first line, so it is set aside and put back.
  if (text?.startsWith(BYTE_ORDER_MARK) === true) {
    const edited = editLintPolicy(file, text.slice(1), edit);
    return { ...edited, text: `${BYTE_ORDER_MARK}${edited.text}` };
  }
  const original = text ?? (file.endsWith(".json") ? '{\n  "version": 1\n}\n' : "version: 1\n");
  const data = parseData(file, original);
  if (!isRecord(data)) throw new LintPolicyError(`${file} must be a mapping`);
  // A section with no value is null, which a policy can't have, so it is not taken for an empty one.
  const { packages: declaredPackages = {}, rules: declaredRules = {} } = data;
  const sections = { packages: declaredPackages, rules: declaredRules };
  for (const [name, section] of Object.entries(sections)) {
    if (!isRecord(section)) throw new LintPolicyError(`${file}: ${name} must be a mapping`);
  }
  const { packages, rules } = sections as Record<Section, Data>;
  const expected: Data = { ...data };
  const changes: LintDraftChange[] = [];
  const set = file.endsWith(".json") ? setJsonEntry(file) : setYamlEntry(file);
  let next = original;
  const write = (section: Section, key: string, value: unknown) => {
    next = set(next, section, key, value);
    expected[section] = { ...(expected[section] as Data | undefined), [key]: value };
  };
  for (const namespace of Object.keys(edit.packages).toSorted()) {
    const reference = edit.packages[namespace] as LintPackageRef;
    const declared = ownValue(packages, namespace) as LintPackageRef | undefined;
    if (declared === undefined) {
      write("packages", namespace, reference);
      changes.push({ kind: "package", namespace, package: reference });
    } else if (packageKey(file, declared) !== packageKey(file, reference)) {
      throw new LintPolicyError(
        `${file} declares ${packageKey(file, declared)} as ${namespace}, and the draft declares ${packageKey(file, reference)}; one namespace is one package`
      );
    }
  }
  for (const ruleId of Object.keys(edit.rules).toSorted()) {
    const before = optionsOf(ownValue(rules, ruleId));
    const after = ordered({ ...before, ...edit.rules[ruleId] });
    if (isDeepStrictEqual(before, after)) continue;
    write("rules", ruleId, authored(after));
    changes.push({ after, ...(before === undefined ? {} : { before }), kind: "rule", ruleId: ruleId as LintRuleId });
  }
  // The edit is made in the text, so read it back: it must say exactly what was meant, and nothing else.
  if (!isDeepStrictEqual(readBack(file, next), expected)) throw unsafe(file, "the edit would change another setting");
  return { changes, text: changes.length === 0 ? (text ?? original) : next };
}

function readBack(file: string, text: string): unknown {
  try {
    return parseData(file, text);
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw unsafe(file, "the result could not be read back", error);
  }
}

const unsafe = (file: string, reason: string, cause?: unknown): LintPolicyError =>
  new LintPolicyError(`${file} can't be edited without rewriting it, because ${reason}; add the rules by hand`, { cause });

/** A value on one line, spaced the way people write a short JSON object. */
const jsonValue = (value: unknown): string =>
  isRecord(value)
    ? `{ ${Object.entries(value).map(([key, one]) => `${JSON.stringify(key)}: ${jsonValue(one)}`).join(", ")} }`
    : JSON.stringify(value);

/**
 * Set one entry of a JSON object by splicing it into the text. The JSON
 * library's own edit reformats the entries beside the one it writes, so only
 * its positions are used here.
 */
const setJsonEntry = (file: string): SetEntry => (text, section, key, value) => {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const root = parseTree(text);
  if (root?.type !== "object") throw unsafe(file, "it isn't an object");
  const indentOf = (offset: number): string => {
    const lead = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
    if (/\S/u.test(lead)) throw unsafe(file, "it has more than one entry on a line");
    return lead;
  };
  const propertiesOf = (node: Node) => node.children ?? [];
  const named = (node: Node, name: string) => propertiesOf(node).find((property) => property.children?.[0]?.value === name);
  /** Add `"name": text` as the last entry of an object, at `indent` when the object has no entry to copy. */
  const append = (node: Node, name: string, written: (indent: string) => string, indent: string, closing: string): string => {
    const last = propertiesOf(node).at(-1);
    if (last === undefined) {
      return `${text.slice(0, node.offset)}{${eol}${indent}${JSON.stringify(name)}: ${written(indent)}${eol}${closing}}${text.slice(node.offset + node.length)}`;
    }
    const lead = indentOf(last.offset);
    const end = last.offset + last.length;
    return `${text.slice(0, end)},${eol}${lead}${JSON.stringify(name)}: ${written(lead)}${text.slice(end)}`;
  };
  const step = /\n([ \t]+)\S/u.exec(text)?.[1] ?? "  ";
  const held = named(root, section)?.children?.[1];
  if (held === undefined) {
    return append(root, section, (indent) => `{${eol}${indent}${step}${JSON.stringify(key)}: ${jsonValue(value)}${eol}${indent}}`, step, "");
  }
  if (held.type !== "object") throw unsafe(file, `${section} isn't an object`);
  const existing = named(held, key)?.children?.[1];
  if (existing !== undefined) {
    return `${text.slice(0, existing.offset)}${jsonValue(value)}${text.slice(existing.offset + existing.length)}`;
  }
  const outer = indentOf(named(root, section)?.offset ?? 0);
  return append(held, key, () => jsonValue(value), `${outer}${step}`, outer);
};

/** Text that YAML reads back as the same string without quotes. Anything else is quoted. */
const plain = (value: string): string =>
  /^[A-Za-z_./][\w./-]*$/u.test(value) && !/^(?:true|false|null|\.inf|\.nan|\.\d.*)$/iu.test(value) ? value : JSON.stringify(value);

/** A value on one line. A package name or version is quoted, so that it is never read as anything else. */
const yamlValue = (value: unknown): string => {
  if (typeof value === "string") return plain(value);
  if (!isRecord(value)) return JSON.stringify(value);
  return `{ ${Object.entries(value).map(([key, one]) => `${key}: ${typeof one === "string" && key !== "severity" ? JSON.stringify(one) : yamlValue(one)}`).join(", ")} }`;
};

/**
 * Set one entry of a block mapping by splicing its line into the text. The
 * YAML library can write a whole document back, but it reformats what it
 * writes, so only its positions are used here.
 */
const setYamlEntry = (file: string): SetEntry => (text, section, key, value) => {
  const document = YAML.parseDocument(text);
  const top = document.contents;
  if (!YAML.isMap(top) || top.flow === true) throw unsafe(file, "it isn't written as a block mapping");
  const line = `${plain(key)}: ${yamlValue(value)}`;
  const mapping = top.get(section, true);
  if (mapping === undefined) {
    const eol = breakBefore(text, text.length);
    const [first] = top.items;
    const column = YAML.isScalar(first?.key) && first.key.range ? columnOf(text, first.key.range[0]) : 0;
    if (column !== 0) throw unsafe(file, "its top level is indented");
    return `${text}${text.endsWith("\n") ? "" : eol}${section}:${eol}  ${line}${eol}`;
  }
  if (YAML.isAlias(mapping)) throw unsafe(file, `${section} is an alias of another setting`);
  if (YAML.isMap(mapping) && mapping.items.length === 0) return fillYamlSection(file, text, section, mapping, line);
  if (!YAML.isMap(mapping) || mapping.flow === true) throw unsafe(file, `${section} is written between braces`);
  const ends = mapping.items.map(({ key: name, value: held }) => {
    if (!YAML.isScalar(name) || !name.range || !YAML.isNode(held) || !held.range) throw unsafe(file, `${section} has an entry with no value`);
    // A block value ends after its last line break, and a value on one line before any comment.
    const end = held.range[1] - (/\r?\n$/u.exec(text.slice(0, held.range[1]))?.[0].length ?? 0);
    return { end, held, keyEnd: name.range[1], name: String(name.value), start: name.range[0], valueStart: held.range[0] };
  });
  const existing = ends.find(({ name }) => name === key);
  if (existing !== undefined) {
    if (text.slice(existing.start, existing.end).includes("#")) throw unsafe(file, `${key} has a comment inside its setting`);
    if (hasAnchor(existing.held)) throw unsafe(file, `${key} has an anchor that another setting can use`);
    // The key stays as written, quotes and all. So does the space after it, unless a line break or a tag is in it.
    const colon = /^[ \t]*:/u.exec(text.slice(existing.keyEnd))?.[0];
    if (colon === undefined) throw unsafe(file, `${key} is not written as a key and a colon`);
    const from = existing.keyEnd + colon.length;
    const gap = text.slice(from, existing.valueStart);
    return `${text.slice(0, from)}${/^[ \t]+$/u.test(gap) ? gap : " "}${yamlValue(value)}${text.slice(existing.end)}`;
  }
  const [first] = ends;
  const last = ends.at(-1);
  if (first === undefined || last === undefined) throw unsafe(file, `${section} is empty`);
  const column = columnOf(text, first.start);
  const at = endOfEntry(text, last.end, column);
  const eol = breakBefore(text, at);
  return `${text.slice(0, at)}${text.slice(0, at).endsWith("\n") ? "" : eol}${" ".repeat(column)}${line}${eol}${text.slice(at)}`;
};

/**
 * Where the lines of an entry end, when its value ends at `offset`. A comment
 * below it that is indented deeper than the section's keys is about the entry,
 * even after a blank line.
 */
const endOfEntry = (text: string, offset: number, column: number): number => {
  const after = (from: number): number => {
    const at = text.indexOf("\n", from);
    return at === -1 ? text.length : at + 1;
  };
  let end = after(offset);
  for (let next = end; next < text.length;) {
    const start = next;
    next = after(start);
    const indent = /^([ \t]*)(?:#|\r?\n|$)/u.exec(text.slice(start, next))?.[1];
    if (indent === undefined) break;
    if (text[start + indent.length] !== "#") continue;
    if (indent.length <= column) break;
    end = next;
  }
  return end;
};

/** The line break that ends the last whole line before `offset`, so that a file which mixes two kinds keeps both. */
const breakBefore = (text: string, offset: number): string => {
  const at = text.lastIndexOf("\n", offset - 1);
  return at > 0 && text[at - 1] === "\r" ? "\r\n" : "\n";
};

const hasAnchor = (node: YAML.Node): boolean => {
  let found = false;
  YAML.visit(node, { Node: (_key, { anchor }: YAML.Node & { anchor?: string }) => {
    found ||= anchor !== undefined;
  } });
  return found;
};

/** Put the first entry of a section written as `{}` on the line below it. Only the braces go. */
const fillYamlSection = (file: string, text: string, section: Section, { anchor, range }: YAML.YAMLMap, line: string): string => {
  const [start, end] = range ?? [0, 0];
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const breakAt = text.indexOf("\n", end);
  const eol = breakBefore(text, breakAt === -1 ? start : breakAt + 1);
  const lineEnd = breakAt === -1 ? text.length : breakAt + 1 - eol.length;
  const lead = text.slice(lineStart, start).trimEnd();
  const rest = text.slice(end, lineEnd);
  if (anchor !== undefined || !/^\{[ \t]*\}$/u.test(text.slice(start, end)) || !/^[^\s#].*:$/u.test(lead) || !/^[ \t]*(?:#.*)?$/u.test(rest)) {
    throw unsafe(file, `${section} is written between braces`);
  }
  return `${text.slice(0, lineStart)}${lead}${rest}${eol}  ${line}${breakAt === -1 ? eol : text.slice(lineEnd)}`;
};

const columnOf = (text: string, offset: number): number => offset - (text.lastIndexOf("\n", offset - 1) + 1);
