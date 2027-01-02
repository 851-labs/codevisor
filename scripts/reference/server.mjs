import { appendFile } from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"

import { appAnswer } from "./apps.mjs"
import { botsOn, botThreads, conversation } from "./bots.mjs"
import { feedFile, feedPage, feedPost, people } from "./feed.mjs"
import { fileEntries, uploadedFile, workspaceLinks, workspaceMedia } from "./files.mjs"
import { inspectionAnswer, mirrors } from "./inspection.mjs"
import { writeOn } from "./long-chat.mjs"
import { paneAnswer, terminalReplay } from "./panes.mjs"
import {
  capabilities,
  chatsOn,
  harnessList,
  machineStats,
  navigation,
  openedSession,
  serverId,
  serverInfo,
  sessionContext,
  sessionRecord,
  updateInfo,
  usageLimits,
  workspaceGit
} from "./records.mjs"
import { settingsRoutes, syncedSettings } from "./settings.mjs"
import { githubAnswer, newSandbox, sandboxLog } from "./setup.mjs"
import { detailsOf, growingItem, transcriptOf } from "./transcripts.mjs"
import { account, ago, appVersion, latestAppVersion, projects } from "./world.mjs"

const keepaliveMilliseconds = 15_000
const eventCursor = 1
const notFound = Symbol("not found")

const same = (left, right) => left.toLowerCase() === right.toLowerCase()

const accountRecords = (harnessId, emails) =>
  emails.map((email, index) => ({
    id: email,
    harnessId,
    profileKind: index === 0 ? "default" : "managed",
    label: email,
    email,
    authState: "authenticated",
    isActive: index === 0,
    canLogin: true,
    canLogout: index !== 0
  }))

const chatRoutes = {
  open: openedSession,
  conversation,
  transcript: (chat, _machine, _itemId, query) => transcriptOf(chat, eventCursor, query),
  "usage-limits": usageLimits,
  context: sessionContext,
  queue: (chat) =>
    chat.example && chat.title === "Rotate the TLS certificates"
      ? [
          {
            id: "00000000-0000-0000-0000-000000000780",
            sessionId: chat.id,
            text: "Check the staging server too.",
            createdAt: ago(8),
            updatedAt: ago(8),
            attachments: []
          }
        ]
      : [],
  read: sessionRecord,
  details: (chat, _machine, itemId) => detailsOf(chat, itemId, eventCursor)
}

const workspaceRoutes = {
  git: workspaceGit,
  size: () => ({ bytes: 48_200_000 }),
  media: workspaceMedia,
  links: workspaceLinks,
  mirrors,
  "exec-tasks": () => ({ items: [] })
}

const plainRoutes = {
  "/v1/health": () => ({ ok: true, version: appVersion, database: "ready", git: "ready" }),
  "/v1/info": serverInfo,
  "/v1/update": updateInfo,
  "/v1/navigation": navigation,
  "/v1/first-run": () => ({ state: "notApplicable" }),
  "/v1/machines": () => ({ machines: [] }),
  "/v1/feature-flags": () => ({ flags: [] }),
  "/v1/updates/run": () => ({
    state: "idle",
    harnessIds: [],
    pausing: 0,
    startedAt: new Date(0).toISOString()
  }),
  "/v1/projects": (machine) => navigation(machine).projects,
  "/v1/projects/recommendations": (machine) =>
    machine.emptyProjects ? [] : [{ name: "orchard", path: "/sample/orchard", sessionCount: 2 }],
  "/v1/sessions": (machine) => chatsOn(machine).map((chat) => sessionRecord(chat, machine)),
  "/v1/harnesses": harnessList,
  "/v1/capabilities": capabilities,
  "/v1/machine/stats": machineStats,
  "/v1/events/cursor": () => ({ cursor: eventCursor }),
  "/v1/cloud": (machine) => ({ connected: true, deviceId: machine.deviceId }),
  "/v1/bots": (machine) => botsOn(machine).map((bot) => bot.record),
  "/v1/feed": feedPage,
  "/v1/feed/people": () => ({ people }),
  ...settingsRoutes,
  "/v1/sync/harnesses/reconcile": () => ({
    published: [],
    applied: [],
    removed: [],
    installing: [],
    blocked: []
  }),
  "/v1/composer-skills": () => ({
    skills: [
      { name: "review", description: "Review the current changes", builtin: false },
      { name: "test", description: "Check the tests", builtin: false }
    ]
  }),
  "/v1/plugins/events/subscriptions": () => ({ subscriptions: [] })
}

const chatRecordAnswer = (machine, path) => {
  const match = path.match(/^\/v1\/sessions\/([^/]+)$/)
  const chat = chatsOn(machine).find((candidate) => same(candidate.id, match?.[1] ?? ""))
  return chat ? sessionRecord(chat, machine) : notFound
}

