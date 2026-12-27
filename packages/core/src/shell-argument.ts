/** Quote one argument for a POSIX shell when it holds more than plain path characters. */
export function quoteShellArgument(value: string): string {
  if (/^[%+,./:=@A-Z_a-z0-9-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}
