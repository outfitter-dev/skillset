---
"skillset": patch
---

Refuse new adoptions before any write when either skill or plugin coalescing would retain more than 200 decisions. Existing receipts remain readable, and accepted reports continue to retain every decision in JSON and Markdown without truncation. Explain that `--adopt` can reduce selected skill candidates but cannot exclude managed plugins, which require isolated smaller survey workspaces.
