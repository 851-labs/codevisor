import { hash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { isProfileRecord, localProfile } from "./local-profile.mjs"
import { identifier } from "./question-fields.mjs"
import { validId } from "./records.mjs"

const limit = 4096
const digest = /^[a-f0-9]{64}$/

function requireMatch(value) {
  if (!value) throw new Error("Couldn’t verify the machine identity.")
}

function fingerprint(key) {
  requireMatch(typeof key === "string" && /^[a-zA-Z0-9_-]{43}$/.test(key))
  const bytes = Buffer.from(key, "base64url")
  requireMatch(bytes.length === 32 && bytes.toString("base64url") === key && bytes.some(Boolean))
  return hash("sha256", bytes)
}

function machineIndex(account, server, sandbox) {
  requireMatch(identifier(account?.userId) && account.ok !== false)
  requireMatch(Array.isArray(account.machines) && account.machines.length <= limit)
  const devices = new Set()
  const servers = new Set()
  const peers = new Map()
  let home
  for (const row of account.machines) {
    requireMatch(validId(row?.deviceId))
    const origin = row.ephemeral
    if (origin !== undefined) {
      requireMatch(sandbox && validId(origin?.ownerDeviceId) && validId(origin?.provider))
    }
    requireMatch(row.serverId === undefined || validId(row.serverId))
    requireMatch(typeof row.online === "boolean" && typeof row.name === "string" && row.name.trim())
    const id = row.serverId ?? "cloud:" + row.deviceId
    requireMatch(!devices.has(row.deviceId.toLowerCase()) && !servers.has(id.toLowerCase()))
    servers.add(id.toLowerCase())
    devices.add(row.deviceId.toLowerCase())
    if (row.deviceId === server.cloudDeviceId) {
      requireMatch(id === server.id && origin === undefined)
      home = row
    } else {
      requireMatch(id.toLowerCase() !== server.id.toLowerCase())
      if (!row.publicKey || (sandbox && !origin)) continue
      const pin = hash("sha256", JSON.stringify([account.userId, row.deviceId]))
      peers.set(id, {
        id,
        userId: account.userId,
        deviceId: row.deviceId,
        name: row.name,
        online: row.online,
        serverId: row.serverId,
        publicKey: row.publicKey,
        fingerprint: fingerprint(row.publicKey),
        ...(origin && {
          origin: { provider: origin.provider, ownerDeviceId: origin.ownerDeviceId }
        }),
        pin
      })
    }
  }
  requireMatch(home?.online)
  return peers
}

function preferences(storage) {
  const { profile, save } = localProfile(storage, "machine-keys")()
  requireMatch(isProfileRecord(profile))
  const entries = Object.entries(profile)
  requireMatch(entries.length <= limit)
  for (const [key, value] of entries)
    requireMatch(digest.test(key) && typeof value === "string" && digest.test(value))
  return { profile, save }
}

export function confirmedMachine(target) {
  requireMatch(identifier(target?.userId) && validId(target.deviceId) && validId(target.serverId))
  requireMatch(target.online === true && target.id === target.serverId)
  requireMatch(
    target.saved === target.fingerprint && target.fingerprint === fingerprint(target.publicKey)
  )
}

export function machineKeys({ info, cloud, storage, sandbox = false }) {
  const server = { id: info.id, cloudDeviceId: info.cloudDeviceId, machineId: info.machineId }
  function verify() {
    requireMatch(info.kind === "local" && typeof cloud === "function" && storage)
    for (const [field, value] of Object.entries(server))
      requireMatch(validId(value) && info[field] === value)
  }

  async function roster() {
    verify()
    const listing = await cloud(sandbox ? "sandboxKeys" : "machineKeys", {})
    verify()
    const peers = machineIndex(listing, server, sandbox)
    const { profile } = preferences(storage)
    for (const peer of peers.values()) peer.saved = profile[peer.pin]
    return peers
  }

  async function account() {
    verify()
    const listing = await cloud(sandbox ? "sandboxKeys" : "machineKeys", {})
    verify()
    machineIndex(listing, server, sandbox)
    return listing.userId
  }

  async function inspect(id) {
    const target = (await roster()).get(id)
    requireMatch(target)
    return Object.freeze(target)
  }

  function remember(target) {
    verify()
    const { profile, save } = preferences(storage)
    requireMatch(profile[target.pin] === target.saved)
    if (target.saved === undefined) requireMatch(Object.keys(profile).length < limit)
    profile[target.pin] = target.fingerprint
    save()
    requireMatch(preferences(storage).profile[target.pin] === target.fingerprint)
    return Object.freeze({ ...target, saved: target.fingerprint })
  }

  async function accept(reviewed, fresh) {
    const current = await inspect(reviewed.id)
    requireMatch(isDeepStrictEqual(current, reviewed))
    await fresh()
    return remember(current)
  }

  async function connected(target) {
    confirmedMachine(target)
    const current = await inspect(target.id)
    requireMatch(isDeepStrictEqual(current, target))
    return current
  }

  return { roster, inspect, accept, connected, account }
}
