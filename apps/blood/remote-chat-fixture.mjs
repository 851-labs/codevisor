import { hash, randomUUID } from "node:crypto"

import { chat, mirrorTranscript } from "./delivery-fixture.mjs"
import { relayLaunch, serverId } from "./launch-fixture.mjs"
import { relayPair } from "./mac/relay-fixture.mjs"
import { machineKeys } from "./machine-keys.mjs"
import { remoteChats } from "./remote-chats.mjs"

export async function remoteFixture(lib, options = {}) {
  const uploads = []
  const data = relayLaunch("/srv/a studio/project", {
    git: options.git ?? false,
    repoKey: options.git ? "example.com/office/sketch" : undefined
  })
  data.nav.projects[0].name = "Lake Studio"
  data.models.harnesses[0].harness.auth = {
    state: "authenticated",
    activeAccountId: "sample-account",
    accounts: [{ id: "sample-account", label: "Studio" }]
  }
  const pair = relayPair(lib, {
    terminal: (channel) => (data.terminal ? data.terminal(channel) : channel.close("rejected")),
    peer: { serverId, deviceId: "upstairs-pc", name: "Upstairs" },
    handle(request) {
      handle(request).catch((error) => {
        pair.errors.push(error.message)
        request.channel.close("rejected")
      })
    }
  })
  async function handle({ channel, socket, transmit, server, body }) {
    const { method, path } = channel.params
    const route = path.slice(4)
    let value,
      status = 200
    if (
      data.projectSettings &&
      (route === "storage" ||
        route === "storage/move" ||
        route === "fs/list" ||
        route === "projects/clone-settings" ||
        (route.startsWith("projects/") && (route.endsWith("/git/branches") || method === "PATCH")))
    ) {
      const response = await data.projectSettings(
        method,
        route,
        body?.length ? JSON.parse(body.toString()) : undefined
      )
      status = response.status
      value = response.value
    } else if (
      data.pluginSettings &&
      (route === "mcps" ||
        route === "machines" ||
        route === "browser-use" ||
        route === "sync/mcp-overlays" ||
        route.startsWith("mcps/") ||
        route.startsWith("plugins/"))
    ) {
      const response = await data.pluginSettings(
        method,
        route,
        body?.length ? JSON.parse(body.toString()) : undefined
      )
      value = response.value
      status = response.status
    } else if (
      data.harnessSettings &&
      (route.startsWith("harnesses/") || route === "harnesses?include=lifecycle")
    ) {
      const response = await data.harnessSettings(
        method,
        route,
        body?.length ? JSON.parse(body.toString()) : undefined
      )
      status = response.status
      value = response.value
    } else if (
      data.updates &&
      ([
        "updates/run",
        "health",
        "restart/drain",
        "sync/harness-readiness",
        "harnesses/check-updates",
        "harnesses?include=lifecycle"
      ].includes(route) ||
        route.startsWith("update?"))
    ) {
      const response = await data.updates(
        method,
        route,
        body?.length ? JSON.parse(body.toString()) : undefined
      )
      status = response.status
      value = response.value
    } else if (data.feed && (route === "feature-flags" || route.startsWith("feed"))) {
      const result = await data.feed(
        method,
        route,
        body?.length ? JSON.parse(body.toString()) : undefined
      )
      status = result.status
      value = result.value
    } else if (data.cloneProject && route.startsWith("projects/from-git")) {
      const response = await data.cloneProject(
        method,
        route,
        body?.length ? JSON.parse(body.toString()) : undefined
      )
      status = response.status
      value = response.value
    } else if (
      data.directories &&
      (route === "projects/recommendations?limit=12" ||
        route.startsWith("fs/list") ||
        route.startsWith("fs/entries?") ||
        route === "fs/mkdir" ||
        (method === "POST" && route === "projects"))
    ) {
      const result = await data.directories(
        method,
        route,
        body?.length ? JSON.parse(body.toString()) : undefined
      )
      value = result.value
      status = result.status
    } else if (
      data.agentChange &&
      ((method === "PUT" && route.includes("/panes/")) ||
        (method === "PATCH" && route.startsWith("sessions/")) ||
        (method === "POST" && route.startsWith("agents/")))
    ) {
      const reply = await data.agentChange(method, route, JSON.parse(body.toString()))
      value = reply.value
      status = reply.status
    } else if (
      data.terminals &&
      (route === "terminals" ||
        route.startsWith("terminals/") ||
        (method === "PUT" && route.includes("/panes/")))
    ) {
      const reply = await data.terminals(
        method,
        route,
        method === "GET" ? undefined : JSON.parse(body.toString())
      )
      value = reply.value
      status = reply.status
    } else if (method === "GET") {
      if (route.startsWith("events?since=") && data.restore) {
        const event = data.restore(route, channel.params.headers)
        channel.send(
          lib.headFrame(event.status ?? 200, [["content-type", event.type ?? "text/event-stream"]])
        )
        for (const frame of lib.chunkFrames(Buffer.from(event.bytes))) channel.send(frame)
        if (event.end) channel.send({ kind: "end" })
        return
      }
      if (route.startsWith("files/") || route.startsWith("fs/file?")) {
        const id = route.slice(6)
        const stored = uploads.find((row) => row.value.id === id)
        let resource = stored && { type: stored.value.mimeType, bytes: stored.body }
        if (route.startsWith("fs/file?")) resource = await data.getImage(route)
        else if (options.file) resource = await options.file(id)
        if (!resource) {
          transmit(channel, {}, 404)
          return
        }
        const headers = resource.headers ?? [["content-type", resource.type]]
        channel.send(lib.headFrame(resource.status ?? 200, headers))
        for (const frame of lib.chunkFrames(resource.bytes)) channel.send(frame)
        channel.send({ kind: "end" })
        channel.close("done")
        return
      }
      if (route === "info")
        value = {
          ...server,
          name: "Upstairs",
          platform: "linux",
          maxUploadBytes: options.maxUploadBytes ?? 524288000
        }
      else if (route === "capabilities") value = data.models
      else if (route.startsWith("composer-skills?")) value = { skills: [] }
      else if (route.startsWith("projects/project/worktree-setups/") && !data.worktree) {
        value = {}
        status = 404
      } else if (route.endsWith("/transcript?limit=1&before=0"))
        value = { items: [], hasMore: false, hasNewer: false, eventCursor: data.page.eventCursor }
      else value = await data.get(route)
    } else if (method === "PUT" && route.startsWith("fs/document?")) {
      const reply = await data.saveDocument(route, JSON.parse(body.toString()))
      value = reply.value
      status = reply.status
    } else if (
      method === "POST" &&
      /^sessions\/[\w-]+\/(read|unread)$/.test(route) &&
      data.attention
    ) {
      const result = await data.attention(route, JSON.parse(body.toString()))
      status = result.status
      value = result.value
    } else if (data.archive && (route === "sessions/wait" || route.startsWith("workspaces/"))) {
      const reply = await data.archive(method, route, JSON.parse(body.toString()))
      status = reply.status
      value = reply.value
    } else if (method === "PATCH" && route.startsWith("workspaces/") && data.rename) {
      const result = await data.rename(route, JSON.parse(body.toString()))
      status = result.status
      value = result.value
    } else if (method === "POST" && route.endsWith("/fork") && data.fork) {
      const reply = await data.fork(route, body.length)
      status = reply.status
      value = reply.value
    } else if (method === "POST" && route.endsWith("/stop") && data.stopTask) {
      status = data.stopTask(route, body.length)
      value = undefined
    } else if (method === "POST" && route.startsWith("files?name=")) {
      value = {
        id: randomUUID(),
        createdAt: new Date(0).toISOString(),
        kind: "file",
        name: decodeURIComponent(route.slice("files?name=".length)),
        mimeType: channel.params.headers["content-type"],
        sizeBytes: body.length,
        sha256: hash("sha256", body)
      }
      uploads.push({ value, body })
      status = 201
    } else {
      const fields = JSON.parse(body.toString())
      value = data.replies?.get(route)?.(fields)
      if (!value) {
        value = await data.post(route, fields)
        if (options.echo && route.endsWith("/prompt")) publishRemoteTurn(data, fields)
      }
      status =
        route === "sessions" || route === "workspaces" || route === "projects/scratch" ? 201 : 202
    }
    const event = { channel, socket, method, route, value, status, data }
    await options.beforeReply?.(event)
    if (!socket.closed) transmit(channel, event.value, event.status)
  }

  const info = {
    id: "this-mac",
    kind: "local",
    machineId: "home-db",
    cloudDeviceId: "device-home",
    name: "Studio"
  }
  const home = {
    name: info.name,
    serverId: info.id,
    deviceId: info.cloudDeviceId,
    online: true,
    publicKey: Buffer.alloc(32, 7).toString("base64url")
  }
  const account = { userId: "example", machines: [home, pair.peer] }
  const storageData = new Map()
  const storage = (name) => () => {
    const profile = structuredClone(storageData.get(name) ?? {})
    return {
      profile,
      save() {
        storageData.set(name, structuredClone(profile))
      }
    }
  }
  async function cloud(op, fields) {
    if (op === "machineKeys") return structuredClone(account)
    if (op === "relayTicket" && fields.userId === account.userId)
      return {
        userId: account.userId,
        ticket: "synthetic",
        expiresAt: new Date(Date.now() + 60000).toISOString()
      }
    throw new Error("Unexpected operation")
  }
  const keys = machineKeys({ storage, info, cloud })
  const verifyLocal = async () => {
    pair.controller.signal.throwIfAborted()
  }
  const target = await keys.accept(await keys.inspect(serverId), verifyLocal)
  const context = {
    assets: options.assets,
    info,
    storage,
    cloud,
    keys,
    connect: pair.connect,
    verifyLocal,
    signal: pair.controller.signal
  }
  return {
    data,
    pair,
    account,
    uploads,
    target,
    context,
    connect: () => remoteChats(context, target)
  }
}

