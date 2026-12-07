/**
 * TOML parsing through Bun's built-in parser.
 *
 * Climb's engine used a patched smol-toml; Bun's parser handles the patched
 * multiline-string case correctly, so the package needs no TOML dependency.
 * Date and time values come back as Temporal objects (`Instant`, `PlainDate`,
 * `PlainTime`, `PlainDateTime`), which are not plain tables, so code that
 * refuses to carry non-plain values keeps refusing them.
 */
export const parseToml = (text: string): Record<string, unknown> => Bun.TOML.parse(text) as Record<string, unknown>;
