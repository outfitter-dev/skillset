import type { RequestOrigin } from "./contract";
import type { Measures, MenuReport, Report, Row } from "./compare";

const GROUPS: readonly { readonly origin: RequestOrigin; readonly title: string }[] = [
  { origin: "shared", title: "Shared requests" },
  { origin: "near-miss", title: "Unseen near misses" },
];

/** The first few names and a count of the rest; the report file lists them all. */
function some(names: readonly string[]): string {
  return names.length <= 4 ? names.join(", ") : `${names.slice(0, 4).join(", ")} and ${names.length - 4} more`;
}

function measures(judge: string, value: Measures): string[] {
  const { content, explicitOnly, handoffs, reference, selection } = value;
  return [
    `  ${judge}, ${value.requests} requests`,
    `    1. Top-level selection: ${selection.match} match, ${selection.wrong} wrong, ${selection["not-in-menu"]} not in menu, ` +
      `${selection["explicit-only"]} explicit-only, ${selection.unknown} unknown, ${selection.missing} missing ` +
      `(${selection.ties} ties, ${selection.matchedByTieBreak} matched only by the tie-break)`,
    `    2. Next reference: ${reference.required} needed one: ${reference.reached} reached, ${reference.skipped} right skill without it, ` +
      `${reference.wrong} wrong file, ${reference["not-in-skill"]} not in skill, ${reference.blocked} blocked by selection, ` +
      `${reference.unknown} unknown, ${reference.missing} missing`,
    `    3. Unavailable handoffs: requests that loaded text naming a skill this menu lacks ${handoffs.requests}` +
      (handoffs.skills.length === 0 ? "" : ` (${some(handoffs.skills)})`),
    `    4. Explicit-only: chosen though never offered ${explicitOnly.chosen}, requests that expect one ${explicitOnly.expected}`,
    `    5. Content loaded: menu ${content.menuCharacters} once, entry bodies ${content.entryBodyCharacters}, ` +
      `references ${content.referenceCharacters} characters (${content.unknownRequests} requests unknown and left out)`,
  ];
}

function describeRow(row: Row): string {
  const expect = row.expected.expect;
  const route = expect.kind === "none" ? "none" : `${expect.skill}${expect.reference === undefined ? "" : ` + ${expect.reference}`}`;
  const wanted = row.expected.explicitOnly && expect.kind === "skill" ? `none (${expect.skill} is explicit-only)` : route;
  const chose = row.choice === undefined ? "missing" : row.choice.kind === "skill" ? row.choice.skill : row.choice.kind;
  const file = row.referenceChoice === undefined ? "" : row.referenceChoice.kind === "reference" ? ` + ${row.referenceChoice.path}` : "";
  const tie = row.ties.length > 1 ? ` [tie: ${row.ties.join(", ")}]` : "";
  return `      ${row.request}: wanted ${wanted}, chose ${chose}${file}: ${row.selection}, reference ${row.reference}${tie}`;
}

function menu(report: MenuReport, counts: Report["requests"]): string[] {
  const lines = [
    "",
    `Menu ${report.id} (${report.kind}): ${report.label}`,
    report.source === undefined
      ? "  Not measured from a commit."
      : `  Measured from ${report.source.commit ?? "an unpinned tree"} for ${report.source.target}, content ${report.source.contentHash.slice(0, 12)}.`,
    `  Size: ${report.size.skills} skills, ${report.size.offered} offered, ${report.size.menuCharacters} menu characters. ` +
      `Explicit-only and left off the menu: ${report.size.explicitOnly.join(", ") || "none"}.`,
    `  Stale handoffs in the text: ${report.handoffs.length === 0 ? "none" : report.handoffs.map(({ names, reference, skill }) => `${skill}${reference === undefined ? "" : `/${reference}`} names ${some(names)}`).join("; ")}.`,
  ];
  if (report.unmappedSkills.length > 0) lines.push(`  Baseline skills the mapping does not place: ${report.unmappedSkills.join(", ")}.`);
  for (const { origin, title } of GROUPS) {
    if (counts[origin] === 0) continue;
    const expected = report.expectedContent[origin];
    lines.push(
      "",
      ` ${title}`,
      `  Expected routes would load: menu ${expected.menuCharacters} once, entry bodies ${expected.entryBodyCharacters}, references ${expected.referenceCharacters} characters.`
    );
    for (const judge of report.judges) {
      lines.push(...measures(`${judge.judge} (${judge.kind})`, judge.groups[origin]));
      const failed = judge.rows.filter((row) => row.origin === origin && (row.selection !== "match" || !["not-required", "reached"].includes(row.reference)));
      lines.push(...failed.map(describeRow));
    }
    for (const pair of report.agreement.filter(({ group }) => group === origin)) {
      lines.push(`  ${pair.judges.join(" and ")} chose the same on ${pair.same}, differently on ${pair.different}, and ${pair.incomparable} cannot be compared.`);
    }
  }
  return lines;
}

/** A plain-text reading of the report. Each measure stays on its own line; nothing is totalled. */
export function renderReport(report: Report): string {
  return [
    "Catalog route comparison",
    report.simulation.statement,
    `Baseline menu: ${report.baseline}. Requests: ${report.requests.shared} shared, ${report.requests["near-miss"]} unseen near misses.`,
    ...report.menus.flatMap((entry) => menu(entry, report.requests)),
    "",
  ].join("\n");
}
