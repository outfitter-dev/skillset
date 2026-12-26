import { CatalogRouteError, type Mapping, type Menu, type RouteRequest } from "./contract";
import { resolveDestinations, type ResolvedMenu } from "./mapping";

export interface MenuInput {
  readonly baseline: string;
  readonly mappings: readonly Mapping[];
  readonly menus: readonly Menu[];
  readonly requests: readonly RouteRequest[];
}

export interface PlacedMenu {
  readonly menu: Menu;
  readonly resolved: ResolvedMenu;
}

/** Resolve every menu against the baseline, after checking that the inputs name each other. */
export function resolveMenus({ baseline: id, mappings, menus, requests }: MenuInput): readonly PlacedMenu[] {
  const baseline = menus.find((menu) => menu.id === id);
  if (baseline === undefined) throw new CatalogRouteError(`catalog-routes: the requests are written against menu \`${id}\`, which was not given`);
  const repeated = menus.find((menu, index) => menus.findIndex((other) => other.id === menu.id) !== index);
  if (repeated !== undefined) throw new CatalogRouteError(`catalog-routes: two menus are called \`${repeated.id}\``);
  // A mapping may place a menu that this run leaves out, and an expectation for that menu is still well named.
  const named = new Set([...menus.map((menu) => menu.id), ...mappings.flatMap(({ to }) => to)]);
  for (const request of requests) {
    const stray = Object.keys(request.authored).find((menu) => !named.has(menu));
    if (stray !== undefined) throw new CatalogRouteError(`catalog-routes: request \`${request.id}\` has an expectation for menu \`${stray}\`, which no given menu or mapping names`);
  }
  return menus.map((menu) => ({ menu, resolved: resolveDestinations(requests, baseline, menu, mappings) }));
}
