---
"skillset": patch
---

`skillset lookup locations codex-cli` now lists the marketplace catalogs Codex 0.154.0 reads: the first of `.agents/plugins/marketplace.json`, `.agents/plugins/api_marketplace.json`, `.claude-plugin/marketplace.json` and `.cursor-plugin/marketplace.json` found under the home directory, the working directory, and (when the working directory has none) its Git root.
