import { createMcpHandler } from "@modelcontextprotocol/server";

import type { Catalog, CatalogSource } from "./catalog";
import { renderDirectory } from "./directory";
import { serverFactory } from "./server";

export const isCollection = (path: string) =>
  /^\/gh\/[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[\w.-]{1,100}$/iu.test(path) &&
  !path.endsWith("/.") &&
  !path.endsWith("/..");

interface HandlerOptions {
  readonly source: CatalogSource;
  /** Applied before resolving a collection, including browser visits and probes. */
  readonly authorize?: (
    request: Request,
    collection: string
  ) => Promise<boolean>;
  readonly page?: (collection: string, catalog: Catalog) => string;
}

const browserVisit = (headers: Headers) => {
  const accepted = new Set(
    (headers.get("accept") ?? "")
      .toLowerCase()
      .split(",")
      .filter((value) => !/(?:^|;)\s*q=0(?:\.0*)?\s*(?:;|$)/u.test(value))
      .map((value) => value.split(";")[0]?.trim())
  );
  return (
    accepted.has("text/html") &&
    !accepted.has("text/event-stream") &&
    !headers.has("mcp-protocol-version") &&
    !headers.has("mcp-method") &&
    !headers.has("mcp-session-id") &&
    !headers.has("last-event-id")
  );
};

const reply = (response: Response, catalog?: Catalog) => {
  const headers = new Headers(response.headers);
  headers.append("Vary", "Accept");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  if (catalog) {
    headers.set("Skillset-Version", catalog.release.version);
    headers.set("Skillset-Commit", catalog.release.commit);
  }
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
};
const missing = () =>
  reply(new Response("Collection not found", { status: 404 }));

/** Route to one complete snapshot per request, with no sessions or server-side writes. */
export const createSkillsetHandler = ({
  source,
  authorize,
  page = renderDirectory,
}: HandlerOptions) => ({
  fetch: async (request: Request): Promise<Response> => {
    const { origin, pathname } = new URL(request.url);
    const caller = request.headers.get("origin");
    if (caller !== null && caller !== origin) {
      return reply(new Response("Origin denied", { status: 403 }));
    }
    if (!isCollection(pathname)) {
      return missing();
    }
    let catalog: Catalog | undefined;
    try {
      if (authorize && !(await authorize(request, pathname))) {
        return reply(new Response("Access denied", { status: 403 }));
      }
      catalog = await source(pathname);
      if (!catalog) {
        return missing();
      }
      if (request.method === "GET" && browserVisit(request.headers)) {
        return reply(
          new Response(page(pathname, catalog), {
            headers: {
              "Content-Security-Policy":
                "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
              "Content-Type": "text/html; charset=utf-8",
              "Referrer-Policy": "no-referrer",
            },
          }),
          catalog
        );
      }
      if (request.method !== "POST") {
        return reply(
          new Response("Use POST for MCP requests", {
            headers: {
              Allow: "GET, POST",
              "Content-Type": "text/plain; charset=utf-8",
            },
            status: 405,
          }),
          catalog
        );
      }
      const handler = createMcpHandler(
        serverFactory(catalog, authorize !== undefined),
        { maxSubscriptions: 0 }
      );
      try {
        return reply(await handler.fetch(request), catalog);
      } finally {
        await handler.close();
      }
    } catch {
      return reply(
        new Response("Collection unavailable", { status: 503 }),
        catalog
      );
    }
  },
});
