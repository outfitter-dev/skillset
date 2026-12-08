/**
 * TOML basic strings share JSON's escape grammar, except DEL (U+007F):
 * JSON permits it raw, TOML 1.0 forbids it unescaped.
 */
export const tomlString = (value: string): string =>
  JSON.stringify(value).replaceAll("\u007F", "\\u007F");
