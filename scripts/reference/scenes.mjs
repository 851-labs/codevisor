import { chatNamed } from "./world.mjs"

const machineOf = (chat) => `cloud:${chat.project.machine}`
const open = (title) => {
  const chat = chatNamed(title)
  return ["say", `chat ${machineOf(chat)} ${chat.id}`]
}
const prefer = (key, value) => ["say", `prefer ${key} ${JSON.stringify(value)}`]
const inspector = (tab) => prefer("workspace.inspectorTab", storedTab[tab] ?? tab)
const settings = (tab) => ["say", `settings ${tab}`]

const doneChat = "Add skin tones to the picker"

const inspectorTabs = ["info", "harness", "machine", "media", "links", "files"]
const storedTab = { media: "photos" }
const settingsTabs = [
  "account",
  "machines",
  "projects",
  "sandboxes",
  "general",
  "updates",
  "notifications",
  "shortcuts",
  "agents",
  "plugins",
  "skills",
  "voice",
  "developer"
]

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
  settings: {
    window: "second",
    shots: Object.fromEntries(settingsTabs.map((tab) => [`settings-${tab}`, [settings(tab)]]))
  }
}
