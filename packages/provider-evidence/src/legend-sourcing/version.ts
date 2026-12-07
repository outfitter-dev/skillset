/**
 * Reads the current release version of a provider from the pointer the
 * providers legend records for it. One fetch per provider, no app installed.
 */

export interface VersionPointer {
  readonly via: "json" | "npm" | "script" | "text";
  readonly locator: string;
  readonly field?: string;
}

export interface SourcingResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export type SourcingFetch = (url: string) => Promise<SourcingResponse>;

/** A fetched body is untrusted, so a version must look like one to be kept. */
const VERSION = /^[0-9][0-9A-Za-z.+_-]{0,63}$/;

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

const versionUrl = ({ locator, via }: VersionPointer): string => {
  if (via !== "npm") return locator;
  if (!NPM_NAME.test(locator)) {
    throw new Error(`not an npm package name: ${locator}`);
  }
  return `https://registry.npmjs.org/${locator}/latest`;
};

const readField = (body: string, field: string): unknown => {
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  return Object.entries(parsed).find(([key]) => key === field)?.[1];
};

const candidate = (
  pointer: VersionPointer,
  body: string,
  scriptPattern: RegExp | undefined
): unknown => {
  switch (pointer.via) {
    case "npm": {
      return readField(body, "version");
    }
    case "json": {
      if (pointer.field === undefined) {
        throw new Error("a json version pointer needs a field");
      }
      return readField(body, pointer.field);
    }
    case "text": {
      return body.trim();
    }
    case "script": {
      if (scriptPattern === undefined) {
        throw new Error("a script version pointer needs an adapter pattern");
      }
      return scriptPattern.exec(body)?.[1];
    }
    default: {
      const unhandled: never = pointer.via;
      throw new Error(`unknown version pointer: ${String(unhandled)}`);
    }
  }
};

/**
 * `scriptPattern` is the provider adapter's pattern for a `script` pointer.
 * Its first capture group is the version.
 */
export const resolveReleaseVersion = async (
  pointer: VersionPointer,
  fetcher: SourcingFetch,
  scriptPattern?: RegExp
): Promise<string> => {
  const url = versionUrl(pointer);
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const version = candidate(pointer, await response.text(), scriptPattern);
  if (typeof version !== "string" || !VERSION.test(version)) {
    throw new Error(`${url} did not yield a version`);
  }
  return version;
};
