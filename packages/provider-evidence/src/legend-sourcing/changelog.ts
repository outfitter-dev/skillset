/**
 * Reads a vendor's changelog: a Markdown file with one `## <version>` heading
 * per release and a bullet per change. It is the dated record of what a vendor
 * says changed in each release, for providers whose app cannot be read.
 *
 * A changelog is prose. A note is kept as the vendor wrote it and is never
 * turned into a fact; the code spans in it are listed so a reader can find the
 * releases that mention a name such as `hooks.json`.
 */
import { compareVersions } from "./history";

export interface ChangelogNote {
  readonly text: string;
  /** The distinct code spans in the note, in the order they appear. */
  readonly mentions: readonly string[];
}

export interface ChangelogRelease {
  readonly version: string;
  /** The day in the heading, when the heading has one. `YYYY-MM-DD`. */
  readonly released?: string;
  readonly notes: readonly ChangelogNote[];
}

/**
 * `## 1.5.25`, `## [1.5.25] - 2026-12-05`, `## v1.5.25 (2026-12-05)`. Markdown
 * lets a heading start with up to three spaces, and vendors do write that.
 */
const HEADING =
  /^ {0,3}##\s+\[?v?([0-9][0-9A-Za-z.+_-]{0,63}?)\]?(?:\s*(?:-|–|\()\s*([0-9]{4}-[0-9]{2}-[0-9]{2})\)?)?\s*$/;

const BULLET = /^[-*]\s+(.*)$/;

const CONTINUATION = /^\s{2,}\S/;

const CODE_SPAN = /`([^`\n]+)`/g;

const NOTE_LIMIT = 4000;

const mentionsIn = (text: string): string[] => [
  ...new Set([...text.matchAll(CODE_SPAN)].flatMap(([, span]) => span ?? [])),
];

const note = (text: string): ChangelogNote => ({
  mentions: mentionsIn(text),
  text,
});

interface OpenRelease {
  readonly version: string;
  readonly released: string | undefined;
  readonly notes: string[];
}

const close = ({ notes, released, version }: OpenRelease): ChangelogRelease => {
  const parsed = notes.map((text) => note(text.slice(0, NOTE_LIMIT)));
  return released === undefined
    ? { notes: parsed, version }
    : { notes: parsed, released, version };
};

/**
 * Returns the releases newest first. Text outside a release section, and text
 * in a section that is not a bullet, is ignored. A version that appears twice
 * is an error, because a note could then not be tied to one release.
 */
export const parseChangelog = (markdown: string): ChangelogRelease[] => {
  const releases: OpenRelease[] = [];
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const [, version, released] = HEADING.exec(line) ?? [];
    if (version !== undefined) {
      releases.push({ notes: [], released, version });
      continue;
    }
    const current = releases.at(-1);
    if (current === undefined) continue;
    if (/^ {0,3}#{1,2}\s/.test(line)) {
      throw new Error(`changelog: unreadable release heading: ${line.trim()}`);
    }
    const [, bullet] = BULLET.exec(line) ?? [];
    if (bullet !== undefined) {
      current.notes.push(bullet.trim());
    } else if (CONTINUATION.test(line) && current.notes.length > 0) {
      const last = current.notes.length - 1;
      current.notes[last] = `${current.notes[last]} ${line.trim()}`;
    }
  }
  const seen = new Set<string>();
  for (const { version } of releases) {
    if (seen.has(version)) {
      throw new Error(`changelog: release ${version} appears twice`);
    }
    seen.add(version);
  }
  return releases
    .map(close)
    .toSorted((left, right) => compareVersions(right.version, left.version));
};

export interface ChangelogMention {
  readonly version: string;
  readonly released?: string;
  readonly text: string;
}

/** Every note that names `mention` in a code span, oldest release first. */
export const releasesMentioning = (
  releases: readonly ChangelogRelease[],
  mention: string
): ChangelogMention[] =>
  releases
    .toSorted((left, right) => compareVersions(left.version, right.version))
    .flatMap(({ notes, released, version }) =>
      notes
        .filter(({ mentions }) => mentions.includes(mention))
        .map(({ text }) =>
          released === undefined
            ? { text, version }
            : { released, text, version }
        )
    );
