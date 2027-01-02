import { basename } from "node:path"

import { botChats } from "./bots.mjs"
import { family, fork, indexTask, pullRequest } from "./inspection.mjs"
import { hasExample, transcriptOf } from "./transcripts.mjs"
import {
  account,
  ago,
  ahead,
  appVersion,
  chats,
  contextCategories,
  demoId,
  contextWindow,
  harnesses,
  latestAppVersion,
  loadSamples,
  model,
  outdatedHarnesses,
  projects,
  usageWindows,
  workingSeconds
} from "./world.mjs"

const chatAge = 20 * 60
const tabIdStep = 1000
const eventCursor = 1

export const clientMachineId = (machine) => `cloud:${machine.deviceId}`
export const serverId = (machine) => `server-${machine.deviceId}`

export const serverInfo = (machine) => ({
  id: serverId(machine),
  name: machine.name,
  kind: machine.deviceId === "this-mac" ? "local" : "remote",
  version: appVersion,
  platform: machine.os === "linux" ? "linux" : "darwin",
  bindHost: "127.0.0.1",
  machineId: machine.deviceId,
  cloudDeviceId: machine.deviceId,
  icon: machine.icon,
  features: []
})

export const updateInfo = (machine) => ({
  currentVersion: appVersion,
  latestVersion: machine.hasServerUpdate ? latestAppVersion : appVersion,
  updateAvailable: machine.hasServerUpdate,
  channel: "stable",
  checkedAt: ago(60),
  migrationState: "idle"
})

const load = (machine, samples, cores) => ({
  model: machine.chip,
  cores,
  usedPercent: samples.at(-1),
  history: loadSamples(samples)
})

export const machineStats = (machine) => ({
  sampledAt: ago(0),
  uptimeSeconds: machine.uptimeSeconds,
  cpu: load(machine, machine.cpuLoad, machine.cpuCores),
  ...(machine.gpuLoad && { gpu: load(machine, machine.gpuLoad, machine.gpuCores) }),
  memory: machine.memory,
  disk: machine.disk
})

const projectRecord = (project, machine) => ({
  id: project.id,
  name: project.name,
  origin: "codevisor",
  createdAt: ago(chatAge),
  locations: [
    {
      id: project.name,
      projectId: project.id,
      serverId: serverId(machine),
      folderPath: project.folderPath,
      createdAt: ago(chatAge),
      isGitRepository: true
    }
  ]
})

export const sessionRecord = (chat, machine) => ({
  id: chat.id,
  projectId: chat.project.id,
  serverId: serverId(machine),
  harnessId: chat.harness,
  agentSessionId: `demo-${chat.id}`,
  ...chat.relationship,
  ...(chat.botReply &&
    ["unread", "idle"].includes(chat.state) && {
      latestBotMessage: { text: chat.botReply, attachmentNames: [] }
    }),
  title: chat.title,
  origin: "codevisor",
  workspaceId: chat.workspaceId,
  cwd: chat.project.folderPath,
  createdAt: ago(chatAge),
  updatedAt: ago(chatAge),
  isArchived: chat.archived ?? false,
  sidebarState: chat.state,
  sidebarStateChangedAt: ago(chatAge),
  ...(chat.state === "inProgress" && { workingStartedAt: ago(workingSeconds) }),
  unreadCount: chat.state === "unread" ? 1 : 0,
  hasUnreadError: chat.state === "errored",
  actionRequired: chat.state === "waitingForUser",
  ...(chat.state === "waitingForUser" && { actionRequiredKind: "question" }),
  ...(chat.state === "errored" && { lastTurnFailure: "error" }),
  configSelections: { model: model.id }
})

const workspaceRecord = (chat, machine) => ({
  id: chat.workspaceId,
  serverId: serverId(machine),
  projectId: chat.project.id,
  name: chat.title,
  handle: chat.title.toLowerCase().replaceAll(" ", "-"),
  hasCustomName: false,
  rootDirectory: chat.project.folderPath,
  isArchived: chat.archived ?? false,
  createdAt: ago(chatAge),
  sidebarPosition: chat.position,
  mainSessionId: chat.id
})

