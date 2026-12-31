import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { plainText } from "./question-fields.mjs"
import { timestamp, validId } from "./records.mjs"

const hosted = new Set(["daytona", "e2b", "instabox", "runpod", "vercel", "modal"])
const native = new Set(["tart", "tart-orchard", "apple-container"])

export function sandboxHost(provider) {
  if (hosted.has(provider)) return "cloud"
  if (native.has(provider)) return "mac"
  return undefined
}

function unique(rows, field) {
  const count = new Map()
  for (const row of rows) {
    if (typeof row?.[field] !== "string") continue
    const key = row[field].toLowerCase()
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  return (row) => count.get(row[field].toLowerCase()) === 1
}

function identity(row, info) {
  if (row?.state !== "ready" || row.power !== undefined) return undefined
  const {
    id,
    projectId,
    workspaceId,
    provider,
    deviceId,
    machineId,
    remoteProjectId,
    createdAt,
    createdOn,
    profileId
  } = row
  if (
    ![id, projectId, deviceId, machineId, remoteProjectId].every(validId) ||
    !timestamp(createdAt)
  )
    return undefined
  if (
    typeof workspaceId !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(workspaceId)
  )
    return undefined
  if (row.agentId !== undefined || row.agent !== undefined || row.placeholderPending === true)
    return undefined
  if (profileId !== undefined && !validId(profileId)) return undefined
  if (
    row.expiresAt !== undefined &&
    (!timestamp(row.expiresAt) || Date.parse(row.expiresAt) <= Date.now())
  )
    return undefined
  let owner
  if (hosted.has(provider) && createdOn === "codevisor-cloud") owner = "codevisor-cloud"
  if (native.has(provider) && createdOn === info.id) owner = info.cloudDeviceId
  if (!validId(owner) || deviceId === info.cloudDeviceId || machineId === info.id) return undefined
  return Object.freeze({
    id,
    projectId,
    workspaceId,
    remoteProjectId,
    deviceId,
    machineId,
    provider,
    owner,
    createdAt,
    profileId
  })
}

export function sandboxRows(rows, info) {
  const result = new Map()
  if (!Array.isArray(rows) || rows.length > 2048) return result
  const checks = ["id", "machineId", "deviceId", "workspaceId"].map((field) => unique(rows, field))
  for (const row of rows) {
    const box = identity(row, info)
    if (!box || !checks.every((check) => check(box))) continue
    const name = plainText(row.name, 180) && row.name.trim() ? row.name.trim() : "Sandbox"
    result.set(box.id, { box, name })
  }
  return result
}

export async function sandboxChoices({ info, checkedRead, keys }, rooms) {
  const options = new Map()
  const rows = sandboxRows(await checkedRead("sandboxes"), info)
  if (!rows.size) return options
  const peers = await keys.roster()
  for (const { box, name } of rows.values()) {
    const target = peers.get(box.machineId)
    if (!target?.serverId || target.deviceId !== box.deviceId) continue
    if (target.origin?.provider !== box.provider || target.origin.ownerDeviceId !== box.owner)
      continue
    const key = randomUUID()
    const changed = target.saved !== undefined && target.saved !== target.fingerprint
    const first = target.saved === undefined
    const room = [...rooms.values()].find(
      (r) => r.target.pin === target.pin && isDeepStrictEqual(r.sandbox, box) && !changed
    )?.key
    const summary = { key, name, online: target.online, changed, first, room, sandbox: true }
    options.set(key, { summary, target, sandbox: box })
  }
  return options
}

export function sandboxVerifier({ info, checkedRead }, box, verifyLocal) {
  return async () => {
    await verifyLocal()
    const rows = sandboxRows(await checkedRead("sandboxes"), info)
    if (!isDeepStrictEqual(rows.get(box.id)?.box, box)) throw new Error("Sandbox no longer ready.")
  }
}
