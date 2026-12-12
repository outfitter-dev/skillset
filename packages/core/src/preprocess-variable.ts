type Variable =
  | { readonly kind: "arguments" | "parent" | "skillset" | "this" }
  | { readonly kind: "explicit"; readonly value: string };

/** Token ownership is lexical. Files beside an author or partial cannot shadow variables. */
export const classifyPreprocessVariable = (
  key: string,
  variables: Readonly<Record<string, string>> | undefined
): Variable | undefined => {
  if (key.startsWith("this.")) {
    return { kind: "this" };
  }
  if (variables && Object.hasOwn(variables, key)) {
    const value = variables[key];
    if (value !== undefined) {
      return { kind: "explicit", value };
    }
  }
  if (key.startsWith("skillset.")) {
    return { kind: "skillset" };
  }
  if (key.startsWith("parent.")) {
    return { kind: "parent" };
  }
  if (key.startsWith("$ARGUMENTS")) {
    return { kind: "arguments" };
  }
  return undefined;
};
