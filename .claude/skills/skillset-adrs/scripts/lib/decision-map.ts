/* oxlint-disable max-statements, no-negated-condition -- decision map assembly from multiple sources */

import {
  readFileSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import {
  ADR_DIR,
  DRAFTS_INDEX_PATH,
  DRAFTS_MAP_PATH,
  MAP_PATH,
  ROOT,
} from './paths.ts';
import type { AdrFile } from './frontmatter.ts';
import { referenceText, type ReferenceDocument } from './reference-inventory.ts';
import { buildAmendedBy, validateAmendments } from './amendments.ts';
import {
  listNumberedAdrs,
  listDrafts,
  parseAdrNumber,
  padNumber,
} from './discovery.ts';

export interface InboundRef {
  from: string;
  fromPath: string;
  context: string;
}

export interface DecisionMapEntry {
  number: string | null;
  slug: string;
  title: string;
  status: string;
  created: string;
  updated: string;
  path: string;
  owners: string[];
  depends_on: string[];
  amends: string[];
  amended_by: string[];
  superseded_by: string[] | null;
  inbound: InboundRef[];
}

export interface DecisionMap {
  version: 1;
  entries: DecisionMapEntry[];
}

/**
 * Express a filesystem path as a repository-relative path with `/`
 * separators, so decision maps are identical on every platform.
 */
export const toRepoPath = (path: string, root: string = ROOT): string =>
  relative(root, path).replaceAll('\\', '/');

/** Scan all ADR files and non-ADR docs for references to a given filename. */
export const findInboundRefs = (
  targetFilename: string,
  allFiles: AdrFile[],
  documents: readonly ReferenceDocument[]
): InboundRef[] => {
  const refs: InboundRef[] = [];

  // Scan ADR files
  for (const file of allFiles) {
    if (file.filename === targetFilename) {
      continue;
    }
    const content = referenceText(file.path);
    for (const line of content.split('\n')) {
      if (line.includes(targetFilename)) {
        const fromSlug = file.filename
          .replace(/^\d+-/, '')
          .replace(/\.md$/, '');
        const fromNum = parseAdrNumber(file.filename);
        refs.push({
          context: line.trim().slice(0, 200),
          from: fromNum !== null ? padNumber(fromNum) : fromSlug,
          fromPath: toRepoPath(file.path),
        });
        break;
      }
    }
  }

  // Scan non-ADR docs
  for (const doc of documents) {
    const content = referenceText(doc.path);
    for (const line of content.split('\n')) {
      if (line.includes(targetFilename)) {
        refs.push({
          context: line.trim().slice(0, 200),
          from: basename(doc.filename, '.md'),
          fromPath: toRepoPath(doc.path),
        });
        break;
      }
    }
  }

  // Sort for determinism: by fromPath
  return refs.toSorted((a, b) => a.fromPath.localeCompare(b.fromPath));
};

/** Extract the date from a draft filename's YYYYMMDD prefix. */
export const dateFromFilename = (filename: string): string | null => {
  const match = filename.match(/^(\d{4})(\d{2})(\d{2})-/);
  if (!match) {
    return null;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
};

/** Extract YYYY-MM from a draft filename. */
const monthFromFilename = (filename: string): string | null => {
  const match = filename.match(/^(\d{4})(\d{2})/);
  if (!match) {
    return null;
  }
  return `${match[1]}-${match[2]}`;
};

const buildNumberedEntries = (
  allFiles: AdrFile[],
  amendedBy: Map<number, string[]>,
  documents: readonly ReferenceDocument[]
): DecisionMapEntry[] =>
  listNumberedAdrs().map((adr): DecisionMapEntry => {
    const num = parseAdrNumber(adr.filename);
    const slug = adr.filename.replace(/^\d+-/, '').replace(/\.md$/, '');
    return {
      amended_by: num === null ? [] : (amendedBy.get(num) ?? []),
      amends: adr.frontmatter.amends ?? [],
      created: String(adr.frontmatter.created ?? ''),
      depends_on: (adr.frontmatter.depends_on as string[]) ?? [],
      inbound: findInboundRefs(adr.filename, allFiles, documents),
      number: num !== null ? padNumber(num) : null,
      owners: (adr.frontmatter.owners as string[]) ?? [],
      path: `docs/adrs/${adr.filename}`,
      slug,
      status: String(adr.frontmatter.status ?? 'unknown'),
      superseded_by: (adr.frontmatter.superseded_by as string[]) ?? null,
      title: adr.title.replace(/^ADR-\d+:\s*/, ''),
      updated: String(adr.frontmatter.updated ?? ''),
    };
  });

const buildDraftEntries = (allFiles: AdrFile[], documents: readonly ReferenceDocument[]): DecisionMapEntry[] =>
  listDrafts().map((adr): DecisionMapEntry => {
    const slug = adr.filename.replace(/^\d+-/, '').replace(/\.md$/, '');
    const created = String(
      adr.frontmatter.created ?? dateFromFilename(adr.filename) ?? ''
    );
    return {
      amended_by: [],
      amends: adr.frontmatter.amends ?? [],
      created,
      depends_on: (adr.frontmatter.depends_on as string[]) ?? [],
      inbound: findInboundRefs(adr.filename, allFiles, documents),
      number: null,
      owners: (adr.frontmatter.owners as string[]) ?? [],
      path: `docs/adrs/drafts/${adr.filename}`,
      slug,
      status: String(adr.frontmatter.status ?? 'draft'),
      superseded_by: null,
      title: adr.title.replace(/^ADR:\s*/, ''),
      updated: String(
        adr.frontmatter.updated ?? dateFromFilename(adr.filename) ?? ''
      ),
    };
  });

/** Resolve a depends_on ref to a title and relative path (from drafts/). */
const resolveDep = (
  ref: string,
  numberedEntries: DecisionMapEntry[],
  draftEntries: DecisionMapEntry[]
): {
  title: string;
  path: string;
  isNumbered: boolean;
  sortKey: string;
} | null => {
  // Try as a number (accepted ADR)
  if (/^\d+$/.test(ref)) {
    const padded = padNumber(Number(ref));
    const entry = numberedEntries.find((e) => e.number === padded);
    if (entry) {
      return {
        isNumbered: true,
        path: `../${entry.number}-${entry.slug}.md`,
        sortKey: padded,
        title: `ADR-${entry.number}: ${entry.title}`,
      };
    }
  }

  // Try as a draft slug
  const entry = draftEntries.find((e) => e.slug === ref);
  if (entry) {
    const filename = basename(entry.path);
    return {
      isNumbered: false,
      path: filename,
      sortKey: entry.created + entry.slug,
      title: entry.title,
    };
  }

  return null;
};

/** Sort deps: numbered first (ascending), then drafts by date ascending. */
const sortDeps = (
  deps: string[],
  numbered: DecisionMapEntry[],
  drafts: DecisionMapEntry[]
): { title: string; path: string }[] => {
  const resolved = deps
    .map((ref) => resolveDep(ref, numbered, drafts))
    .filter((d): d is NonNullable<typeof d> => d !== null);

  return resolved.toSorted((a, b) => {
    if (a.isNumbered && !b.isNumbered) {
      return -1;
    }
    if (!a.isNumbered && b.isNumbered) {
      return 1;
    }
    return a.sortKey.localeCompare(b.sortKey);
  });
};

/** Build the drafts/README.md content. */
const buildDraftsIndex = (
  draftEntries: DecisionMapEntry[],
  numberedEntries: DecisionMapEntry[]
): string => {
  const lines: string[] = [
    '<!-- Generated by adr.ts — do not edit manually -->',
    '',
    '# Draft ADRs',
    '',
    'Proposed decisions under discussion. Promoted to `docs/adrs/` when accepted.',
    '',
    'Draft map: `docs/adrs/drafts/decision-map.json`; numbered map: `docs/adrs/decision-map.json`.',
  ];

  // Group by YYYY-MM from created date
  const groups = new Map<string, DecisionMapEntry[]>();
  for (const entry of draftEntries) {
    const filename = basename(entry.path);
    const month =
      monthFromFilename(filename) ?? entry.created.slice(0, 7) ?? 'unknown';
    const existing = groups.get(month);
    if (existing) {
      existing.push(entry);
    } else {
      groups.set(month, [entry]);
    }
  }

  // Sort months ascending
  const sortedMonths = [...groups.keys()].toSorted();

  for (const month of sortedMonths) {
    const entries = groups.get(month);
    if (!entries) {
      continue;
    }

    lines.push('', `## ${month}`, '');

    for (const entry of entries) {
      const filename = basename(entry.path);
      lines.push(`- [${entry.title}](${filename})`);

      if (entry.depends_on.length > 0) {
        const sorted = sortDeps(
          entry.depends_on,
          numberedEntries,
          draftEntries
        );
        const depLinks = sorted
          .map((d) => `[${d.title}](${d.path})`)
          .join(', ');
        lines.push(`  - depends on ${depLinks}`);
      }
    }
  }

  lines.push('');
  return lines.join('\n');
};

const jsonIndent = (depth: number): string => '  '.repeat(depth);

const isJsonPrimitive = (value: unknown): boolean =>
  value === null || typeof value !== 'object';

const stringifyFormattedJson = (
  value: unknown,
  depth = 0,
  linePrefixLength = 0
): string => {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    if (value.every(isJsonPrimitive)) {
      const inline = `[${value.map((item) => JSON.stringify(item)).join(', ')}]`;
      if (jsonIndent(depth).length + linePrefixLength + inline.length <= 80) {
        return inline;
      }
      const nextDepth = depth + 1;
      return `[\n${value
        .map((item) => `${jsonIndent(nextDepth)}${JSON.stringify(item)}`)
        .join(',\n')}\n${jsonIndent(depth)}]`;
    }
    const nextDepth = depth + 1;
    return `[\n${value
      .map(
        (item) =>
          `${jsonIndent(nextDepth)}${stringifyFormattedJson(item, nextDepth)}`
      )
      .join(',\n')}\n${jsonIndent(depth)}]`;
  }

  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      return '{}';
    }
    const nextDepth = depth + 1;
    return `{\n${entries
      .map(([key, item]) => {
        const keyPrefix = `${jsonIndent(nextDepth)}${JSON.stringify(key)}: `;
        return `${keyPrefix}${stringifyFormattedJson(
          item,
          nextDepth,
          keyPrefix.length - jsonIndent(nextDepth).length
        )}`;
      })
      .join(',\n')}\n${jsonIndent(depth)}}`;
  }

  return JSON.stringify(value);
};

