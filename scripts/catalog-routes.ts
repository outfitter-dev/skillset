import { runCatalogRoutes } from "./catalog-routes/cli";
import { CatalogRouteError } from "./catalog-routes/contract";

try {
  console.log(await runCatalogRoutes(process.argv.slice(2)));
} catch (error) {
  if (!(error instanceof CatalogRouteError)) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
