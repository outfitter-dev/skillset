export const FOREIGN_TEMPLATE_MARKDOWN = [
  "Mustache: {{user.name}} / {{ user.name }}",
  "{{#.}}{{.}}{{/.}}{{^.}}empty{{/.}}",
  "{{#if user}}Hello {{user.name}}{{/if}}",
  '{{#if (eq user.role "admin")}}Hello{{/if}}',
  "{{#each users}}{{#if active}}{{{name}}} {{ profile.name }}{{else}}inactive{{/if}}{{/each}}",
  "Jinja: {% if user %}{{ user.name }}{% endif %}",
  `GitHub: \${{ github.actor }}`,
  "",
  "```jsx",
  '<div style={{ color: "red" }} />',
  "```",
  "",
].join("\n");
