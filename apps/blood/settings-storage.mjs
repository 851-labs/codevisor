import { isDeepStrictEqual } from "node:util"

import { safeProjectPath, safeProjectText } from "./settings-projects.mjs"

const diskKinds = new Map([
  ["internal", "Internal"],
  ["external", "External"],
  ["network", "Network"]
])
const stages = new Set(["copying", "switching", "cleaning"])
const stale = "Storage changed on this machine. Review the current disks before trying again."
const cancelled =
  "Move cancelled. Your workspaces and cloned projects are still on the original disk."
const unchanged =
  "Codevisor couldn’t confirm this change. Check the current disk before trying again."
const description =
  "Where Codevisor keeps workspaces and cloned projects. Folders you added yourself never move."

function requireValue(valid) {
  if (!valid) throw new Error("Invalid workspace storage")
}

function size(value) {
  requireValue(Number.isSafeInteger(value) && value >= 0)
  return value
}

function formatted(bytes) {
  const units = ["bytes", "KB", "MB", "GB", "TB", "PB"]
  let index = 0
  let value = bytes
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000
    index += 1
  }
  return Number(value.toFixed(index && value < 100 ? 1 : 0)) + " " + units[index]
}

export function storageId(id) {
  return id === "home" || (safeProjectPath(id) && id.length <= 1024)
}

function diskRecord(row) {
  const { id, name, kind, folder, freeBytes } = row
  requireValue(storageId(id) && diskKinds.has(kind))
  requireValue(safeProjectText(name, 256) && name.trim() === name)
  requireValue(safeProjectPath(folder) && folder.length <= 1500)
  const free = freeBytes === undefined ? "" : formatted(size(freeBytes)) + " free"
  return { id, name, kind, folder, free }
}

function state(data) {
  const { diskId, connected, disks, move, failure } = data
  requireValue(typeof connected === "boolean" && Array.isArray(disks) && disks.length <= 160)
  const records = disks.map(diskRecord)
  requireValue(new Set(records.map((disk) => disk.id)).size === records.length)
  requireValue(new Set(records.map((disk) => disk.folder)).size === records.length)
  const current = records.find((disk) => disk.id === diskId)
  requireValue(current)
  const storage = { connected, current, records }
  if (move !== undefined) {
    requireValue(failure === undefined && storageId(move.diskId) && stages.has(move.state))
    requireValue(size(move.copiedBytes) <= size(move.totalBytes))
    storage.move = {
      diskId: move.diskId,
      state: move.state,
      copiedBytes: move.copiedBytes,
      totalBytes: move.totalBytes
    }
  }
  if (failure !== undefined) {
    requireValue(typeof failure === "string")
    storage.failure = safeProjectText(failure, 1024) ? failure : "The disk move failed."
  }
  return storage
}

function status(storage) {
  const { current, move, connected } = storage
  if (move) {
    if (move.state === "switching") return "Finishing up. Chats are paused for a moment."
    if (move.state === "cleaning") return "Removing the old copy…"
    if (!move.totalBytes) return "Getting ready to move…"
    return "Moving " + formatted(move.copiedBytes) + " of " + formatted(move.totalBytes)
  }
  if (!connected) return "Not connected. Connect this disk to use these workspaces."
  return current.free || diskKinds.get(current.kind)
}

function shown(storage) {
  const id = storage.move?.diskId
  return storage.records.find((disk) => disk.id === id) ?? storage.current
}

export async function projectLocation(get) {
  let data
  try {
    data = await get("storage")
  } catch (error) {
    if (error?.status !== 404) throw error
    const folder = (await get("projects/clone-settings"))?.baseFolder
    return { clone_folder: safeProjectPath(folder) ? folder : "" }
  }
  const storage = state(data)
  const disk = shown(storage)
  return {
    clone_folder: "",
    storage: {
      name: disk.name,
      folder: disk.folder,
      detail: status(storage),
      failure: storage.failure ?? "",
      moving: !!storage.move
    }
  }
}

export async function readProjectSettings(route, projects, get, computers = []) {
  const place = await projectLocation(get).catch(() => ({ clone_folder: "" }))
  const rows = await projects.inspectProjects()
  const connected = computers.some((c) => c.projects)
  return {
    ok: true,
    route,
    project_rows: rows,
    ...place,
    ...(connected && { project_computers: true })
  }
}

