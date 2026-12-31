import { isDeepStrictEqual } from "node:util"

import { plainText } from "./question-fields.mjs"
import { timestamp, validId } from "./records.mjs"
import { editMachine, machineIcon } from "./settings-machine-editor.mjs"
import { machineKeyPage } from "./settings-machine-key.mjs"
import { savedNetworkGroup } from "./settings-network.mjs"

const remotePageSize = 198
const changed = "The machine list changed. Refresh Machines and try again."
const platforms = new Map([
  ["darwin", "macOS"],
  ["macos", "macOS"],
  ["linux", "Linux"],
  ["win32", "Windows"],
  ["windows", "Windows"],
  ["freebsd", "FreeBSD"]
])

export async function machinesPanel({
  get,
  write,
  info,
  refresh,
  cloud,
  network,
  storage,
  connect,
  signal
}) {
  const server = { id: info?.id, machineId: info?.machineId, cloudDeviceId: info?.cloudDeviceId }
  const interactive = typeof write === "function"
  const canEdit = interactive && typeof cloud === "function" && validId(server.cloudDeviceId)

  function verify(current) {
    if (!sameServer(current, server)) throw new Error(changed)
  }

  async function read() {
    verify(info)
    const result = await get("machines")
    verify(info)
    return machineRoster(result, server)
  }

  async function overview(snapshot) {
    const value = snapshot ?? (await read())
    if (interactive && network) value.network = await network.status(get)
    return value
  }

  async function reload() {
    try {
      return list(await overview())
    } catch {
      return {
        title: "Machines",
        groups: [],
        note: "Couldn’t verify the machine list. Check the local server and try again.",
        actions: [{ title: "Try Again", run: reload }]
      }
    }
  }

  function list(snapshot, offset = 0, networkNote) {
    const { local, remotes } = snapshot
    const groups = []
    const actions = []
    const here = () => list(snapshot, offset, networkNote)
    const more = offset + remotePageSize
    const row = (machine) => machineRow(machine, snapshot, here)
    if (!offset) groups.push({ title: "Local", rows: [row(local)] })

    const remote = { title: "Codevisor Cloud", rows: remotes.slice(offset, more).map(row) }
    if (!remotes.length) remote.note = "No other machines are listed."
    groups.push(remote)
    if (!offset)
      groups.push(
        snapshot.network
          ? savedNetworkGroup(snapshot.network, saveNetwork)
          : networkGroup(interactive, setLAN, networkNote, info.platform)
      )
    if (more < remotes.length) {
      actions.push({ title: "More", run: () => list(snapshot, more, networkNote) })
    }
    actions.push({ title: "Refresh", run: reload })

    const page = { title: "Machines", groups, actions }
    if (offset) page.back = () => list(snapshot, offset - remotePageSize, networkNote)
    else
      page.observe = async () => {
        const next = await overview()
        return isDeepStrictEqual(snapshot, next) ? undefined : list(next, 0, networkNote)
      }
    return page
  }

  function machineRow(machine, snapshot, back) {
    function details() {
      const page = machineDetails(machine, info, back)
      if (canEdit) {
        page.actions = [{ title: "Edit…", run: beginEdit }]
        if (storage && !machine.isCurrent && machine.label)
          page.actions.push({
            title: "Machine Key…",
            run: () =>
              machineKeyPage({
                machine,
                info,
                storage,
                cloud,
                verifyLocal,
                back: details,
                connect,
                signal,
                platforms
              })
          })
      }
      return page
    }

    async function verifyLocal() {
      const current = await get("info")
      verify(current)
      const latest = await read()
      const peer = machine.isCurrent
        ? latest.local
        : latest.remotes.find((row) => row.id === machine.id)
      if (!samePeer(latest.local, snapshot.local) || !samePeer(peer, machine))
        throw new Error(changed)
      return { ids: latest.ids, icon: current.icon, name: current.name }
    }

    function beginEdit() {
      return editMachine({ machine, server, verifyLocal, cloud, refresh, back: details, reload })
    }

    const actions = [{ title: "Details", run: details }]
    if (interactive && canDisconnect(machine, snapshot)) {
      actions.push({
        title: "Disconnect",
        destructive: true,
        confirm: `Disconnect “${machine.label}” from your Codevisor Cloud account? This signs the machine out and leaves its files in place.`,
        change: () => disconnect(machine)
      })
    }
    return { ...summary(machine, info), actions }
  }

  async function disconnect(target) {
    try {
      if (server.cloudDeviceId !== undefined) verify(await get("info"))
      const snapshot = await read()
      const peer = snapshot.remotes.find((row) => row.id === target.id)
      if (!samePeer(peer, target) || !canDisconnect(peer, snapshot)) throw new Error(changed)
    } catch {
      throw new Error(changed)
    }

    try {
      const result = await write(
        "DELETE",
        `machines/${encodeURIComponent(target.id)}`,
        undefined,
        200
      )
      refresh()
      const updated = machineRoster(result, server)
      if (updated.ids.has(target.id.toLowerCase())) throw new Error(changed)
      return list(await overview(updated))
    } catch {
      throw new Error("Couldn’t confirm the disconnect. Refresh Machines to check its status.")
    }
  }

  async function saveNetwork(revision, allowed) {
    const snapshot = await read()
    await network.apply(revision, allowed, write)
    refresh()
    return list(await overview(snapshot))
  }

  async function setLAN(allowed) {
    try {
      const snapshot = await read()
      const result = await write("PUT", "cloud/direct-paths", { allowed }, 200)
      refresh()
      const note = await networkResult(result, allowed, info.platform, get)
      return list(snapshot, 0, note)
    } catch {
      throw new Error("Couldn’t confirm the LAN setting. Check the local server and try again.")
    }
  }

  return reload()
}

