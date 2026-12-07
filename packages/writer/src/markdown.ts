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

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Ranges covered by fenced code blocks, fence lines included. A fence closes
 * on a line of the same character at least as long; an unclosed fence runs to
 * the end of the text, as in CommonMark.
 */
const fencedSpans = (text: string): Span[] => {
  const spans: Span[] = [];
  let open: { readonly start: number; readonly fence: string } | undefined;
  for (let at = 0; at < text.length; ) {
    const newline = text.indexOf("\n", at);
    const next = newline === -1 ? text.length : newline + 1;
    const line = text.slice(at, next).replace(/\r?\n$/, "");
    const fence = FENCE.exec(line)?.[1];
    if (open === undefined) {
      if (fence !== undefined && !(fence.startsWith("`") && line.slice(line.indexOf(fence) + fence.length).includes("`"))) {
        open = { fence, start: at };
      }
    } else if (
      fence !== undefined &&
      fence[0] === open.fence[0] &&
      fence.length >= open.fence.length &&
      line.trim() === fence
    ) {
      spans.push({ end: next, start: open.start });
      open = undefined;
    }
    at = next;
  }
  if (open !== undefined) spans.push({ end: text.length, start: open.start });
  return spans;
};

/**
 * Line-anchored occurrences outside fenced code: a marker counts only as a
 * whole line, and markers shown inside a code example are not markers.
 */
const lineOffsets = (text: string, marker: string): number[] => {
  const fenced = fencedSpans(text);
  const offsets: number[] = [];
  for (let at = text.indexOf(marker); at !== -1; at = text.indexOf(marker, at + 1)) {
    const lineStart = at === 0 || text[at - 1] === "\n";
    const after = text.slice(at + marker.length, at + marker.length + 2);
    const lineEnd = after === "" || after.startsWith("\n") || after === "\r\n";
    const inFence = fenced.some((span) => at >= span.start && at < span.end);
    if (lineStart && lineEnd && !inFence) offsets.push(at);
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
/**
 * Accepts `result` only when the block reads back as one block: a body or a
 * document that leaves a code fence open would hide the end marker.
 */
const readable = (result: string, markers: BlockMarkers): EditResult => {
  const check = findBlock(result, markers);
  return typeof check === "object"
    ? { ok: true, text: result }
    : { error: "the block would sit inside an unclosed code fence", ok: false };
};

export const setManagedBlock = (
  text: string | null,
  markers: BlockMarkers,
  body: string | null
): EditResult => {
  if (
    body !== null &&
    (lineOffsets(body, markers.start).length > 0 || lineOffsets(body, markers.end).length > 0)
  ) {
    return { error: "the body contains one of its own marker lines", ok: false };
  }
  const current = text ?? "";
  const span = findBlock(current, markers);
  if (typeof span === "string") return { error: span, ok: false };
  if (span === undefined) {
    if (body === null) return { ok: true, text: current };
    const lead = current === "" ? "" : current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    return readable(`${current}${lead}${block(markers, body)}\n`, markers);
  }
  if (body !== null) {
    return readable(`${current.slice(0, span.start)}${block(markers, body)}${current.slice(span.end)}`, markers);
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
