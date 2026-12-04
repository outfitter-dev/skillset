export const hostCatalogVersion = 1;

export const hostLocationFields = [
  "session",
  "workspace",
  "worktree",
  "window",
  "tab",
  "pane",
  "thread",
  "path",
  "socket",
] as const;

export type HostLocationField = (typeof hostLocationFields)[number];
export type HostMarker = string | Readonly<{ name: string; equals: string }>;

export interface HostFact {
  readonly id: string;
  readonly markers: readonly HostMarker[];
  readonly fields: Readonly<
    Partial<Record<HostLocationField, string | readonly string[]>>
  >;
  readonly hides?: readonly string[];
  readonly evidence: Readonly<{
    source: string;
    revision?: string;
    status: "inherited";
  }>;
}

// Order is the presentation order used when multiple markers coexist.
// The inherited evidence records the original observation's authority. Fixture
// parity does not verify a currently installed host or the liveness of its IDs.
export const hostFacts: readonly HostFact[] = [
  {
    id: "t3code",
    markers: ["T3CODE_THREAD_ID", "T3CODE_PROJECT_ROOT"],
    fields: {
      path: ["T3CODE_WORKTREE_PATH", "T3CODE_PROJECT_ROOT"],
      thread: "T3CODE_THREAD_ID",
    },
    evidence: {
      source: "pingdotgg/t3code",
      revision: "737afe24",
      status: "inherited",
    },
  },
  {
    id: "conductor",
    markers: ["CONDUCTOR_IS_LOCAL", "CONDUCTOR_WORKSPACE_PATH"],
    fields: {
      path: "CONDUCTOR_WORKSPACE_PATH",
      session: "CONDUCTOR_SESSION_ID",
      workspace: "CONDUCTOR_WORKSPACE_NAME",
    },
    evidence: { source: "Conductor documentation", status: "inherited" },
  },
  {
    id: "superset",
    markers: ["SUPERSET_TERMINAL_ID", "SUPERSET_PANE_ID"],
    fields: {
      pane: ["SUPERSET_TERMINAL_ID", "SUPERSET_PANE_ID"],
      path: "SUPERSET_WORKSPACE_PATH",
      tab: "SUPERSET_TAB_ID",
      workspace: "SUPERSET_WORKSPACE_ID",
    },
    evidence: {
      source: "superset-sh/superset",
      revision: "4cc2e792",
      status: "inherited",
    },
  },
  {
    id: "orca",
    markers: [
      "ORCA_PANE_KEY",
      "ORCA_AGENT_PANE",
      { equals: "Orca", name: "TERM_PROGRAM" },
    ],
    fields: {
      pane: ["ORCA_PANE_KEY", "ORCA_AGENT_PANE"],
      tab: "ORCA_TAB_ID",
      workspace: "ORCA_WORKSPACE_ID",
      worktree: "ORCA_WORKTREE_ID",
    },
    evidence: {
      source: "stablyai/orca",
      revision: "f138493b",
      status: "inherited",
    },
  },
  {
    id: "vibe-kanban",
    markers: ["VIBE_KANBAN_TERMINAL", "VK_WORKSPACE_ID"],
    fields: {
      workspace: "VK_WORKSPACE_ID",
    },
    evidence: {
      source: "BloopAI/vibe-kanban",
      revision: "08064e0",
      status: "inherited",
    },
  },
  {
    id: "crystal",
    markers: ["CRYSTAL_SESSION_ID"],
    fields: {
      pane: "CRYSTAL_PANEL_ID",
      path: "WORKTREE_PATH",
      session: "CRYSTAL_SESSION_ID",
    },
    evidence: {
      source: "stravu/crystal",
      revision: "1e18e0b",
      status: "inherited",
    },
  },
  {
    id: "nimbalyst",
    markers: ["NIMBALYST_HISTORY_BOOTSTRAPPED"],
    fields: {},
    evidence: {
      source: "nimbalyst/nimbalyst",
      revision: "b04bc37",
      status: "inherited",
    },
  },
  {
    id: "sculptor",
    markers: ["SCULPT_WORKSPACE_ID"],
    fields: {
      workspace: "SCULPT_WORKSPACE_ID",
    },
    evidence: {
      source: "imbue-ai/sculptor",
      revision: "70c03bb",
      status: "inherited",
    },
  },
  {
    id: "apple-terminal",
    markers: [{ equals: "Apple_Terminal", name: "TERM_PROGRAM" }],
    fields: {
      tab: "TERM_SESSION_ID",
    },
    evidence: {
      source: "Apple Terminal local observation",
      status: "inherited",
    },
  },
  {
    id: "iterm",
    markers: ["ITERM_SESSION_ID"],
    fields: {
      pane: "ITERM_SESSION_ID",
    },
    evidence: {
      source: "gnachman/iTerm2",
      revision: "89f43db",
      status: "inherited",
    },
  },
  {
    id: "ghostty",
    markers: [
      "GHOSTTY_SURFACE_ID",
      "GHOSTTY_RESOURCES_DIR",
      { equals: "ghostty", name: "TERM_PROGRAM" },
    ],
    fields: {
      pane: "GHOSTTY_SURFACE_ID",
    },
    evidence: {
      source: "ghostty-org/ghostty",
      revision: "c7f68a7",
      status: "inherited",
    },
  },
  {
    id: "wezterm",
    markers: ["WEZTERM_PANE"],
    fields: {
      pane: "WEZTERM_PANE",
      socket: "WEZTERM_UNIX_SOCKET",
    },
    evidence: {
      source: "wezterm/wezterm",
      revision: "e68a8ec",
      status: "inherited",
    },
  },
  {
    id: "kitty",
    markers: ["KITTY_WINDOW_ID"],
    fields: {
      socket: "KITTY_LISTEN_ON",
      window: "KITTY_WINDOW_ID",
    },
    evidence: {
      source: "kovidgoyal/kitty",
      revision: "44ac686",
      status: "inherited",
    },
  },
  {
    id: "alacritty",
    markers: ["ALACRITTY_WINDOW_ID"],
    fields: {
      socket: "ALACRITTY_SOCKET",
      window: "ALACRITTY_WINDOW_ID",
    },
    evidence: {
      source: "alacritty/alacritty",
      revision: "aecf0f6",
      status: "inherited",
    },
  },
  {
    id: "warp",
    markers: [
      "WARP_IS_LOCAL_SHELL_SESSION",
      { equals: "WarpTerminal", name: "TERM_PROGRAM" },
    ],
    fields: {
      session: "WARP_TERMINAL_SESSION_UUID",
    },
    evidence: {
      source: "warpdotdev/warp",
      revision: "2d5398a",
      status: "inherited",
    },
  },
  {
    id: "rex",
    markers: ["REX_BLOCK"],
    fields: {
      pane: "REX_BLOCK",
      session: "REX_SESSION",
      socket: "REX_SERVER",
    },
    evidence: {
      source: "Rex documentation and local observation",
      status: "inherited",
    },
  },
  {
    id: "cmux",
    markers: ["CMUX_SURFACE_ID"],
    fields: {
      pane: "CMUX_SURFACE_ID",
      socket: "CMUX_SOCKET_PATH",
      workspace: "CMUX_WORKSPACE_ID",
    },
    hides: ["ghostty"],
    evidence: {
      source: "manaflow-ai/cmux",
      revision: "f2d22e3d",
      status: "inherited",
    },
  },
  {
    id: "vscode",
    markers: ["VSCODE_INJECTION", { equals: "vscode", name: "TERM_PROGRAM" }],
    fields: {
      socket: "VSCODE_IPC_HOOK_CLI",
    },
    evidence: {
      source: "microsoft/vscode",
      revision: "c4fab9a0d2",
      status: "inherited",
    },
  },
  {
    id: "zed",
    markers: ["ZED_TERM", { equals: "zed", name: "TERM_PROGRAM" }],
    fields: {},
    evidence: {
      source: "zed-industries/zed",
      revision: "dd34370114",
      status: "inherited",
    },
  },
  {
    id: "jetbrains",
    markers: [{ equals: "JetBrains-JediTerm", name: "TERMINAL_EMULATOR" }],
    fields: {
      session: "TERM_SESSION_ID",
    },
    evidence: {
      source: "JetBrains/intellij-community",
      revision: "fbd47e7274",
      status: "inherited",
    },
  },
  {
    id: "herdr",
    markers: [
      "HERDR_PANE_ID",
      "HERDR_ENV",
      { equals: "herdr", name: "TERM_PROGRAM" },
    ],
    fields: {
      pane: "HERDR_PANE_ID",
      session: "HERDR_SESSION",
      socket: "HERDR_SOCKET_PATH",
      tab: "HERDR_TAB_ID",
      workspace: "HERDR_WORKSPACE_ID",
    },
    evidence: { source: "herdr", revision: "ee5bfb5", status: "inherited" },
  },
  {
    id: "zellij",
    markers: ["ZELLIJ_SESSION_NAME", "ZELLIJ"],
    fields: {
      pane: "ZELLIJ_PANE_ID",
      session: "ZELLIJ_SESSION_NAME",
    },
    evidence: {
      source: "zellij-org/zellij",
      revision: "8727668",
      status: "inherited",
    },
  },
  {
    id: "screen",
    markers: ["STY"],
    fields: {
      session: "STY",
      window: "WINDOW",
    },
    evidence: {
      source: "GNU screen local observation",
      revision: "4.00.03",
      status: "inherited",
    },
  },
  {
    id: "tmux",
    markers: ["TMUX", "TMUX_PANE"],
    fields: {
      pane: "TMUX_PANE",
    },
    evidence: { source: "tmux/tmux", revision: "a73616d", status: "inherited" },
  },
];
