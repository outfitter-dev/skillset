import type { ResolvedWrite } from "../../src/emit/project";

export const write = (
  partial: Partial<ResolvedWrite> & {
    path: string;
  }
): ResolvedWrite => ({
  changed: true,
  content: "new\n",
  existing: null,
  kind: "file",
  ...partial,
});