const chatPaneRecord = (chat) => ({
  id: chat.id,
  workspaceId: chat.workspaceId,
  providerId: "codevisor",
  paneType: "chat",
  title: chat.title,
  resourceKind: "session",
  resourceId: chat.id,
  revision: 1,
  position: "0000",
  createdAt: ago(chatAge)
})

const tabFields = (tab, chat) => {
  switch (tab.kind) {
    case "chat":
      return { title: "Removed chat", resourceKind: "session", resourceId: demoId(9999) }
    case "terminal":
      return { title: "Terminal", resourceKind: "terminal", resourceId: `${chat.id}-terminal` }
    case "browser":
      return { title: new URL(tab.address).host, metadata: JSON.stringify({ url: tab.address }) }
    case "file": {
      const path = `${chat.project.folderPath}/${tab.path}`
      return { title: basename(path), resourceKind: "file", resourceId: path }
    }
    default:
      return { title: "Changes", metadata: JSON.stringify({ mode: "branch", viewed: {} }) }
  }
}

const tabRecords = (chat) =>
  (chat.tabs ?? []).map((tab, index) => ({
    id: demoId(Number(chat.id.slice(-12)) * tabIdStep + index),
    workspaceId: chat.workspaceId,
    providerId: "codevisor",
    paneType: tab.kind,
    ...tabFields(tab, chat),
    revision: 1,
    position: String(index + 1).padStart(4, "0"),
    createdAt: ago(chatAge)
  }))

export const longChatTitle = "Cache prompt prefixes between runs"

export const chatsOn = (machine) =>
  machine.emptyProjects
    ? []
    : [...chats, ...botChats(machine), ...(machine.family ? family : [])]
        .filter((chat) => chat.project.machine === machine.deviceId)
        .map((chat) => {
          if (machine.archivedTitles?.includes(chat.title)) return { ...chat, archived: true }
          if (machine.botSplit && chat.title === "Pixel")
            return { ...chat, tabs: [{ kind: "file", path: "README.md" }] }
          if (machine.messages && chat.title === longChatTitle)
            return { ...chat, messages: machine.messages }
          if (machine.inspection && chat.title === "Cache prompt prefixes between runs")
            return { ...chat, backgroundTasks: [indexTask] }
          if (machine.family && chat.title === "Chart token spend per model")
            return { ...chat, relationship: fork }
          if (machine.recovery === "removed" && chat.title === "Add skin tones to the picker")
            return { ...chat, tabs: [{ kind: "chat" }] }
          if (machine.recovery && chat.title === "Add skin tones to the picker")
            return { ...chat, state: "idle", recovery: machine.recovery }
          if (machine.app && chat.title === "Add skin tones to the picker")
            return { ...chat, app: true }
          if (machine.editor && chat.title === "Add skin tones to the picker")
            return { ...chat, tabs: [...chat.tabs, { kind: "file", path: "README.md" }] }
          if (machine.panes && chat.title === "Add skin tones to the picker")
            return {
              ...chat,
              tabs: [
                { kind: "terminal" },
                { kind: "browser", address: machine.previewURL },
                { kind: "file", path: "logo.png" },
                { kind: "file", path: "Northern.mp4" }
              ]
            }
          if (machine.worktree && chat.title === "Cache prompt prefixes between runs")
            return {
              ...chat,
              worktree: machine.worktree,
              state: machine.worktree === "failed" ? "errored" : "inProgress"
            }
          if (!machine.examples) return chat
          if (chat.title === "Add an RSS feed to the blog") return { ...chat, archived: true }
          if (!hasExample(chat)) return chat
          return {
            ...chat,
            example: true,
            state: chat.state === "waitingForUser" ? chat.state : "inProgress"
          }
        })

export const navigation = (machine) => ({
  eventCursor,
  projects: (machine.emptyProjects ? [] : projects)
    .filter((project) => project.machine === machine.deviceId)
    .map((project) => projectRecord(project, machine)),
  sessions: chatsOn(machine).map((chat) => sessionRecord(chat, machine)),
  workspaces: chatsOn(machine).map((chat) => workspaceRecord(chat, machine)),
  panes: chatsOn(machine).flatMap((chat) => [chatPaneRecord(chat), ...tabRecords(chat)]),
  checkouts: []
})