interface DecisionMapArtifact {
  readonly content: string;
  readonly path: string;
}

/**
 * Derive every generated ADR artifact:
 * - docs/adrs/decision-map.json (numbered ADRs only — stable)
 * - docs/adrs/drafts/decision-map.json (drafts only — changes with drafts)
 * - docs/adrs/drafts/README.md (generated index)
 */
const decisionMapArtifacts = (
  documents: readonly ReferenceDocument[]
): readonly DecisionMapArtifact[] => {
  const numbered = listNumberedAdrs();
  const drafts = listDrafts();
  const allFiles = [...numbered, ...drafts];
  const amendmentIssues = validateAmendments(numbered, drafts);
  if (amendmentIssues.length > 0) {
    throw new Error(
      `Invalid ADR amendment metadata:\n${amendmentIssues
        .map((issue) => `- ${issue.file}: ${issue.message}`)
        .join('\n')}`
    );
  }
  const numberedEntries = buildNumberedEntries(
    allFiles,
    buildAmendedBy(numbered),
    documents
  );
  const draftEntries = buildDraftEntries(allFiles, documents);

  const acceptedMap: DecisionMap = { entries: numberedEntries, version: 1 };
  const draftsMap: DecisionMap = { entries: draftEntries, version: 1 };
  return [
    { content: `${stringifyFormattedJson(acceptedMap)}\n`, path: MAP_PATH },
    { content: `${stringifyFormattedJson(draftsMap)}\n`, path: DRAFTS_MAP_PATH },
    {
      content: buildDraftsIndex(draftEntries, numberedEntries),
      path: DRAFTS_INDEX_PATH,
    },
  ];
};

/** Write all generated ADR artifacts. */
export const writeDecisionMap = (documents: readonly ReferenceDocument[]): void => {
  for (const { content, path } of decisionMapArtifacts(documents)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, 'utf8');
    console.log(`Updated ${path}`);
  }
};

/** Compare every artifact without creating directories or repairing output. */
export const checkDecisionMap = (documents: readonly ReferenceDocument[]): void => {
  const stale: string[] = [];
  for (const { content, path } of decisionMapArtifacts(documents)) {
    let current: string | undefined;
    try {
      current = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (current !== content) {
      stale.push(relative(ROOT, path).replaceAll('\\', '/'));
    }
  }
  if (stale.length > 0) {
    throw new Error(
      `ADR artifacts are stale or missing:\n${stale
        .map((path) => `- ${path}`)
        .join('\n')}\nRun adr map to regenerate.`
    );
  }
  console.log('ADR decision maps and draft index are current.');
};
