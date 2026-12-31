/** Separate managed roots let scoped builds retire a catalog without touching the other scope. */
export const MCP_WORKSPACE_ROOT = "mcp/workspace";
export const MCP_PLUGINS_ROOT = "mcp/plugins";

export const MCP_OUTPUT_ROOTS = [
  { label: "compile.mcp.workspace", path: MCP_WORKSPACE_ROOT, scope: "repo" },
  { label: "compile.mcp.plugins", path: MCP_PLUGINS_ROOT, scope: "plugins" },
] as const;