function sameServer(info, server) {
  return (
    info?.kind === "local" &&
    validId(server.id) &&
    validId(server.machineId) &&
    info.id === server.id &&
    info.machineId === server.machineId &&
    info.cloudDeviceId === server.cloudDeviceId
  )
}

export function machineRoster(result, server) {
  if (!Array.isArray(result?.machines)) throw new Error(changed)
  const ids = new Set()
  const privateLabels = new Set([server.machineId, server.cloudDeviceId])
  const names = new Map()
  const remotes = []
  let local
  for (const entry of result.machines) {
    if (!validEntry(entry)) throw new Error(changed)
    const id = entry.id.toLowerCase()
    if (ids.has(id) || entry.isCurrent !== (entry.id === server.id)) throw new Error(changed)
    ids.add(id)
    privateLabels.add(entry.id)
    if (entry.id.startsWith("cloud:")) privateLabels.add(entry.id.slice(6))
    const name = folded(entry.name)
    names.set(name, (names.get(name) ?? 0) + 1)
    if (entry.ephemeral !== undefined) continue
    if (server.cloudDeviceId && entry.id === `cloud:${server.cloudDeviceId}`)
      throw new Error(changed)

    const { id: key, isCurrent, online, os, lastSeen, addedBy } = entry
    const machine = { id: key, name: entry.name, isCurrent, online, os, lastSeen, addedBy }
    if (isCurrent) local = machine
    else remotes.push(machine)
  }
  if (!local?.online) throw new Error(changed)
  for (const machine of [local, ...remotes]) {
    machine.label = label(machine.name, privateLabels)
    machine.source = label(machine.addedBy, privateLabels)
  }
  return { local, remotes, ids, names }
}

function validEntry(entry) {
  const id = entry?.id
  if (typeof id !== "string") return false
  if (!validId(id) && !(id.startsWith("cloud:") && validId(id.slice(6)))) return false
  if (typeof entry.isCurrent !== "boolean" || typeof entry.online !== "boolean") return false
  if (typeof entry.name !== "string" || !entry.name.trim()) return false
  for (const key of ["os", "lastSeen", "addedBy"]) {
    if (entry[key] !== undefined && typeof entry[key] !== "string") return false
  }
  const origin = entry.ephemeral
  return origin === undefined || (validId(origin?.provider) && validId(origin.ownerDeviceId))
}