const chatAnswer = (machine, path, query) => {
  const match = path.match(/^\/v1\/sessions\/([^/]+)\/([^/]+)(?:\/([^/]+)\/([^/]+))?$/)
  if (!match) return notFound
  const [, chatId, kind, itemId, itemKind] = match
  const chat = chatsOn(machine).find((candidate) => same(candidate.id, chatId))
  const answer = chatRoutes[itemKind ?? kind]
  return chat && answer ? answer(chat, machine, itemId, query) : notFound
}

const workspaceAnswer = (machine, path) => {
  const match = path.match(/^\/v1\/workspaces\/([^/]+)\/([^/]+)$/)
  if (!match) return notFound
  const chat = chatsOn(machine).find((candidate) => same(candidate.workspaceId, match[1]))
  const answer = workspaceRoutes[match[2]]
  return chat && answer ? answer(chat, machine) : notFound
}

const accountsAnswer = (machine, path) => {
  const match = path.match(/^\/v1\/harnesses\/([^/]+)\/(accounts|shared-accounts)$/)
  if (!match) return notFound
  const emails = machine.fleet
    ? ["robin@example.com", "robin.home@example.com", "old@example.com"]
    : [account.email, account.other]
  const accounts = accountRecords(match[1], emails)
  if (machine.fleet) accounts[2].authState = "expired"
  return match[2] === "accounts" ? accounts : { accounts }
}

const bodyOf = async (request) => {
  if (request.method === "GET") return {}
  return request.json()
}

const syncAnswer = async (machine, path, request) => {
  const match = path.match(/^\/v1\/sync\/([^/]+)$/)
  if (!match) return notFound
  const body = await bodyOf(request)
  const entries = body.entries ?? []
  return { namespace: match[1], entries: syncedSettings(match[1], entries, machine) }
}

const fileAnswer = (url) => {
  const match = url.pathname.match(/^\/v1\/files\/([^/]+)$/)
  return uploadedFile(match?.[1], url.searchParams.get("preview") === "1") ?? notFound
}

const answer = async (machine, url, request) => {
  const path = url.pathname
  if (path === "/v1/terminals")
    return { terminalId: "picker", websocketPath: "/v1/terminals/picker/ws", nextOutputSeq: 2 }
  if (machine.panes && path === "/v1/browser/proxy-session")
    return { username: "demo", password: "sample" }
  if (machine.panes && path === "/v1/browser/state/cookies") return { revision: 0, entries: [] }
  if (machine.panes && path.startsWith("/v1/browser/state/panes/")) return { navigation: null }
  if (path === "/reference/browser")
    return new Response(
      `<!doctype html><meta name="color-scheme" content="${machine.appearance}"><title>Emoji picker</title><main style="font:20px system-ui;max-width:540px;margin:15% auto"><h1>Emoji picker</h1><p>Find a symbol by name.</p><p>👋 🖐 ✋ 👍 👏</p></main>`,
      { headers: { "content-type": "text/html; charset=utf-8" } }
    )
  if (machine.github) {
    const auth = githubAnswer(path)
    if (auth) return auth
  }
  const pane = inspectionAnswer(machine, url) ?? appAnswer(machine, url) ?? paneAnswer(url)
  if (pane !== undefined) return pane
  if (machine.sandbox && path === "/v1/sandboxes") {
    if (request.method === "POST") {
      machine.instance = newSandbox(await request.json(), machine.sandbox)
      for (const socket of machine.listeners ?? []) sendSetup(socket)
      return machine.instance
    }
    return machine.instance ? [machine.instance] : []
  }
  if (
    machine.instance &&
    path === "/v1/sandboxes/" + machine.instance.id &&
    request.method === "DELETE"
  ) {
    delete machine.instance
    return new Response(null, { status: 204 })
  }
  if (path === "/v1/agents" && request.method === "GET") return { items: [] }
  const branchList = path.match(/^\/v1\/projects\/([^/]+)\/git\/branches$/)
  if (branchList) {
    const project = projects.find(({ id }) => same(id, branchList[1]))
    if (project) {
      return [
        { remote: "origin", branch: "main", isDefault: true },
        { remote: "origin", branch: project.branch, isDefault: false }
      ]
    }
  }
  if (path === "/v1/fs/list") {
    const requested = url.searchParams.get("path")
    const root = requested && requested !== "~" && requested !== "/" ? requested : "/sample"
    const names =
      url.searchParams.get("showHidden") === "true"
        ? ["orchard", "atlas", ".hidden"]
        : ["orchard", "atlas"]
    return {
      path: root,
      parent: root === "/sample" ? null : "/sample",
      entries:
        root === "/sample"
          ? names.map((name) => ({ name, path: `/sample/${name}`, isGitRepo: true }))
          : []
    }
  }
  if (path === "/v1/fs/entries") return fileEntries(url.searchParams.get("path"))
  const guide = path.match(/^\/v1\/plugins\/notes\/accounts\/([^/]+)\/guide$/)
  if (guide)
    return {
      accountId: guide[1],
      title: "Connect Notebook",
      summary: "Choose a workspace.",
      steps: [
        {
          title: "Choose a workspace",
          detail: "Use the name from Notebook.",
          fields: ["workspace", "app"]
        },
        { title: "Connect", detail: "Save to use Notebook on your machines.", fields: [] }
      ]
    }
  const plain = plainRoutes[path]
  if (plain) return plain(machine)
  const answers = [
    chatRecordAnswer(machine, path),
    chatAnswer(machine, path, url.searchParams),
    workspaceAnswer(machine, path),
    accountsAnswer(machine, path),
    botThreads(machine, path) ?? notFound,
    feedPost(path) ?? notFound,
    (await feedFile(path)) ?? notFound
  ]
  for (const found of answers) {
    if (found !== notFound) return found
  }
  return syncAnswer(machine, path, request)
}

