---
"skillset": patch
---

Import now refuses, before claiming any destination, a skill whose `evals/evals.json` does not match Skillset's portable eval declaration. Before, such a plugin or skill was imported and then failed the first build.
