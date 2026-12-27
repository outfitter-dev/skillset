/** One changed region: lines `[beforeStart, beforeEnd)` became `[afterStart, afterEnd)`. */
export interface LineChange {
  readonly afterEnd: number;
  readonly afterStart: number;
  readonly beforeEnd: number;
  readonly beforeStart: number;
}

const CONTEXT_LINES = 3;
/** Past this many table cells, a changed region is reported as one replacement. */
const MAX_TABLE_CELLS = 4_000_000;

/** Changed regions between two line lists, in order and never touching. */
export function diffLines(
  before: readonly string[],
  after: readonly string[]
): readonly LineChange[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }
  if (start === beforeEnd && start === afterEnd) return [];

  const rows = beforeEnd - start;
  const columns = afterEnd - start;
  if (rows * columns > MAX_TABLE_CELLS) {
    return [{ afterEnd, afterStart: start, beforeEnd, beforeStart: start }];
  }

  // lengths[row * width + column] is the longest common subsequence of the
  // region's remaining lines from that row and column on.
  const width = columns + 1;
  const lengths = new Uint32Array((rows + 1) * width);
  const lengthAt = (row: number, column: number): number => lengths[row * width + column] ?? 0;
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      lengths[row * width + column] = before[start + row] === after[start + column]
        ? lengthAt(row + 1, column + 1) + 1
        : Math.max(lengthAt(row + 1, column), lengthAt(row, column + 1));
    }
  }

  const changes: LineChange[] = [];
  let row = 0;
  let column = 0;
  while (row < rows || column < columns) {
    if (row < rows && column < columns && before[start + row] === after[start + column]) {
      row += 1;
      column += 1;
      continue;
    }
    const beforeStart = start + row;
    const afterStart = start + column;
    while (
      (row < rows || column < columns) &&
      !(row < rows && column < columns && before[start + row] === after[start + column])
    ) {
      if (column >= columns || (row < rows && lengthAt(row + 1, column) >= lengthAt(row, column + 1))) row += 1;
      else column += 1;
    }
    changes.push({ afterEnd: start + column, afterStart, beforeEnd: start + row, beforeStart });
  }
  return changes;
}

/**
 * Unified diff of one text file, in the form `git apply` and `patch -p1` read.
 * Returns an empty string when the texts are equal.
 */
export function unifiedDiff(path: string, before: string, after: string): string {
  const beforeLines = splitLines(before);
  const afterLines = splitLines(after);
  const changes = diffLines(beforeLines, afterLines);
  if (changes.length === 0) return "";

  const output = [`--- a/${path}`, `+++ b/${path}`];
  for (const hunk of groupHunks(changes)) {
    const first = hunk[0];
    const last = hunk.at(-1);
    if (first === undefined || last === undefined) continue;
    const lead = Math.min(CONTEXT_LINES, first.beforeStart);
    const trail = Math.min(CONTEXT_LINES, beforeLines.length - last.beforeEnd);
    const beforeStart = first.beforeStart - lead;
    const afterStart = first.afterStart - lead;
    output.push(
      `@@ -${hunkRange(beforeStart, last.beforeEnd + trail)} +${hunkRange(afterStart, last.afterEnd + trail)} @@`
    );
    let cursor = beforeStart;
    for (const change of hunk) {
      pushLines(output, " ", beforeLines.slice(cursor, change.beforeStart));
      pushLines(output, "-", beforeLines.slice(change.beforeStart, change.beforeEnd));
      pushLines(output, "+", afterLines.slice(change.afterStart, change.afterEnd));
      cursor = change.beforeEnd;
    }
    pushLines(output, " ", beforeLines.slice(cursor, last.beforeEnd + trail));
  }
  return `${output.join("\n")}\n`;
}

/** Lines keep their newline, so a missing final newline is a difference. */
function splitLines(text: string): readonly string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function pushLines(output: string[], marker: string, lines: readonly string[]): void {
  for (const line of lines) {
    if (line.endsWith("\n")) output.push(`${marker}${line.slice(0, -1)}`);
    else output.push(`${marker}${line}`, "\\ No newline at end of file");
  }
}

function hunkRange(start: number, end: number): string {
  const count = end - start;
  return `${count === 0 ? start : start + 1},${count}`;
}

/** Changes whose context would touch or overlap share one hunk. */
function groupHunks(changes: readonly LineChange[]): readonly (readonly LineChange[])[] {
  const hunks: LineChange[][] = [];
  for (const change of changes) {
    const current = hunks.at(-1);
    const previous = current?.at(-1);
    if (current !== undefined && previous !== undefined && change.beforeStart - previous.beforeEnd <= CONTEXT_LINES * 2) {
      current.push(change);
    } else {
      hunks.push([change]);
    }
  }
  return hunks;
}
