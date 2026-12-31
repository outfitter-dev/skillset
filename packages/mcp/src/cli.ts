import { parseArgs } from "node:util";

import { hostHeaderValidationResponse } from "@modelcontextprotocol/server";

import { renderDirectory } from "./directory";
import { filesystemCatalog } from "./filesystem";
import { createSkillsetHandler, isCollection } from "./http";
import { serveCatalogStdio } from "./stdio";

const usage =
  "Usage: bun run skillset:serve <manifest.json> [--http /gh/<owner>/<repo> [--port <0-65535>]]";

const main = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { short: "h", type: "boolean" },
      http: { type: "string" },
      port: { type: "string" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const [file] = positionals;
  const route = values.http;
  const port = values.port ?? "0";
  if (
    !file ||
    positionals.length !== 1 ||
    (route !== undefined && !isCollection(route)) ||
    (route === undefined && values.port !== undefined) ||
    !/^\d{1,5}$/u.test(port) ||
    Number(port) > 65_535
  ) {
    throw new Error(usage);
  }
  const catalog = await filesystemCatalog(file);
  if (route === undefined) {
    await serveCatalogStdio(catalog);
    return;
  }
  const hostname = "127.0.0.1";
  const server = Bun.serve({
    fetch: (request, listener) =>
      hostHeaderValidationResponse(request, [hostname]) ??
      createSkillsetHandler({
        page: (path, snapshot) =>
          renderDirectory(path, snapshot, new URL(path, listener.url)),
        source: (collection) =>
          Promise.resolve(collection === route ? catalog : undefined),
      }).fetch(request),
    hostname,
    port: Number(port),
  });
  console.error(new URL(route, server.url).href);
};

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : usage);
    process.exitCode = 1;
  }
}
