import { readUntil } from "./feed.mjs"
import { chatNamed, machines } from "./world.mjs"

const machineOf = (chat) => `cloud:${chat.project.machine}`
const open = (title) => {
  const chat = chatNamed(title)
  return ["say", `chat ${machineOf(chat)} ${chat.id}`]
}
const prefer = (key, value) => ["say", `prefer ${key} ${JSON.stringify(value)}`]
const inspector = (tab) => prefer("workspace.inspectorTab", storedTab[tab] ?? tab)
const settings = (tab) => ["say", `settings ${tab}`]

const longDraft = Array.from(
  { length: 20 },
  (_, i) => "Draft line " + String(i + 1).padStart(2, "0")
).join("\n")
const doneChat = "Add skin tones to the picker"
const feedPreferences = { "featureFlags.feed": true, "feed.lastSeen": readUntil }

const inspectorTabs = ["info", "harness", "machine", "media", "links", "files"]
const storedTab = { media: "photos" }
const settingsTabs = [
  "account",
  "machines",
  "projects",
  "sandboxes",
  "updates",
  "notifications",
  "shortcuts",
  "agents",
  "plugins",
  "skills",
  "voice",
  "developer"
]

const sheets = {
  "machine-edit": ["machines", "machine"],
  "harness-detail": ["agents", "harness"],
  "skill-create": ["skills", "skill"],
  "skill-edit": ["skills", "editSkill"],
  "skill-import": ["skills", "importSkill"],
  "mcp-editor": ["plugins", "mcp"],
  "cloud-email": ["account", "email"],
  "plugin-install": ["plugins", "pluginInstall"],
  "plugin-account": ["plugins", "pluginAccount"],
  "plugin-account-edit": ["plugins", "pluginEdit"]
}
const settingsPages = (tabs) =>
  Object.fromEntries(
    tabs.map((tab) => [`settings-${tab === "agents" ? "harnesses" : tab}`, [settings(tab)]])
  )
const sheetTours = Object.fromEntries(
  Object.entries(sheets).map(([name, [tab, sheet]]) => [
    `settings-${name}`,
    {
      window: "second",
      fleet: tab === "agents",
      shots: { [`settings-${name}`]: [settings(tab), ["say", `sheet ${sheet}`]] }
    }
  ])
)

const sandboxTour = (name, mode, profile, steps = []) => ({
  machines: Object.fromEntries(machines.map(({ deviceId }) => [deviceId, { sandbox: mode }])),
  shots: {
    [name]: [
      ["press", "Project"],
      ["press", "ledger"],
      ["press", "Machine"],
      ["await", "GPU · At capacity"],
      ["press", profile],
      ...steps
    ]
  }
})
const startSandbox = [
  ["say", "draft Cache prompt prefixes between runs."],
  ["await", "Cache prompt prefixes between runs."],
  ["press", "Send"]
]
const worktreeTour = (mode) => ({
  machines: { "this-mac": { worktree: mode } },
  shots: {
    ["new-worktree-" + mode]: [
      open("Cache prompt prefixes between runs"),
      ["await", mode === "failed" ? "Could not set up worktree" : "Setting up worktree"]
    ]
  }
})

