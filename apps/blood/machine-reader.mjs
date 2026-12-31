import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { machineKeys } from "./machine-keys.mjs"
import { validId } from "./records.mjs"
import { remoteChats } from "./remote-chats.mjs"
import { fleetSidebar } from "./remote-navigation.mjs"
import { sandboxLauncher } from "./sandbox-launcher.mjs"
import { sandboxChoices, sandboxVerifier } from "./sandbox-machines.mjs"
import { machineRoster } from "./settings-machines.mjs"
import { liveRequest } from "./terminal-live.mjs"

const failure = () => new Error("The machine list changed.")
const peerActions = new Set([
  "@terminal-live",
  "@terminal-input",
  "@save-document",
  "@relative",
  "@rename",
  "@archive",
  "@directory",
  "@favorite",
  "@defaults",
  "@project-star",
  "@attention",
  "@fork",
  "@send",
  "@draft",
  "@answer",
  "@queue",
  "@config",
  "@mode",
  "@goal",
  "@stop",
  "@retry",
  "@plan",
  "@launch"
])
const peerReads = new Set([
  "archive",
  "@models",
  "@models-refresh",
  "@parameters",
  "@opening-skills",
  "@skills",
  "@idle",
  "@subagent",
  "review",
  "@terminal",
  "@terminal-compose",
  "@terminal-keys",
  "@terminal-refresh",
  "@terminal-plan",
  "@terminal-create",
  "info",
  "links",
  "@links-more",
  "@link-target",
  "media",
  "@media-page",
  "@media-more",
  "@media-tile",
  "@overview",
  "@usage",
  "@machine-stats",
  "@task-output",
  "@end-task",
  "@folder",
  "@source",
  "work",
  "history"
])

export async function peerReply(line, resolve, reply) {
  const match = /^@peer:([a-f0-9-]{36}):(.+)$/u.exec(line)
  const invalid = [JSON.stringify({ route: "@peer", ok: false }) + "\n"]
  if (!match) return invalid
  const [, key, route] = match
  if (route.startsWith("@workspace-picture:")) {
    const peer = resolve?.(key)
    if (peer) {
      try {
        return await reply(route, peer.open, peer.callbacks)
      } catch {}
    }
    return [Buffer.alloc(4)]
  }
  const name = route.split(":", 1)[0]
  if (name === "@terminal-live" && !liveRequest(route)) return invalid
  if (!peerActions.has(name) && !peerReads.has(name) && !validId(route)) return invalid
  const peer = resolve?.(key)
  if (peer) {
    try {
      return (await reply(route, peer.open, peer.callbacks)) ?? invalid
    } catch {}
  }
  return [JSON.stringify({ route: peerActions.has(name) ? name : route, ok: false }) + "\n"]
}

function candidates(list, peers, rooms) {
  const options = new Map()
  for (const machine of list.remotes) {
    const target = peers.get(machine.id)
    if (!target?.serverId || !machine.label || target.name !== machine.name) continue
    const key = randomUUID()
    const changed = target.saved !== undefined && target.fingerprint !== target.saved
    const online = machine.online && target.online
    const name = machine.label
    const room = [...rooms.values()].find(
      (r) => !r.sandbox && r.target.pin === target.pin && !changed
    )?.key
    const first = target.saved === undefined
    options.set(key, { target, summary: { key, name, online, changed, first, room } })
  }
  if (options.size > 512) throw failure()
  return options
}

function compatible(rooms, key, workspace, local) {
  const ids = new Set()
  for (const rows of [
    local,
    ...Array.from(rooms, ([id, peer]) => (id === key ? [] : peer.client.snapshot().workspaces))
  ]) {
    for (const row of rows) {
      ids.add(row.id.toLowerCase())
      if (row.home) ids.add(row.home.id.toLowerCase())
      for (const tab of row.tabs) ids.add(tab.id.toLowerCase())
    }
  }
  for (const row of workspace) {
    const entries =
      row.archived && !row.home && !row.tabs.length ? [row] : [row, row.home, ...row.tabs]
    for (const item of entries) {
      const id = item.id.toLowerCase()
      if (ids.has(id)) throw failure()
      ids.add(id)
    }
  }
}

