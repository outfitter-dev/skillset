import { SkillSchema } from "@modelcontextprotocol/core/ext/skills";
import type {
  Skill,
  SkillResourceEntry,
} from "@modelcontextprotocol/core/ext/skills";
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import type { SkillReadResult } from "@modelcontextprotocol/server/ext/skills";
import { getStandardCompatibilityEntry } from "@skillset/provider-evidence/standard-compatibility";
import {
  isMcpRelease,
  isMcpResourceSegment,
  isPortableSkillDeclaration,
  isSchemaRecord,
  sortSchemaRecord,
} from "@skillset/schema";
import type { McpRelease } from "@skillset/schema";

const { limits } = getStandardCompatibilityEntry("mcp-skills-extension");
const prefix = "skill://skills/";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export interface Catalog {
  readonly release: McpRelease;
  readonly skills: Skill[];
  readonly read: (uri: string) => Promise<SkillReadResult | undefined>;
}
export type CatalogSource = (
  collection: string
) => Promise<Catalog | undefined>;
type ReadBytes = (
  file: SkillResourceEntry,
  segments: readonly string[]
) => Promise<Uint8Array>;

export const sha256 = async (bytes: Uint8Array) => {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return `sha256:${Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("")}`;
};

export const decodeObject = (bytes: Uint8Array): Record<string, unknown> => {
  const value: unknown = JSON.parse(decoder.decode(bytes));
  if (typeof value !== "object" || !value || Array.isArray(value)) {
    throw new Error("Expected a JSON object");
  }
  return value as Record<string, unknown>;
};

// Derive paths only from canonical inventory entries. Never resolve a request as a file.
const resourceSegments = (uri: string) => {
  if (!uri.startsWith(prefix)) {
    throw new Error("Invalid catalog URI");
  }
  const segments = uri
    .slice("skill://".length)
    .split("/")
    .map((part) => {
      const decoded = decodeURIComponent(part);
      if (
        !isMcpResourceSegment(decoded) ||
        encodeURIComponent(decoded) !== part
      ) {
        throw new Error("Unsafe catalog path");
      }
      return decoded;
    });
  if (segments.length < 3) {
    throw new Error("Missing skill directory");
  }
  return segments;
};

interface Primary {
  readonly frontmatter: Skill["frontmatter"];
  readonly inventory: ReadonlySet<string>;
}

const canonicalFrontmatter = (value: Skill["frontmatter"]) =>
  isSchemaRecord(value) ? JSON.stringify(sortSchemaRecord(value)) : undefined;

// Use the same Markdown parser a client uses, on demand. The SDK also computes
// the primary digest so there is no second hash or extra storage request.
const resourceDigest = async (bytes: Uint8Array, primary?: Primary) => {
  if (!primary) {
    return sha256(bytes);
  }
  const { frontmatter, resources } = await skillEntry(
    primary.frontmatter.name,
    {
      "SKILL.md": bytes,
    }
  );
  if (
    resources === "dynamic" ||
    canonicalFrontmatter(frontmatter) !==
      canonicalFrontmatter(primary.frontmatter)
  ) {
    throw new Error("Inconsistent primary frontmatter");
  }
  return resources[0]?.digest;
};

const toContent = (
  bytes: Uint8Array,
  uri: string,
  primary: boolean
): SkillReadResult => {
  if (!bytes.includes(0)) {
    try {
      const text = decoder.decode(bytes);
      return {
        mimeType: uri.endsWith(".md") ? "text/markdown" : "text/plain",
        text,
      };
    } catch {
      // Opaque files are served byte-for-byte. A published SKILL.md must be UTF-8.
    }
  }
  if (primary) {
    throw new Error("Invalid skill Markdown");
  }
  return { bytes, mimeType: "application/octet-stream" };
};

export const openCatalog = (
  manifest: Uint8Array,
  readBytes: ReadBytes
): Catalog => {
  const {
    version,
    commit,
    schemaVersion,
    skills: entries,
  } = decodeObject(manifest);
  const release = { commit, version };
  if (
    schemaVersion !== 1 ||
    !isMcpRelease(release) ||
    !Array.isArray(entries) ||
    !entries.length
  ) {
    throw new Error("Invalid Skillset catalog manifest");
  }
  const primaries = new Map<string, Primary>();
  const files = new Map<
    string,
    { file: SkillResourceEntry; segments: string[] }
  >();
  const skills = entries.map((candidate: unknown) => {
    const skill = SkillSchema.parse(candidate);
    const { uri, frontmatter, resources } = skill;
    const root = uri.slice(0, -"SKILL.md".length);
    if (
      !uri.endsWith("/SKILL.md") ||
      !isPortableSkillDeclaration(
        frontmatter,
        resourceSegments(uri).at(-2) ?? ""
      ) ||
      primaries.has(uri)
    ) {
      throw new Error("Invalid or duplicate skill identity");
    }
    if (
      resources === "dynamic" ||
      resources.length > limits.maxResourcesPerSkill
    ) {
      throw new Error("Expected a bounded static skill inventory");
    }
    const seen = new Set<string>();
    let size = 0;
    for (const file of resources) {
      if (
        !file.uri.startsWith(root) ||
        seen.has(file.uri) ||
        !Number.isSafeInteger(file.size) ||
        file.size < 0 ||
        !/^sha256:[a-f0-9]{64}$/u.test(file.digest)
      ) {
        throw new Error("Invalid skill resource");
      }
      size += file.size;
      const prior = files.get(file.uri);
      if (
        prior &&
        (prior.file.digest !== file.digest || prior.file.size !== file.size)
      ) {
        throw new Error("Conflicting nested resource");
      }
      files.set(file.uri, { file, segments: resourceSegments(file.uri) });
      seen.add(file.uri);
    }
    if (size > limits.maxTotalResourceBytesPerSkill || !seen.has(uri)) {
      throw new Error("Incomplete or oversized skill inventory");
    }
    primaries.set(uri, { frontmatter, inventory: seen });
    return skill;
  });
  // A file can belong to several flat entries. Each enclosing published skill
  // must account for it, regardless of the order of entries in the manifest.
  for (const uri of files.keys()) {
    for (
      let end = uri.lastIndexOf("/");
      end >= prefix.length;
      end = uri.lastIndexOf("/", end - 1)
    ) {
      const primary = primaries.get(`${uri.slice(0, end)}/SKILL.md`);
      if (primary && !primary.inventory.has(uri)) {
        throw new Error("Incomplete nested resource inventory");
      }
    }
  }
  return {
    read: async (uri) => {
      const entry = files.get(uri);
      if (!entry) {
        return;
      }
      try {
        const primary = primaries.get(uri);
        const bytes = await readBytes(entry.file, entry.segments);
        if (
          bytes.byteLength === entry.file.size &&
          (await resourceDigest(bytes, primary)) === entry.file.digest
        ) {
          return toContent(bytes, uri, primary !== undefined);
        }
      } catch {
        // Avoid returning storage keys and local paths in protocol errors.
      }
      throw new Error("Resource unavailable or failed integrity verification");
    },
    release,
    skills,
  };
};
