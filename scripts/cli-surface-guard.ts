import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { gitSafeEnv } from "../apps/skillset/src/git-env";
import { RETIRED_CLI_COMMANDS, RETIRED_CLI_FLAGS } from "./cli-contract";
import { scanSkillFamilyCli } from "./skill-family-cli";
import { validateCliContractParity } from "./cli-contract-parity";

export interface CliSurfaceViolation {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export function buildDirectRetiredSurfacePatterns(
  commands: readonly string[],
  flags: readonly string[]
): readonly RegExp[] {
  const commandAlternation = commands.map(escapeRegExp).join("|");
  const flagAlternation = flags.map(escapeRegExp).join("|");
  return [
    new RegExp(`(?:^|[^\\w.-])(?:skillset|cli\\.ts)\\s+(?:${commandAlternation})(?![-\\w])`, "u"),
    new RegExp(`\\bbun run skillset:(?:${commandAlternation})(?![-\\w])`, "u"),
    new RegExp(`(?:^|[^\\w-])(?:${flagAlternation})(?![-\\w])`, "u"),
  ];
}

const RETIRED_SURFACE = [
  ...buildDirectRetiredSurfacePatterns(RETIRED_CLI_COMMANDS, RETIRED_CLI_FLAGS),
  /\b(?:build|diff)(?:\/|,\s*and\s+)verify\b/u,
  /(?:^|[^\w.-])(?:skillset|cli\.ts)\s+(?:build|diff|list|explain|check|new|change\s+add)\b[^`\n;&|]*--scope\b/u,
  /\b(?:doctor\/explain|explain\/doctor)\b/u,
  /\bSKILLSET_TRY_[A-Z_]+\b/u,
  /["'`]skillset: [^"'`\n]*\btry\b/u,
  /["'`]try (?:command|config|failed|latest|passed|plugin|run|status|tail|list)\b/u,
] as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const EXCLUDED = [
  ".agents/",
  ".claude/",
  ".cursor/",
  ".changeset/",
  ".skillset/changes/",
  "docs/adrs/",
  "docs/development/package-ownership.md",
  "docs/reference/cli-flags.md",
  "apps/cli/CHANGELOG.md",
  "apps/skillset/CHANGELOG.md",
  "scripts/cli-contract.ts",
  "scripts/cli-surface-guard.ts",
  "scripts/migrate-workspace-state.ts",
  "scripts/publish.ts",
] as const;

export function isCliSurfacePath(path: string): boolean {
  if (path.includes("/__tests__/") || path.startsWith("scripts/__tests__/")) return false;
  if (EXCLUDED.some((prefix) => path === prefix || path.startsWith(prefix))) return false;
  if (path === ".envrc" || path.endsWith("/.envrc") || path.endsWith(".envrc.example")) return true;
  return /\.(?:json|md|ts|yaml|yml)$/u.test(path);
}

export function scanCliSurface(file: string, content: string): readonly CliSurfaceViolation[] {
  return content.split(/\r?\n/u).flatMap((text, index) =>
    RETIRED_SURFACE.some((pattern) => pattern.test(text)) && !allowedRetiredFlagUse(file, text)
      ? [{ file, line: index + 1, text: text.trim() }]
      : []
  );
}

function allowedRetiredFlagUse(file: string, text: string): boolean {
  if (file.startsWith(".skillset/skills/skillset-adrs/scripts/")) return true;
  if (
    (file === "scripts/npm-bootstrap.ts" || file === "scripts/public-closure-guard.ts") &&
    /^\s*"--dry-run",?\s*$/u.test(text)
  ) {
    return true;
  }
  let remainder = text
    .replace(/\bnpm (?:install|i) --global\b/gu, "npm install")
    .replace(/\bbun add --global\b/gu, "bun add")
    .replace(/"bun", "add", "--global"/gu, '"bun", "add"');
  if (
    file === "docs/development/package-releases.md" ||
    file === "scripts/package-metadata.ts" ||
    file === "scripts/npm-bootstrap.ts"
  ) {
    remainder = remainder
      .replace(/\bbun pm pack --dry-run\b/gu, "bun pm pack")
      .replace(/"bun", "pm", "pack", "--dry-run"/gu, '"bun", "pm", "pack"')
      .replace(/"npm", "pack", "--dry-run"/gu, '"npm", "pack"');
  }
  return remainder !== text && !RETIRED_SURFACE.some((pattern) => pattern.test(remainder));
}

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

async function gitFiles(root: string): Promise<readonly string[]> {
  const proc = Bun.spawn(["git", "ls-files"], {
    cwd: root,
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`git ls-files failed: ${stderr.trim()}`);
  return stdout.split("\n").filter(Boolean);
}

export async function collectCliSurfaceViolations(root: string): Promise<readonly CliSurfaceViolation[]> {
  const files = (await gitFiles(root)).filter(isCliSurfacePath);
  const violations: CliSurfaceViolation[] = [];
  for (const file of files) {
    const path = `${root}/${file}`;
    if (!existsSync(path)) continue;
    const content = await Bun.file(path).text();
    violations.push(...scanCliSurface(file, content), ...scanSkillFamilyCli(file, content));
  }
  return violations;
}

async function main(): Promise<void> {
  const violations = await collectCliSurfaceViolations(rootDir);
  const parityViolations = validateCliContractParity();
  if (violations.length > 0) {
    console.error(`skillset: CLI surface guard found ${violations.length} surface violation(s):`);
    for (const violation of violations) {
      console.error(`  ${violation.file}:${violation.line}: ${violation.text}`);
    }
  }
  if (parityViolations.length > 0) {
    console.error(`skillset: CLI contract parity found ${parityViolations.length} violation(s):`);
    for (const violation of parityViolations) {
      console.error(`  [${violation.surface}] ${violation.message}`);
    }
  }
  if (violations.length > 0 || parityViolations.length > 0) {
    process.exit(1);
  }
  console.error(`skillset: CLI surface guard scanned tracked files; final vocabulary and contract parity are clean`);
}

if (import.meta.main) main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