function sameDisk(disk, prior) {
  return (
    !!disk &&
    !!prior &&
    disk.id === prior.id &&
    disk.folder === prior.folder &&
    disk.kind === prior.kind &&
    disk.name === prior.name
  )
}

function sameCopy(now, prior) {
  return (
    now?.state === "copying" &&
    prior?.state === "copying" &&
    now.diskId === prior.diskId &&
    now.copiedBytes >= prior.copiedBytes &&
    (!prior.totalBytes || now.totalBytes === prior.totalBytes)
  )
}

function moveTo(storage, disk) {
  return (
    storage.connected &&
    !storage.move &&
    disk.id !== storage.current.id &&
    (disk.id === "home" || disk.folder === disk.id + "/codevisor")
  )
}

export async function storagePanel({ get, write, refresh }) {
  const read = async () => state(await get("storage"))

  async function apply(prior, target) {
    const current = await read()
    if (!write || !sameDisk(current.current, prior.current)) return page(current, stale)
    const disk = current.records.find((row) => row.id === target?.id)
    if (target) {
      if (!sameDisk(disk, target) || !moveTo(current, disk) || current.failure !== prior.failure)
        return page(current, stale)
    } else if (!sameCopy(current.move, prior.move)) return page(current, stale)

    let receipt
    try {
      if (target) receipt = state(await write("PUT", "storage", { diskId: target.id }, 200))
      else receipt = state(await write("DELETE", "storage/move", undefined, 200))
    } catch {
      return page(await read(), unchanged)
    } finally {
      refresh()
    }
    const latest = await read()
    if (target) {
      function accepted(data) {
        const dest = data.records.find((row) => row.id === target.id)
        return (
          sameDisk(dest, target) &&
          (data.move
            ? data.move.diskId === target.id &&
              (sameDisk(data.current, current.current) || sameDisk(data.current, target))
            : !data.failure && data.connected && sameDisk(data.current, target))
        )
      }
      if (!accepted(receipt) || !accepted(latest)) return page(latest, unchanged)
      return page(latest, latest.move ? undefined : "Moved to “" + target.name + "”.")
    }
    const stopped = (data) => !data.move && !data.failure && sameDisk(data.current, current.current)
    return page(latest, stopped(receipt) && stopped(latest) ? cancelled : unchanged)
  }

  function page(storage, notice) {
    const { current, move, failure } = storage
    const progress = status(storage)
    const item = shown(storage)
    const actions = []
    if (write && move?.state === "copying") {
      actions.push({
        title: "Cancel Move",
        confirm:
          "Cancel this copy? Workspaces and cloned projects will stay on “" + current.name + "”.",
        change: () => apply(storage)
      })
    }
    const rows = storage.records.map((disk) => {
      const row = {
        title: disk.name,
        detail: disk.folder,
        value: [item.id === disk.id ? "Selected" : diskKinds.get(disk.kind), disk.free]
          .filter(Boolean)
          .join(" · ")
      }
      if (write && moveTo(storage, disk)) {
        row.actions = [
          {
            title: "Move…",
            confirm:
              "Move all workspaces and cloned projects on this machine to “" +
              disk.name +
              "” (" +
              disk.folder +
              ")? You can keep working while they copy. At the end, chats pause for a moment and open terminals restart.",
            change: () => apply(storage, disk)
          }
        ]
      }
      return row
    })
    return {
      title: "Storage",
      note: [notice, failure, description].filter(Boolean).join("\n"),
      groups: [
        {
          rows: [
            { title: item.name, value: move ? "Moving" : "Current disk", detail: progress, actions }
          ]
        },
        { title: "Storage disk", rows }
      ],
      ...(move?.state === "copying" &&
        move.totalBytes > 0 && {
          storageProgress: Math.floor((move.copiedBytes / move.totalBytes) * 1000)
        }),
      updating: !!move,
      observe: async () => {
        const next = await read()
        if (isDeepStrictEqual(next, storage)) return undefined
        return page(next)
      }
    }
  }

  return page(await read())
}
