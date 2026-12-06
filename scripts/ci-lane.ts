/**
 * CI lane selection (SET-928).
 *
 * A ready pull request that changes only `@skillset/legend` runs the short
 * `bun run check:legend` inside the required `check` job instead of the full
 * `bun run check`. Every other event (merge queue, push to main, manual
 * dispatch) never calls this script and always runs the full gate, so the
 * merge queue's candidate commit is still what qualifies a merge.
 *
 * Selection fails closed: an empty diff, an unreadable path or anything
 * outside the legend package selects the full lane.
 */

export type CiLane = "full" | "legend";

const LEGEND_PREFIX = "packages/legend/";
/** A Changeset entry rides along with a package change; the `changeset` job validates it. */
const CHANGESET_ENTRY = /^\.changeset\/(?!README\.md$)[^/]+\.md$/u;

export function selectLane(changedPaths: readonly string[]): CiLane {
  const paths = changedPaths.map((path) => path.trim()).filter(Boolean);
  if (!paths.some((path) => path.startsWith(LEGEND_PREFIX))) return "full";
  return paths.every((path) => path.startsWith(LEGEND_PREFIX) || CHANGESET_ENTRY.test(path))
    ? "legend"
    : "full";
}

if (import.meta.main) {
  const [flag, file] = Bun.argv.slice(2);
  if (flag !== "--changed-files" || file === undefined) {
    console.error("usage: bun scripts/ci-lane.ts --changed-files <file of changed paths, one per line>");
    process.exit(2);
  }
  console.log(selectLane((await Bun.file(file).text()).split("\n")));
}