export function machineReader(
  { mode, live, cloud, connect, storage, info, signal, checkedRead, checkMachine, write },
  view,
  assets
) {
  if (
    mode !== "interactive" ||
    !live ||
    !cloud ||
    !connect ||
    !storage ||
    !validId(info.cloudDeviceId)
  )
    return undefined
  view.machine_targets = true
  let choices = new Map()
  const keys = machineKeys({ info, storage, cloud })
  const rooms = new Map()

  const temporary = machineKeys({ info, storage, cloud, sandbox: true })
  async function list() {
    const roster = machineRoster(await checkedRead("machines"), info)
    const peers = await keys.roster()
    const machines = candidates(roster, peers, rooms)
    const boxes = await sandboxChoices({ info, checkedRead, keys: temporary }, rooms).catch(
      () => new Map()
    )
    for (const [key, choice] of boxes) {
      if (machines.size >= 512) break
      machines.set(key, choice)
    }
    return machines
  }

  async function verifyLocal() {
    const liveInfo = await checkMachine()
    if (
      liveInfo?.cloudDeviceId !== info.cloudDeviceId ||
      liveInfo.id !== info.id ||
      liveInfo.machineId !== info.machineId
    )
      throw failure()
    signal.throwIfAborted()
  }

  async function join(choice) {
    const current = await list()
    const entries = [...current.values()].filter(
      (row) =>
        isDeepStrictEqual(choice.target, row.target) &&
        isDeepStrictEqual(choice.sandbox, row.sandbox)
    )
    if (entries.length !== 1 || !entries[0].summary.online || entries[0].summary.changed)
      throw failure()
    const { sandbox } = choice
    const verify = sandbox
      ? sandboxVerifier({ info, checkedRead }, sandbox, verifyLocal)
      : verifyLocal
    const authority = sandbox ? temporary : keys
    let trusted
    if (choice.target.saved) trusted = await authority.connected(choice.target)
    else trusted = await authority.accept(choice.target, verify)
    let room = [...rooms.values()].find((r) => r.target.pin === trusted.pin)
    if (room) {
      if (!isDeepStrictEqual(room.target, trusted) || !isDeepStrictEqual(room.sandbox, sandbox))
        throw failure()
      const change = await room.client.prepare(true)
      compatible(rooms, room.key, change.visible, view.workspaces)
      change.apply()
      room.name = choice.summary.name
    } else {
      const key = randomUUID()
      const context = {
        info,
        storage,
        cloud,
        connect,
        signal,
        verifyLocal: verify,
        keys: authority,
        assets: {
          ...assets,
          feedLocal: checkedRead,
          feedRelay: key,
          machineName: () => room?.name
        },
        sandbox
      }
      const client = await remoteChats(context, trusted)
      room = { key, name: choice.summary.name, target: trusted, client, sandbox }
      try {
        compatible(rooms, room.key, client.snapshot().workspaces, view.workspaces)
        rooms.set(room.key, room)
      } catch (error) {
        client.close()
        throw error
      }
    }
    const { key, client } = room
    const {
      projects,
      launch,
      workspaces,
      symbol,
      upload_limit,
      new_chat_defaults,
      project_preferences
    } = client.snapshot()
    compatible(rooms, key, workspaces, view.workspaces)
    return {
      machine_page: {
        key,
        name: choice.summary.name,
        launch,
        symbol,
        workspaces,
        upload_limit,
        ...(new_chat_defaults && { new_chat_defaults }),
        ...(sandbox && { sandbox_project: sandbox.remoteProjectId })
      },
      project_page: { selected: sandbox?.remoteProjectId ?? "", projects, ...project_preferences }
    }
  }

  const start = sandboxLauncher({
    info,
    cloud,
    keys: temporary,
    signal,
    verifyLocal,
    get: checkedRead,
    write,
    async ready(item) {
      const available = await sandboxChoices({ info, checkedRead, keys: temporary }, rooms)
      const results = [...available].filter(([, choice]) => {
        const box = choice.sandbox
        return (
          box.id === item.id &&
          box.workspaceId === item.workspaceId &&
          box.createdAt === item.createdAt &&
          box.projectId === item.projectId &&
          box.provider === item.provider &&
          box.machineId === item.machineId &&
          box.deviceId === item.deviceId &&
          box.remoteProjectId === item.remoteProjectId
        )
      })
      if (results.length !== 1) return undefined
      const [key, row] = results[0]
      choices.clear()
      choices.set(key, row)
      return row.summary
    }
  })
  async function open(route) {
    try {
      signal.throwIfAborted()
      if (route.startsWith("@sandbox-")) {
        if (!route.startsWith("@sandbox-check:")) choices.clear()
        return await start.open(route)
      }
      start.clear()
      if (route === "@machines") {
        choices = new Map()
        choices = await list()
        return {
          route,
          ok: true,
          machine_choices: [...choices.values()].map((c) => c.summary),
          ...(start.pending && { sandbox_ticket: start.pending })
        }
      }
      const choice = choices.get(route.slice("@join:".length))
      choices.clear()
      if (choice?.summary.online && !choice.summary.changed && route.startsWith("@join:"))
        return { route, ok: true, ...(await join(choice)) }
    } catch {}
    return { route, ok: false }
  }

  signal.addEventListener(
    "abort",
    () => {
      choices.clear()
      for (const room of rooms.values()) room.client.close()
      rooms.clear()
    },
    { once: true }
  )

  const sidebar = fleetSidebar(
    rooms,
    (key, rows) => compatible(rooms, key, rows, view.workspaces),
    signal
  )
  const feeds = () => Array.from(rooms.values(), (room) => room.client.feed).filter(Boolean)
  const updates = () => Array.from(rooms.values(), (room) => room.client.updates).filter(Boolean)
  const settings = () => Array.from(rooms.values(), (room) => room.client.settings).filter(Boolean)
  return { open, sidebar, feeds, updates, settings, resolve: (key) => rooms.get(key)?.client }
}
