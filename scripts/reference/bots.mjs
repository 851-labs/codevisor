import { ago, demoId, projects } from "./world.mjs"

const cast = [
  [
    "Pixel",
    "sunny",
    "beanie",
    "specs",
    "inProgress",
    "The small portraits are in place. I’m checking the light and dark versions now."
  ],
  ["Orbit", "mint", "antennae", "none", "waitingForUser", "Should I keep the original shortcuts?"],
  ["Scout", "lilac", "crown", "none", "unread", "All checks passed."],
  ["Bramble", "tomato", "none", "shades", "idle", "The new icons are ready."],
  ["Echo", "sky", "party", "none", "errored", "The build stopped while compiling the preview."],
  ["Reed", "lime", "none", "specs", "idle", ""],
  ["Pip", "ruby", "none", "none", "idle", ""]
]

const bots = cast.map(([name, color, hat, eyewear, state, reply], index) => {
  const machine = index < 4 ? "this-mac" : "mac-studio"
  const project = projects.find((candidate) => candidate.machine === machine)
  const record = {
    id: demoId(800 + index),
    name,
    serverId: "server-" + machine,
    symbolName: "",
    harnessId: "codex",
    mascot: { color, hat, eyewear, hatColor: "auto", eyewearColor: "auto" },
    sessionId: demoId(810 + index),
    workspaceId: demoId(820 + index),
    projectId: project.id,
    rootPath: "/sample/bots/" + name,
    projects: [],
    isArchived: name === "Pip",
    createdAt: ago(600 + index)
  }
  return { record, project, state, reply, position: "ffffffffffff" + String(index + 1) }
})

export const botsOn = (machine) =>
  machine.bots ? bots.filter((bot) => bot.project.machine === machine.deviceId) : []
export const botChats = (machine) =>
  botsOn(machine).map(({ record, project, state, reply, position }) => ({
    id: record.sessionId,
    workspaceId: record.workspaceId,
    harness: record.harnessId,
    project,
    position,
    archived: record.isArchived,
    title: record.name,
    state,
    botReply: reply
  }))
export const conversation = (chat) => ({
  messages: chat.botReply
    ? ["How is the sidebar review going?", chat.botReply].map((text, i) => ({
        id: demoId(Number(chat.id.slice(-12)) * 10 + i),
        sessionId: chat.id,
        sequence: i + 1,
        sender: i === 0 ? "user" : "bot",
        text,
        createdAt: ago(75 - i * 15)
      }))
    : [],
  hasMore: false,
  working: chat.state === "inProgress"
})

const speaker = ({ record }) => ({
  kind: "bot",
  name: record.name,
  botId: record.id,
  agentId: record.sessionId
})
const threadId = demoId(840)
const lastMessage = {
  id: demoId(841),
  threadId,
  sequence: 1,
  from: speaker(bots[1]),
  text: "The new icons are ready to review.",
  createdAt: ago(30)
}
export function botThreads(machine, path) {
  const bot = botsOn(machine).find(
    ({ record }) => path.toLowerCase() === "/v1/bots/" + record.id + "/threads"
  )
  if (bot)
    return bot.record.name === "Pixel"
      ? [{ threadId, participants: bots.slice(0, 2).map(speaker), lastMessage }]
      : []
  if (machine.bots && path.toLowerCase() === "/v1/threads/" + threadId + "/messages")
    return { messages: [lastMessage], hasMore: false }
  return undefined
}