const modelOption = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: model.id,
  options: [
    { value: "claude-fable-5-2", name: "Fable 5.2" },
    { value: "claude-opus-5-6", name: "Opus 5.6" },
    { value: model.id, name: model.name },
    { value: "claude-haiku-5-5", name: "Haiku 5.5" }
  ]
}

const effortOption = {
  id: "effort",
  name: "Effort",
  category: "thought_level",
  type: "select",
  currentValue: "high",
  options: [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" }
  ]
}

const configOptions = [modelOption, effortOption]

const symbols = {
  "claude-code": "sparkle",
  codex: "terminal",
  pi: "pi",
  opencode: "chevron.left.forwardslash.chevron.right"
}

const authRecord = {
  state: "authenticated",
  activeAccountId: account.email,
  accounts: [],
  loginMethods: [{ id: "claude", name: "Claude account", kind: "browser" }],
  supportsMultipleAccounts: true
}

const harnessRecord = (harness, machine) => {
  const version = machine.fleet && harness.id === "claude-code" ? "2.4.1" : harness.version
  const installed = machine.fleet
    ? version
    : (outdatedHarnesses[machine.deviceId]?.[harness.id] ?? harness.version)
  return {
    id: harness.id,
    name: harness.name,
    symbolName: symbols[harness.id],
    source: "registry",
    launchKind: "executable",
    enabled: true,
    readiness: { state: "ready", version: installed },
    auth: {
      ...authRecord,
      loginMethods:
        harness.id === "claude-code"
          ? authRecord.loginMethods
          : [
              {
                id: harness.id === "codex" ? "chatgpt" : harness.id,
                name: harness.id === "codex" ? "Sign in with ChatGPT" : harness.name + " account",
                kind: "browser"
              }
            ]
    },
    updateInfo: {
      installedVersion: installed,
      latestVersion: version,
      updateAvailable: installed !== version
    }
  }
}

export const harnessList = (machine) =>
  (machine.withProviders
    ? [...harnesses, { id: "pi", name: "Pi", version: "0.61.0", on: ["this-mac"] }]
    : harnesses
  )
    .filter((harness) => harness.on.includes(machine.deviceId))
    .map((harness) => harnessRecord(harness, machine))

export const capabilities = (machine) => ({
  harnesses: harnessList(machine).map((harness) => ({
    harness,
    modes: null,
    configOptions,
    skills: { invocationPrefix: "/", commands: ["compact", "fork"], skills: [] },
    supportsGoals: true,
    supportsSteering: true
  }))
})

export const openedSession = (chat, machine) => ({
  session: sessionRecord(chat, machine),
  transcript: transcriptOf(chat, eventCursor),
  runtime: {
    sessionId: chat.id,
    modes: null,
    configOptions,
    supportsGoals: true,
    supportsSteering: true
  }
})

export const usageLimits = (chat) => ({
  state: "available",
  harnessId: chat.harness,
  accountId: account.email,
  accountLabel: account.email,
  accountEmail: account.email,
  plan: "max",
  fetchedAt: ago(0),
  windows: usageWindows.map(({ resetsIn, ...window }) => ({ ...window, resetsAt: ahead(resetsIn) }))
})

export const sessionContext = () => {
  const taken = contextCategories
    .filter((category) => !category.isDeferred)
    .reduce((sum, category) => sum + category.tokens, 0)
  return {
    model: model.id,
    totalTokens: taken - contextCategories.at(-1).tokens,
    maxTokens: contextWindow,
    categories: [...contextCategories, { name: "Free space", tokens: contextWindow - taken }],
    mcpTools: []
  }
}

export const workspaceGit = (chat, machine) => ({
  ...(machine?.inspection && chat.title === "Fix search for flag emoji" && { pullRequest }),
  branch: chat.project.branch,
  isRepository: true
})
