# Catalog route fixture

An invented kitchen catalog for the catalog route comparison tests and the example in the development guide. The sizes are made up and no file here was measured from a real workspace.

- `kitchen-v1.menu.json` is the baseline menu of nine skills.
- `kitchen-v2.menu.json` is the same catalog after six skills were merged, split or removed.
- `kitchen-v2-terse.menu.json` is a candidate: the second menu with shorter descriptions, which nobody has built.
- `kitchen-v2.mapping.json` says where each baseline skill went in both later menus.
- `shared.requests.json` and `near-misses.requests.json` hold the requests, written against the baseline. The id of a shared request comes from its prompt, so change both together.
