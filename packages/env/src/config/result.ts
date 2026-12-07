/** Minimal result type shared across the engine. */

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });

export const err = <T>(...errors: readonly string[]): Result<T> => ({
  errors,
  ok: false,
});
