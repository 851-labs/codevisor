import { ago, chatNamed, demoId } from "./world.mjs"

const thisMac = { machineId: "server-this-mac", name: "This Mac" }
const chart = chatNamed("Chart token spend per model")
const cache = chatNamed("Cache prompt prefixes between runs")
const fan = chatNamed("Show fan speed in the menu bar")

export const family = [
  {
    ...chart,
    id: demoId(103),
    workspaceId: demoId(603),
    position: "0002",
    title: "Compare token prices",
    relationship: { createdByAgentId: chart.id, createdByAgentMachineId: thisMac.machineId }
  }
]

export const fork = {
  forkedFromAgentId: cache.id,
  forkedFromAgentMachineId: thisMac.machineId
}

export const mirrors = (chat, machine) => ({
  items:
    machine.inspection && chat.title === "Redesign the pricing page"
      ? [
          {
            workspaceId: chat.workspaceId,
            machine: thisMac,
            path: "/workspace/website",
            state: "synced",
            pendingChanges: false,
            lastSyncedAt: ago(30)
          }
        ]
      : []
})

export const indexTask = {
  id: "index",
  description: "Rebuild index",
  taskType: "shell",
  status: "running",
  canStop: true,
  hasOutput: true,
  toolUseId: "retry"
}

export const pullRequest = {
  number: 42,
  title: "Fix flag search",
  state: "open",
  isDraft: false,
  url: "https://example.org/emojis/pull/42",
  checks: "passing"
}

export const inspectionAnswer = (machine, url) => {
  if (!machine.inspection) return undefined
  const path = url.pathname
  if (path === "/v1/sessions/" + cache.id + "/tasks/index/output")
    return { lines: ["Checking the index…"] }
  if (
    path === "/v1/fs/git/pull-request" &&
    url.searchParams.get("path") === chatNamed("Fix search for flag emoji").project.folderPath
  )
    return { pullRequest }
  if (path === "/v1/plugins/events/subscriptions" && url.searchParams.get("sessionId") === fan.id)
    return {
      subscriptions: [
        {
          id: "review",
          sessionId: fan.id,
          plugin: "clock",
          pluginName: "Clock",
          symbolName: "timer",
          event: "timer",
          explained: "Every weekday at 9 AM",
          note: "Review the build",
          once: false,
          createdBy: "user",
          createdAt: ago(500)
        }
      ]
    }
  return undefined
}