export const tours = {
  chats: {
    preferences: { "workspace.inspectorPresented": true },
    shots: {
      "chat-done": [open(doneChat)],
      ...Object.fromEntries(inspectorTabs.map((tab) => [`inspector-${tab}`, [inspector(tab)]]))
    }
  },
  "chat-states": {
    independent: true,
    preferences: { "workspace.inspectorPresented": true, "workspace.inspectorTab": "info" },
    shots: {
      "chat-working": [open("Cache prompt prefixes between runs"), ["await", "Ran 2 commands"]],
      "chat-question": [open("Fix search for flag emoji")],
      "chat-failed": [open("Add an RSS feed to the blog")],
      "chat-without-inspector": [prefer("workspace.inspectorPresented", false), open(doneChat)]
    }
  },
  "chat-media": {
    size: [1280, 1000],
    preferences: { "workspace.inspectorPresented": true },
    shots: {
      "chat-media": [
        open(doneChat),
        open("Show fan speed in the menu bar"),
        ["await", "Generating image"]
      ]
    }
  },
  "chat-history": {
    preferences: { "workspace.inspectorPresented": true },
    shots: {
      "chat-calls": [
        open(doneChat),
        open("Cache prompt prefixes between runs"),
        ["await", "Ran 2 commands"],
        ["press", "Ran 2 commands"]
      ],
      "chat-read": [["press", "Read search.ts"]],
      "chat-edit": [
        ["press", "Read search.ts"],
        ["press", "Edited cache.ts"]
      ],
      "chat-terminal": [
        ["press", "Edited cache.ts"],
        ["press", "Ran cache tests"]
      ]
    }
  },
  "chat-model": {
    preferences: { "workspace.inspectorPresented": true },
    shots: { "chat-model": [open(doneChat), ["press", "Model"]] }
  },
  "chat-effort": {
    preferences: { "workspace.inspectorPresented": true },
    shots: { "chat-effort": [open(doneChat), ["press", "Model parameters"]] }
  },
  "chat-input": {
    preferences: { "workspace.inspectorPresented": true },
    shots: {
      "chat-find": [open(doneChat), ["say", "find tone"]]
    }
  },
  "chat-draft": {
    preferences: { "workspace.inspectorPresented": true },
    shots: {
      "chat-draft": [
        open(doneChat),
        ["await", "Does search find the variants too?"],
        ["say", "draft " + longDraft],
        ["await", "Draft line 01"]
      ]
    }
  },
  "chat-drafts": {
    preferences: { "workspace.inspectorPresented": true },
    shots: {
      "chat-slash": [
        open(doneChat),
        open("Cache prompt prefixes between runs"),
        ["await", "Ran 2 commands"],
        ["say", "draft /"],
        ["await", "Review the current changes"]
      ],
      "chat-mentions": [["say", "draft @"]]
    }
  },
  "chat-research": {
    preferences: { "workspace.inspectorPresented": true },
    machines: Object.fromEntries(machines.map(({ deviceId }) => [deviceId, { examples: true }])),
    shots: {
      "chat-tools": [
        open(doneChat),
        open("Chart token spend per model"),
        ["await", "Searched code"],
        ["press", "Searched code"]
      ],
      "chat-search": [["press", "Search for token counts"]],
      "chat-web": [
        ["press", "Search for token counts"],
        ["press", "Read the chart guide"]
      ],
      "chat-agent": [
        ["press", "Read the chart guide"],
        ["press", "Waiting for Check usage totals"]
      ]
    }
  },
  "chat-examples": {
    preferences: { "workspace.inspectorPresented": true },
    independent: true,
    machines: Object.fromEntries(machines.map(({ deviceId }) => [deviceId, { examples: true }])),
    shots: {
      "chat-approval": [open(doneChat), open("Fix search for flag emoji"), ["await", "Allow"]],
      "chat-goal": [open("Rotate the TLS certificates"), ["await", "Pause goal"]],
      "chat-todo": [
        open("Redesign the pricing page"),
        ["await", "Progress, 1 of 3 done"],
        ["press", "Progress, 1 of 3 done"]
      ],
      "chat-thinking": [open("Show fan speed in the menu bar"), ["await", "Thinking"]],
      "chat-archived": [
        ["press", "Expand Archived"],
        ["press", "Add an RSS feed to the blog"]
      ]
    }
  },
  "chat-plan": {
    preferences: { "workspace.inspectorPresented": true },
    shots: { "chat-plan": [open("Add rate limiting to the API")] }
  },
  "new-location": {
    shots: {
      "new-project-menu": [["press", "Project"]],
      "new-location-menu": [
        ["press", "emojis"],
        ["press", "Run location"]
      ]
    }
  },
  "new-branch": {
    window: "second",
    shots: {
      "new-branch-menu": [
        settings("projects"),
        ["press", "emojis"],
        ["press", "Base branch"],
        ["await", "Reload Branches"]
      ]
    }
  },
  "new-machine": {
    shots: {
      "new-machine-menu": [
        ["press", "Machine"],
        ["await", "GPU · At capacity"]
      ]
    }
  },
  "new-sandbox-full": sandboxTour("new-sandbox-full", "full", "GPU · At capacity", [
    ["await", "No GPU capacity"]
  ]),
  "new-sandbox-linux": sandboxTour("new-sandbox-linux", "prepared", "Linux"),
  "new-sandbox-progress": sandboxTour("new-sandbox-progress", "progress", "Linux", [
    ...startSandbox,
    ["await", "Starting sandbox"]
  ]),
  "new-sandbox-log": sandboxTour("new-sandbox-log", "progress", "Linux", [
    ...startSandbox,
    ["await", "Starting sandbox"],
    ["press", "Starting sandbox"]
  ]),
  "new-sandbox-failed": sandboxTour("new-sandbox-failed", "failed", "Linux · Private repository", [
    ...startSandbox,
    ["await", "Could not clone"]
  ]),
  "new-worktree-running": worktreeTour("running"),
  "new-worktree-failed": worktreeTour("failed"),
  "new-project": {
    shots: {
      "new-project": [
        ["say", "newproject"],
        ["await", "orchard"]
      ],
      "new-clone": [["press", "Clone Repository…"]]
    }
  },
  "new-folder": {
    shots: {
      "new-folder": [
        ["say", "newproject"],
        ["await", "orchard"],
        ["press", "Choose Folder…"]
      ]
    }
  },
  sharing: { device: "viewer", shots: { "sharing-viewer": [] } },
  "sharing-details": {
    device: "viewer-details",
    shots: { "sharing-details": [["await", "Route"]] }
  },
  simulator: {
    device: "simulator",
    shots: {
      "simulator-device": [["await", "Simulator, iPhone 17"]],
      "simulator-picker": [
        ["press", "Simulator, iPhone 17"],
        ["await", "iPad Air"]
      ]
    }
  },
  "computer-use": {
    previewPermissions: true,
    shots: {
      "computer-use": [open(doneChat), ["say", "computeruse"], ["await", "Allow Computer Use"]]
    }
  },
  panes: {
    preferences: { "workspace.inspectorPresented": true },
    machines: { "this-mac": { panes: true } },
    independent: true,
    shots: {
      "pane-terminal": [open(doneChat), ["press", "Terminal"]],
      "pane-browser": [open(doneChat), ["press", "127.0.0.1"]],
      "pane-editor": [open("Redesign the pricing page"), ["press", "picker.ts"]],
      "pane-tree": [open(doneChat), inspector("files"), ["press", "src"]],
      "pane-changes": [
        open("Fix search for flag emoji"),
        ["press", "Changes"],
        ["await", "picker.ts"]
      ],
      "pane-image": [open(doneChat), ["press", "logo.png"]],
      "pane-video": [open(doneChat), ["press", "Northern.mp4"]]
    }
  },
  "pane-splits": {
    size: [1560, 940],
    preferences: { "workspace.inspectorPresented": false },
    shots: {
      "pane-two": [["say", "split two"], open(doneChat)],
      "pane-three": [open("Chart token spend per model"), ["say", "split three"], open(doneChat)]
    }
  },
  "bot-split": {
    preferences: { "sidebar.mode": "chat" },
    machines: Object.fromEntries(machines.map(({ deviceId }) => [deviceId, { bots: true }])),
    shots: {
      "bots-split": [
        ["await", "Pixel"],
        ["say", "split bot"],
        ["press", "Pixel"]
      ]
    }
  },
  "bot-list": {
    preferences: { "sidebar.mode": "chat" },
    machines: Object.fromEntries(machines.map(({ deviceId }) => [deviceId, { bots: true }])),
    shots: {
      bots: [["await", "Pixel"]],
      "bots-conversation": [
        ["press", "Pixel"],
        ["await", "How is the sidebar review going?"]
      ],
      "bots-edit": [
        ["say", "boteditor Pixel"],
        ["await", "Edit Mascot"]
      ],
      "bots-mascot": [["press", "Edit Mascot"]]
    }
  },
  "bot-create": {
    preferences: { "sidebar.mode": "chat" },
    machines: Object.fromEntries(machines.map(({ deviceId }) => [deviceId, { bots: true }])),
    shots: {
      "bots-new": [
        ["await", "Pixel"],
        ["press", "New Bot"],
        ["await", "Edit Mascot"]
      ]
    }
  },
  sidebar: {
    shots: {
      "new-chat": [],
      "sidebar-machines": [prefer("sidebar.grouping", "machine")],
      "sidebar-projects": [prefer("sidebar.grouping", "project")],
      "sidebar-offline": [
        prefer("sidebar.grouping", "flat"),
        ["cut", "vps"],
        ["say", "disconnect vps"]
      ]
    }
  },
  feed: {
    preferences: feedPreferences,
    shots: {
      "sidebar-feed": [],
      feed: [["press", "Feed"]],
      "feed-thread": [["press", "Show 2 more replies"]]
    }
  },
  "empty-feed": {
    preferences: feedPreferences,
    machines: Object.fromEntries(machines.map(({ deviceId }) => [deviceId, { hasPosts: false }])),
    shots: { "feed-empty": [["press", "Feed"]] }
  },
  settings: {
    window: "second",
    independent: true,
    shots: settingsPages(settingsTabs)
  },
  "settings-general": {
    window: "second",
    size: [1280, 925],
    shots: settingsPages(["general"])
  },
  "settings-empty": {
    window: "second",
    independent: true,
    machines: Object.fromEntries(
      machines.map(({ deviceId }) => [deviceId, { emptySettings: true }])
    ),
    shots: Object.fromEntries(
      Object.entries(settingsPages(["skills", "plugins", "sandboxes"])).map(([name, steps]) => [
        name + "-empty",
        steps
      ])
    )
  },
  "settings-details": {
    window: "second",
    independent: true,
    shots: {
      "settings-project-detail": [settings("projects"), ["press", "emojis"]],
      "settings-project-new": [settings("projects"), ["press", "Add Project"]],
      "settings-plugin-catalog": [settings("plugins"), ["say", "catalog"]],
      "settings-plugin-notebook": [settings("plugins"), ["say", "plugin Notebook"]],
      "settings-sandbox-profile": [settings("sandboxes"), ["say", "profile small"]]
    }
  },
  "settings-harness-accounts": {
    window: "second",
    fleet: true,
    shots: {
      "settings-harness-accounts": [settings("agents"), ["say", "accounts codex"]]
    }
  },
  "settings-sandbox-new": {
    window: "second",
    shots: { "settings-sandbox-new": [settings("sandboxes"), ["press", "Add Profile…"]] }
  },
  "settings-provider-new": {
    window: "second",
    shots: { "settings-provider-new": [settings("sandboxes"), ["press", "Add Provider"]] }
  },
  "settings-providers-empty": {
    window: "second",
    machines: { "this-mac": { withProviders: true } },
    shots: { "settings-providers-empty": [settings("agents"), ["say", "sheet providerList"]] }
  },
  "settings-provider-signin": {
    window: "second",
    machines: { "this-mac": { withProviders: true } },
    shots: {
      "settings-provider-signin": [settings("agents"), ["say", "sheet provider"]]
    }
  },
  "settings-sandbox-login": {
    window: "second",
    machines: Object.fromEntries(
      machines.map(({ deviceId }) => [deviceId, { emptySettings: true }])
    ),
    shots: {
      "settings-sandbox-login": [
        settings("sandboxes"),
        ["press", "Add Provider"],
        ["press", "Orchard"]
      ]
    }
  },
  "settings-image-install": {
    window: "second",
    shots: {
      "settings-image-install": [
        settings("sandboxes"),
        ["say", "profile small"],
        ["press", "Advanced"],
        ["press", "How to start sandboxes faster"]
      ]
    }
  },
  "settings-projects-empty": {
    window: "second",
    machines: Object.fromEntries(
      machines.map(({ deviceId }) => [deviceId, { emptyProjects: true }])
    ),
    independent: true,
    shots: {
      "settings-projects-empty": [settings("projects")],
      "settings-project-new-empty": [settings("projects"), ["press", "Add Project"]]
    }
  },
  ...sheetTours
}
