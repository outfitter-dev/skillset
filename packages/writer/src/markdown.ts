/**
 * Owns one marked block inside a Markdown file a person also edits. Only the
 * text between the two markers changes; everything outside stays byte for byte.
 */
import type { EditResult } from "./json";

export interface BlockMarkers {
  readonly start: string;
  readonly end: string;
}

/** `<!-- skillset:managed:start <id> -->` and its matching end line. */
export const defaultMarkers = (id: string): BlockMarkers => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    throw new Error(`not a block id: ${JSON.stringify(id)}`);
  }
  return {
    end: `<!-- skillset:managed:end ${id} -->`,
    start: `<!-- skillset:managed:start ${id} -->`,
  };
};

interface Span {
  readonly start: number;
  readonly end: number;
}

/** Line-anchored occurrences: a marker counts only as a whole line. */
const lineOffsets = (text: string, marker: string): number[] => {
  const offsets: number[] = [];
  for (let at = text.indexOf(marker); at !== -1; at = text.indexOf(marker, at + 1)) {
    const lineStart = at === 0 || text[at - 1] === "\n";
    const after = text.slice(at + marker.length, at + marker.length + 2);
    const lineEnd = after === "" || after.startsWith("\n") || after === "\r\n";
    if (lineStart && lineEnd) offsets.push(at);
  }
  return offsets;
};

const findBlock = (text: string, markers: BlockMarkers): Span | undefined | string => {
  const starts = lineOffsets(text, markers.start);
  const ends = lineOffsets(text, markers.end);
  if (starts.length === 0 && ends.length === 0) return undefined;
  const [start] = starts;
  const [end] = ends;
  if (starts.length !== 1 || ends.length !== 1 || start === undefined || end === undefined) {
    return "the block markers appear more than once or without a partner";
  }
  if (end < start) return "the end marker comes before the start marker";
  return { end: end + markers.end.length, start };
};

const block = (markers: BlockMarkers, body: string): string =>
  `${markers.start}\n${body.endsWith("\n") || body === "" ? body : `${body}\n`}${markers.end}`;

/**
 * Sets the block's body, or removes the block when `body` is null. A missing
 * block is appended after a blank line. `text` is null for a file that does
 * not exist yet.
 */
export const setManagedBlock = (
  text: string | null,
  markers: BlockMarkers,
  body: string | null
): EditResult => {
  const current = text ?? "";
  const span = findBlock(current, markers);
  if (typeof span === "string") return { error: span, ok: false };
  if (span === undefined) {
    if (body === null) return { ok: true, text: current };
    const lead = current === "" ? "" : current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    return { ok: true, text: `${current}${lead}${block(markers, body)}\n` };
  }
  if (body !== null) {
    return {
      ok: true,
      text: `${current.slice(0, span.start)}${block(markers, body)}${current.slice(span.end)}`,
    };
  }
  const before = current.slice(0, span.start);
  let after = current.slice(span.end).replace(/^\r?\n/, "");
  // Drop the blank line the block was set apart with, so removal leaves one.
  if (before.endsWith("\n\n") && (after === "" || after.startsWith("\n"))) {
    after = after === "" ? "" : after.slice(1);
    return { ok: true, text: after === "" ? before.slice(0, -1) : `${before}${after}` };
  }
  return { ok: true, text: `${before}${after}` };
};

/** The block's current body, undefined when absent, or an error. */
export const readManagedBlock = (
  text: string,
  markers: BlockMarkers
): { readonly body: string | undefined } | { readonly error: string } => {
  const span = findBlock(text, markers);
  if (typeof span === "string") return { error: span };
  if (span === undefined) return { body: undefined };
  return { body: text.slice(span.start + markers.start.length, span.end - markers.end.length).replace(/^\r?\n/, "") };
};