function folded(text) {
  return text.trim().normalize("NFKC").toLowerCase()
}

function label(text, ids) {
  if (!text || text.length > 180 || ids.has(text)) return undefined
  if (plainText(text.replace(/\.local$/i, ""), 720)) return text
  return undefined
}

function canDisconnect(machine, { names }) {
  if (machine.isCurrent || !machine.label) return false
  const name = folded(machine.name)
  const id = folded(machine.id)
  return names.get(name) === 1 && (id === name || !names.has(id))
}

function samePeer(peer, target) {
  return (
    peer?.name === target.name &&
    peer.os === target.os &&
    peer.addedBy === target.addedBy &&
    peer.online === target.online
  )
}

function summary(machine, info) {
  const local = machine.isCurrent
  const platform = machine.os ?? (local ? info.platform : undefined)
  const os = platforms.get(platform?.toLowerCase())
  let location = "Codevisor Cloud"
  if (local) location = os === "macOS" ? "This Mac" : "This computer"
  let symbol = "cloud"
  if (local) symbol = machineIcon(info.icon)
  return {
    title: machine.label ?? location,
    detail: [location, os].filter(Boolean).join(" · "),
    value: machine.online ? "Online" : "Offline",
    symbol
  }
}

function machineDetails(machine, info, back) {
  const rows = [summary(machine, info)]
  if (machine.isCurrent) {
    if (plainText(info.arch, 24)) rows.push({ title: "Architecture", value: info.arch })
    if (plainText(info.version, 48)) rows.push({ title: "Server version", value: info.version })
  }
  if (timestamp(machine.lastSeen)) {
    const time = new Date(machine.lastSeen).toISOString().slice(0, 16).replace("T", " ")
    rows.push({ title: "Last seen", value: `${time} UTC` })
  }
  if (machine.source) rows.push({ title: "Added by", detail: machine.source })
  return { title: "Machine Details", groups: [{ title: "Machine", rows }], back }
}

function networkGroup(interactive, setLAN, note, platform) {
  const row = {
    title: "Connect over LAN",
    detail: "Connect directly to other machines on the local network when available."
  }
  if (interactive) {
    row.actions = [
      {
        title: "Turn On",
        confirm:
          platform === "darwin"
            ? "Allow direct connections and check local network access on this Mac?"
            : "Allow direct connections on the local network?",
        change: () => setLAN(true)
      },
      {
        title: "Turn Off",
        confirm:
          "Use only relay connections on this server? This can interrupt direct connections.",
        change: () => setLAN(false)
      }
    ]
  }
  const scope = "This applies to the running local server. Its current LAN setting is unavailable."
  return { title: "Network", rows: [row], note: note ?? scope }
}

async function networkResult(result, allowed, platform, get) {
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error(changed)
  const policy = result.pathPolicy
  if (policy === undefined) {
    const choice = allowed ? "on" : "off"
    return `The server accepted the request to turn LAN ${choice}. No active connection policy was reported.`
  }
  if (policy === "direct-only") return "The server is configured to use direct connections only."
  if (policy === "relay-only") return "The server is set to use relay connections only."
  if (policy !== "auto") throw new Error(changed)
  const enabled = "The server allows direct connections when available."
  if (!allowed || platform !== "darwin") return enabled

  const unavailable = `${enabled} Local network access couldn’t be verified.`
  try {
    const { permission } = await get("cloud/local-network")
    if (permission === "denied") {
      return "To allow LAN connections, turn on node in System Settings › Privacy & Security › Local Network."
    }
    return permission === "allowed" ? enabled : unavailable
  } catch {
    return unavailable
  }
}
