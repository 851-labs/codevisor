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

export const tours = {
  chats: {
    preferences: { "workspace.inspectorPresented": true },
    shots: {
      "chat-done": [open(doneChat)],
      ...Object.fromEntries(inspectorTabs.map((tab) => [`inspector-${tab}`, [inspector(tab)]])),
      "chat-working": [inspector("info"), open("Cache prompt prefixes between runs")],
      "chat-media": [open("Show fan speed in the menu bar")],
      "chat-question": [open("Fix search for flag emoji")],
      "chat-failed": [open("Add an RSS feed to the blog")],
      "chat-without-inspector": [prefer("workspace.inspectorPresented", false), open(doneChat)]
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
      ],
      bots: [prefer("sidebar.grouping", "flat"), prefer("sidebar.mode", "chat")]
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
