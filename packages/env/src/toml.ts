import { Temporal } from "@js-temporal/polyfill";
import { parse } from "toml";
import { z } from "zod";

const table = z.custom<Record<string, unknown>>(
  (value) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
);

/** Retain TOML date/time types consistently, including Node without Temporal. */
export const parseToml = (text: string): Record<string, unknown> => {
  const value: unknown = parse(text, { temporal: Temporal, useTemporal: true });
  return table.parse(value);
};
