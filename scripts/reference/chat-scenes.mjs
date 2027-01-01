import { chatNamed } from "./world.mjs"
const machineOf = (chat) => `cloud:${chat.project.machine}`
export const open = (title) => {
  const chat = chatNamed(title)
  return ["say", `chat ${machineOf(chat)} ${chat.id}`]
}
const longDraft = Array.from(
  { length: 20 },
  (_, i) => "Draft line " + String(i + 1).padStart(2, "0")
).join("\n")
export const doneChat = "Add skin tones to the picker"
const loadedChat = [
  open("Cache prompt prefixes between runs"),
  open(doneChat),
  ["await", "Does search find the variants too?"]
]
const recovery = (state, steps) => ({
  preferences: { "workspace.inspectorPresented": true },
  machines: { "this-mac": { recovery: state } },
  shots: { ["chat-" + state]: steps }
})

export const chatScenes = {
  "chat-offline": recovery("offline", [
    ...loadedChat,
    ["cut", "this-mac"],
    ["say", "disconnect this-mac"]
  ]),
  "chat-reconnecting": recovery("reconnecting", loadedChat),
  "chat-syncing": recovery("syncing", loadedChat),
  "chat-older": recovery("older", [...loadedChat, ["say", "older"]]),
  "chat-empty": recovery("empty", [open("Cache prompt prefixes between runs"), open(doneChat)]),
  "chat-removed": recovery("removed", [["say", "split removed"], open(doneChat)]),
  "inspector-family": {
    preferences: { "workspace.inspectorPresented": true },
    machines: { "this-mac": { family: true } },
    shots: { "inspector-family": [open(doneChat), open("Chart token spend per model")] }
  },
  "inspector-activity": {
    preferences: { "workspace.inspectorPresented": true },
    machines: { "this-mac": { inspection: true }, "mac-studio": { inspection: true } },
    shots: {
      "inspector-mirrors": [open(doneChat), open("Redesign the pricing page")],
      "inspector-pr": [open("Fix search for flag emoji")],
      "inspector-automation": [open("Show fan speed in the menu bar"), ["await", "Clock · timer"]]
    }
  },
  "inspector-index": {
    preferences: { "workspace.inspectorPresented": true },
    machines: { "this-mac": { inspection: true } },
    shots: {
      "inspector-tasks": [
        open(doneChat),
        open("Cache prompt prefixes between runs"),
        ["await", "Ran 2 commands"],
        ["await", "Rebuild index"]
      ],
      "inspector-output": [
        ["press", "Rebuild index"],
        ["await", "Checking the index"]
      ]
    }
  },
  "chat-draft": {
    preferences: { "workspace.inspectorPresented": true },
    shots: {
      "chat-draft": [...loadedChat, ["say", "draft " + longDraft], ["await", "Draft line 01"]]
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
  }
}
