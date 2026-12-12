---
"@skillset/core": patch
---

Keep shared provider marketplace catalogs out of a local plugin's generated bundle paths when author metadata attributes catalog render evidence to that plugin. Marketplace checks now agree with the build lock while the catalog retains its separate workspace ownership record, without hiding nested plugin resources that happen to use a marketplace filename.
