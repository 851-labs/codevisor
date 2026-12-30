import { randomUUID } from "node:crypto"

import { isProfileRecord, localMachineKey } from "./local-profile.mjs"
import { validId } from "./records.mjs"

const policies = new Set(["auto", "direct-only", "relay-only", "inactive"])
const unavailable = "Couldn’t confirm this Mac’s LAN preference. Refresh Machines and try again."

function check(value) {
  if (!value) throw new Error(unavailable)
}

function receipt(result) {
  check(isProfileRecord(result))
  if (!Object.hasOwn(result, "pathPolicy")) return "inactive"
  const policy = result.pathPolicy
  check(policy !== "inactive" && policies.has(policy))
  return policy
}

export function networkPreference({ storage, mode, record, info, checkMachine }) {
  if (mode !== "interactive" || info?.platform !== "darwin" || typeof storage !== "function")
    return undefined
  const read = storage("lan-preference")
  const owner = localMachineKey(info)
  const boot = record.bootId
  check(validId(boot))

  function load() {
    const { profile, save } = read()
    const saved = profile[owner]
    if (saved !== undefined) {
      check(
        isProfileRecord(saved) &&
          validId(saved.revision) &&
          typeof saved.allowed === "boolean" &&
          validId(saved.boot)
      )
      check(saved.policy === "pending" || policies.has(saved.policy))
    }
    function recordChoice(value) {
      profile[owner] = value
      save()
    }
    return { saved, recordChoice }
  }

  async function verify() {
    const machine = await checkMachine()
    check(machine.platform === "darwin" && localMachineKey(machine) === owner)
  }

  async function apply(expected, allowed, write) {
    const release = read().acquire()
    try {
      await verify()
      const current = load()
      check(current.saved?.revision === expected && typeof allowed === "boolean")
      const pending = { boot, allowed, revision: randomUUID(), policy: "pending" }
      current.recordChoice(pending)
      await verify()
      const issued = load()
      check(issued.saved?.revision === pending.revision && issued.saved.policy === "pending")
      const result = await write("PUT", "cloud/direct-paths", { allowed }, 200)
      const policy = receipt(result)
      await verify()
      issued.recordChoice({ ...pending, policy })
      const fresh = load().saved
      check(
        fresh?.revision === pending.revision && fresh.allowed === allowed && fresh.policy === policy
      )
    } finally {
      release()
    }
  }

  async function restore(write) {
    const { saved } = load()
    if (!saved || saved.policy === "pending" || saved.boot === boot) return
    await apply(saved.revision, saved.allowed, write)
  }

  async function status(get) {
    try {
      const { saved } = load()
      if (!saved) return {}
      const { allowed, policy, revision } = saved
      const applied = saved.boot === boot && policy !== "pending"
      const result = { revision, allowed, policy, applied }
      if (!applied || !allowed || policy === "relay-only" || policy === "inactive") return result
      try {
        await verify()
        const response = await get("cloud/local-network")
        await verify()
        const permission = response?.permission
        if (permission === "denied" || permission === "allowed") result.permission = permission
      } catch {
        result.permission = undefined
      }
      check(load().saved?.revision === revision)
      return result
    } catch {
      return { failed: true }
    }
  }

  return { restore, status, apply, verify }
}

function policyNote(state) {
  if (!state.applied)
    return "This choice hasn’t been confirmed by the running server. Apply it again or choose a different setting."
  if (state.policy === "direct-only")
    return "The server is configured to use direct connections only."
  if (state.policy === "relay-only") return "The server is set to use relay connections only."
  if (state.policy === "inactive")
    return "The server accepted your choice. There is no active connection policy to report."
  if (!state.allowed) return "The server still allows direct connections when available."
  if (!state.permission)
    return "The server allows direct connections. Local network access couldn’t be verified."
  if (state.permission === "denied") return "Local network access is blocked on this Mac."
  return "The server allows direct connections when available."
}

export function savedNetworkGroup(state, set) {
  const row = {
    title: "Connect over LAN",
    detail: "Use direct connections to other machines when available."
  }
  const group = { title: "Network", rows: [row] }
  if (state.failed) {
    group.note = unavailable
    return group
  }
  const apply = (allowed, title) => ({
    title,
    confirm: allowed
      ? "Allow direct connections and check local network access on this Mac? Blood will apply this setting when you connect interactively after a server restart."
      : "Turn off direct connections on this Mac? This can interrupt active connections. Blood will apply this setting when you connect interactively after a server restart.",
    change: () => set(state.revision, allowed)
  })
  if (!state.revision) {
    row.actions = [apply(true, "Set Up…"), apply(false, "Turn Off")]
    return group
  }
  group.note = policyNote(state)
  if (!state.applied) {
    row.actions = [apply(true, "Turn On"), apply(false, "Turn Off")]
    return group
  }
  row.checked = state.allowed
  row.actions = [apply(!state.allowed, state.allowed ? "Turn Off" : "Turn On")]
  if (state.permission === "denied")
    group.rows.push({
      title: "Local Network",
      detail: "Turn on node in System Settings under Privacy & Security → Local Network.",
      networkPrivacy: true
    })
  return group
}