const keepalive = ({ data: { since, machine } }) => ({
  id: since,
  kind: "keepalive",
  serverId: serverId(machine),
  subjectId: "",
  createdAt: new Date().toISOString(),
  payload: {}
})

const sendKeepalive = (socket) => socket.send(JSON.stringify(keepalive(socket)))

function sendSetup(socket) {
  const { machine } = socket.data
  if (!machine.instance) return
  for (const [i, step] of machine.instance.steps.entries()) {
    socket.send(
      JSON.stringify({
        ...keepalive(socket),
        id: eventCursor + i + 1,
        kind: "sandbox.setup",
        subjectId: machine.instance.id,
        payload: { stage: step.stage, line: sandboxLog[i], stream: "stdout" }
      })
    )
  }
}

export const interruptSessions = (machine) => {
  machine.interrupted = true
  for (const socket of machine.sessionSockets ?? []) socket.close()
}

const goOnWriting = (socket) => {
  const { machine, sessionId } = socket.data
  const chat = chatsOn(machine).find(({ id }) => same(id, sessionId ?? ""))
  if (!chat?.messages) return
  const send = (payload) => {
    socket.data.since += 1
    const event = { ...keepalive(socket), kind: "session.output", subjectId: chat.id, payload }
    socket.send(JSON.stringify(event))
  }
  socket.data.stopWriting = writeOn(send, growingItem(chat))
}

const sockets = {
  open(socket) {
    if (socket.data.terminal) socket.send(JSON.stringify(terminalReplay))
    if (!socket.data.isEventStream) return
    if (socket.data.sessionId && socket.data.machine.recovery === "reconnecting") {
      if (socket.data.machine.interrupted) {
        socket.close()
        return
      }
      const sessions = (socket.data.machine.sessionSockets ??= new Set())
      sessions.add(socket)
    }
    if (socket.data.sessionId && socket.data.machine.recovery === "syncing") {
      socket.send(
        JSON.stringify({
          ...keepalive(socket),
          id: socket.data.since + 1,
          kind: "sample.sync",
          subjectId: socket.data.sessionId
        })
      )
      return
    }
    if (socket.data.machine.sandbox && socket.data.shell) {
      const listeners = (socket.data.machine.listeners ??= new Set())
      listeners.add(socket)
      sendSetup(socket)
    }
    sendKeepalive(socket)
    goOnWriting(socket)
    socket.data.timer = setInterval(() => sendKeepalive(socket), keepaliveMilliseconds)
  },
  message() {},
  close(socket) {
    socket.data.machine.sessionSockets?.delete(socket)
    socket.data.machine.listeners?.delete(socket)
    clearInterval(socket.data.timer)
    socket.data.stopWriting?.()
  }
}

const socketData = (machine, url) => ({
  machine,
  sessionId: url.pathname.match(/^\/v1\/sessions\/([^/]+)\/events\/socket$/)?.[1],
  since: Number(url.searchParams.get("since") ?? eventCursor),
  shell: url.pathname === "/v1/events/socket",
  terminal: url.pathname === "/v1/terminals/picker/ws",
  isEventStream: url.pathname.endsWith("/events/socket")
})

export const serveMachine = (machine, missingLog) =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    websocket: sockets,
    async fetch(request, server) {
      const url = new URL(request.url)
      if (request.headers.get("upgrade") === "websocket") {
        if (server.upgrade(request, { data: socketData(machine, url) })) return undefined
      }

      if (machine.recovery === "older" && url.searchParams.get("before") === "previous") {
        server.timeout(request, 60)
        await new Promise((resolve) => setTimeout(resolve, 45000).unref())
        return Response.json({
          items: [],
          hasMore: false,
          hasNewer: true,
          eventCursor,
          stateUpdates: []
        })
      }
      const file = fileAnswer(url)
      if (file !== notFound) return new Response(file)

      if (machine.answersAfter) await delay(machine.answersAfter)
      const found = await answer(machine, url, request)
      if (found instanceof Response) return found
      if (found !== notFound) return Response.json(found)

      await appendFile(
        missingLog,
        `${machine.deviceId} ${request.method} ${url.pathname}${url.search}\n`
      )
      return Response.json({ error: "The made-up server has no answer for this." }, { status: 404 })
    }
  })

export { latestAppVersion }
