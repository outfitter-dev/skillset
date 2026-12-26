import type { RequestOrigin } from "./contract";
import { isNewlyHidden, isNewlyOffered } from "./exposure";
import type { ExpectedContent, ExposureReport, Measures, MenuReport, Report, Row } from "./report";

const GROUPS: readonly { readonly origin: RequestOrigin; readonly title: string }[] = [
  { origin: "shared", title: "Shared requests" },
  { origin: "near-miss", title: "Unseen near misses" },
];

/** The first few names and a count of the rest; the report file lists them all. */
function some(names: readonly string[]): string {
  return names.length <= 4 ? names.join(", ") : `${names.slice(0, 4).join(", ")} and ${names.length - 4} more`;
}

/** The sums count a file once for every request that loads it, so the size without repeats stands beside them. */
function loaded({ entryBodyCharacters, menuCharacters, oncePerGroup, referenceCharacters }: ExpectedContent): string {
  return `menu ${menuCharacters} characters once, entry bodies ${entryBodyCharacters} and references ${referenceCharacters} with a file counted once per request, ` +
    `or ${oncePerGroup.entryBodyCharacters} and ${oncePerGroup.referenceCharacters} with a file counted once per group`;
}

function measures(judge: string, value: Measures): string[] {
  const { content, explicitOnly, handoffs, reference, selection } = value;
  return [
    `  ${judge}, ${value.requests} requests`,
    `    1. Top-level selection: ${selection.match} match, ${selection.wrong} wrong, ${selection["not-in-menu"]} not in menu, ${selection["newly-offered"]} newly offered, ${selection["newly-hidden"]} newly hidden, ` +
      `${selection["explicit-only"]} explicit-only, ${selection.unknown} unknown, ${selection.missing} missing ` +
      `(${selection.ties} ties, ${selection.matchedByTieBreak} matched only by the tie-break)`,
    `    2. Next reference: ${reference.required} needed one: ${reference.reached} reached, ${reference.skipped} right skill without it, ` +
      `${reference.wrong} wrong file, ${reference["not-in-skill"]} not in skill, ${reference.blocked} blocked by selection, ` +
      `${reference.unknown} unknown, ${reference.missing} missing (${reference.ties} ties, ${reference.reachedByTieBreak} reached only by the tie-break)`,
    `    3. Unavailable handoffs: requests that loaded text naming a skill this menu lacks ${handoffs.requests}` +
      (handoffs.skills.length === 0 ? "" : ` (${some(handoffs.skills)})`) +
      `, requests whose loaded text is unknown ${handoffs.unknownRequests}`,
    `    4. Explicit-only: chosen though never offered ${explicitOnly.chosen}, requests that expect one ${explicitOnly.expected}, ` +
      `requests that expect one this menu now offers ${explicitOnly.newlyOffered}, requests that expect one the baseline offers ${explicitOnly.newlyHidden}`,
    `    5. Content loaded: ${loaded(content)} (${content.unknownRequests} requests unknown and left out)`,
  ];
}

function describeRow(row: Row): string {
  const expect = row.expected.expect;
  const route = expect.kind === "none" ? "none" : `${expect.skill}${expect.reference === undefined ? "" : ` + ${expect.reference}`}`;
  const wanted = isNewlyHidden(row.expected) && expect.kind === "skill" ? `none (${expect.skill} is explicit-only here, offered in the baseline)`
    : row.expected.explicitOnly && expect.kind === "skill" ? `none (${expect.skill} is explicit-only)`
    : isNewlyOffered(row.expected) ? `${route} (explicit-only in the baseline, offered here)`
    : route;
  const chose = row.choice === undefined ? "missing" : row.choice.kind === "skill" ? row.choice.skill : row.choice.kind;
  const file = row.referenceChoice === undefined ? "" : row.referenceChoice.kind === "reference" ? ` + ${row.referenceChoice.path}` : "";
  const tie = (row.ties.length > 1 ? ` [tie: ${row.ties.join(", ")}]` : "") +
    (row.referenceTies.length > 1 ? ` [reference tie: ${row.referenceTies.join(", ")}]` : "");
  return `      ${row.request}: wanted ${wanted}, chose ${chose}${file}: ${row.selection}, reference ${row.reference}${tie}`;
}

function exposure(title: string, { requests, skills }: ExposureReport): string {
  const named = (names: readonly string[], separator: string) => (names.length === 0 ? "" : ` (${names.join(separator)})`);
  return `  ${title}: ${skills.length} skills${named(skills.map(({ skill, to }) => `${skill} as ${to.join(", ")}`), "; ")}, ` +
    `${requests.length} requests${named(requests, ", ")}.`;
}

function menu(report: MenuReport, counts: Report["requests"]): string[] {
  const lines = [
    "",
    `Menu ${report.id} (${report.kind}): ${report.label}`,
    report.source === undefined
      ? "  Not measured: this is a proposal nobody has built, so its sizes are estimates."
      : `  Measured from ${report.source.commit === undefined ? "a working tree that no commit fixes" : `commit ${report.source.commit}`} for ${report.source.target}, content ${report.source.contentHash.slice(0, 12)}.`,
    `  Size: ${report.size.skills} skills, ${report.size.offered} offered, ${report.size.menuCharacters} menu characters. ` +
      `Explicit-only and left off the menu: ${report.size.explicitOnly.join(", ") || "none"}.`,
    `  Stale handoffs in the text: ${report.handoffs.length === 0 ? "none" : report.handoffs.map(({ names, reference, skill }) => `${skill}${reference === undefined ? "" : `/${reference}`} names ${some(names)}`).join("; ")}.`,
  ];
  lines.push(exposure("Explicit-only in the baseline and offered here", report.newlyOffered));
  lines.push(exposure("Offered in the baseline and explicit-only here", report.newlyHidden));
  if (report.droppedFiles.length > 0) {
    const dropped = report.droppedFiles.map(({ reference, request, skill }) => `${request} no longer needs ${skill}/${reference}`);
    lines.push(`  Files dropped by a request's own destination: ${dropped.join("; ")}.`);
  }
  if (report.unmappedSkills.length > 0) lines.push(`  Baseline skills the mapping does not place: ${report.unmappedSkills.join(", ")}.`);
  for (const { origin, title } of GROUPS) {
    if (counts[origin] === 0) continue;
    const expected = report.expectedContent[origin];
    lines.push(
      "",
      ` ${title}`,
      `  Expected routes would load: ${loaded(expected)}.`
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
    `Inputs by SHA-256: ${report.inputs.map(({ file, kind, sha256 }) => `${kind} ${file} ${sha256.slice(0, 12)}`).join(", ")}.`,
    ...report.menus.flatMap((entry) => menu(entry, report.requests)),
    "",
  ].join("\n");
}
