---
"@skillset/core": patch
---

Keep document variables, partials and foreign templates distinct during preprocessing. A sibling file cannot hide a reserved variable, and missing fields report the original token and source path. Paired Mustache and Handlebars section tags in Markdown stay literal during import and build while Skillset still validates the references inside them.
