---
"skillset": patch
---

Keep document variables, partials and foreign templates distinct during preprocessing. A sibling file cannot hide a reserved variable, and missing fields report the original token and source path. Paired Mustache and Handlebars section tags in Markdown stay literal during import and build while Skillset still validates the references inside them.

Treat Cursor `.mdc` rules as Markdown. Track project-agent dependencies using the enabled outputs and effective prompts so an unused partial no longer causes a false change or a missing-file error.
