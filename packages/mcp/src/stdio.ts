import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import {
  serveStdio,
  StdioServerTransport,
} from "@modelcontextprotocol/server/stdio";

import type { Catalog } from "./catalog";
import { serverFactory } from "./server";

// Legacy stdio has no HTTP headers and carries serverInfo only on initialization.
// Preserve the SDK's response, including its modern protocol metadata.
class ReleaseTransport extends StdioServerTransport {
  readonly #release: Catalog["release"];
  constructor(release: Catalog["release"]) {
    super();
    this.#release = release;
  }
  override send(message: JSONRPCMessage): Promise<void> {
    const extra = { "sh.skillset/release": this.#release };
    if ("result" in message) {
      const { result } = message;
      return super.send({
        ...message,
        result: { ...result, _meta: { ...result._meta, ...extra } },
      });
    }
    if ("error" in message) {
      const { data } = message.error;
      const context =
        data && typeof data === "object" && !Array.isArray(data)
          ? data
          : { detail: data };
      return super.send({
        ...message,
        error: { ...message.error, data: { ...context, ...extra } },
      });
    }
    return super.send(message);
  }
}

export const serveCatalogStdio = async (
  catalog: Catalog,
  authorize?: () => Promise<boolean>
) => {
  if (authorize && !(await authorize())) {
    throw new Error("Catalog access denied");
  }
  return serveStdio(serverFactory(catalog, authorize !== undefined), {
    transport: new ReleaseTransport(catalog.release),
  });
};
