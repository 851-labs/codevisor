import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { machineKeys } from "./machine-keys.mjs"
import { validId } from "./records.mjs"
import { remoteChats } from "./remote-chats.mjs"
import { fleetSidebar } from "./remote-navigation.mjs"
import { machineRoster } from "./settings-machines.mjs"

const failure = () => new Error("The machine list changed.")
const peerActions = new Set([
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
  "@models",
  "@models-refresh",
  "@parameters",
  "@opening-skills",
  "@skills",
  "@idle",
  "work",
  "history"
])

export async function peerReply(line, resolve, reply) {
  const match = /^@peer:([a-f0-9-]{36}):(.+)$/u.exec(line)
  const invalid = [JSON.stringify({ route: "@peer", ok: false }) + "\n"]
  if (!match) return invalid
  const [, key, route] = match
  const name = route.split(":", 1)[0]
  if (!peerActions.has(name) && !peerReads.has(name) && !validId(route)) return invalid
  const peer = resolve?.(key)
  if (!peer)
    return [JSON.stringify({ route: peerActions.has(name) ? name : route, ok: false }) + "\n"]
  return (await reply(route, peer.open, peer.callbacks)) ?? invalid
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
    const room = [...rooms.values()].find((r) => r.target.pin === target.pin && !changed)?.key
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
    for (const item of [row, row.home, ...row.tabs]) {
      const id = item.id.toLowerCase()
      if (ids.has(id)) throw failure()
      ids.add(id)
    }
  }
}

export function machineReader(
  { mode, live, cloud, connect, storage, info, signal, checkedRead, checkMachine },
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

  async function list() {
    const roster = machineRoster(await checkedRead("machines"), info)
    const peers = await keys.roster()
    return candidates(roster, peers, rooms)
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
    const entries = [...current.values()].filter((row) =>
      isDeepStrictEqual(choice.target, row.target)
    )
    if (entries.length !== 1 || !entries[0].summary.online || entries[0].summary.changed)
      throw failure()
    let trusted
    if (choice.target.saved) trusted = await keys.connected(choice.target)
    else trusted = await keys.accept(choice.target, verifyLocal)
    let room = [...rooms.values()].find((r) => r.target.pin === trusted.pin)
    if (room) {
      if (!isDeepStrictEqual(room.target, trusted)) throw failure()
      const change = await room.client.prepare(true)
      compatible(rooms, room.key, change.visible, view.workspaces)
      change.apply()
      room.name = choice.summary.name
    } else {
      const context = { info, storage, cloud, connect, signal, verifyLocal, keys, assets }
      const client = await remoteChats(context, trusted)
      room = { key: randomUUID(), name: choice.summary.name, target: trusted, client }
      try {
        compatible(rooms, room.key, client.snapshot().workspaces, view.workspaces)
        rooms.set(room.key, room)
      } catch (error) {
        client.close()
        throw error
      }
    }
    const { key, client } = room
    const { projects, launch, workspaces, symbol, upload_limit } = client.snapshot()
    compatible(rooms, key, workspaces, view.workspaces)
    return {
      machine_page: { key, name: choice.summary.name, launch, symbol, workspaces, upload_limit },
      project_page: { selected: "", projects }
    }
  }

  async function open(route) {
    try {
      signal.throwIfAborted()
      if (route === "@machines") {
        choices = new Map()
        choices = await list()
        return { route, ok: true, machine_choices: [...choices.values()].map((c) => c.summary) }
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
  return { open, sidebar, resolve: (key) => rooms.get(key)?.client }
}