export function additionalChat(data, page, reply) {
  const sessionId = page.session.id
  const route = "sessions/" + sessionId + "/prompt"
  data.replies ??= new Map()
  data.replies.set(route, (body) => {
    data.log.push({ route, body: structuredClone(body) })
    publishRemoteTurn({ page, path: data.path, nav: data.nav }, body)
    page.items.at(-1).text = reply
    mirrorTranscript(page)
    return { sessionId, queueItemId: body.messageId, accepted: true, delivered: "queued" }
  })
}

export function publishRemoteTurn(data, body) {
  const { detail } = chat(data.path)
  const { items, session } = data.page
  const sequence = items.length + 1
  session.agentSessionId ||= "remote-session"
  data.page.stateUpdates = detail.stateUpdates
  const fields = data.page.stateUpdates[0].configOptions
  fields[0].currentValue = fields[0].options[0].value = "large"
  fields.pop()
  const [input, output] = detail.items
  items.push({
    ...input,
    id: "request" + sequence,
    sequence,
    sessionId: session.id,
    messageId: body.messageId,
    text: body.text,
    ...(body.attachments && { attachments: body.attachments }),
    clientActionId: body.clientActionId
  })
  items.push({
    ...output,
    id: "answer" + sequence,
    sequence: sequence + 1,
    sessionId: session.id,
    text: "Checked the Lake Studio workspace on Upstairs."
  })
  mirrorTranscript(data.page)
  data.page.eventCursor = ++data.nav.eventCursor
}
