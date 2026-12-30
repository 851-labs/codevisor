import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { checkedScope } from "./launch-config.mjs"
import { validId } from "./records.mjs"
import { publicStep } from "./working-plan.mjs"

const known = new Map([
  [
    "codex",
    new Map([
      ["plan", "plan"],
      ["agent", "ask"],
      ["agent-full-access", "fullAccess"],
      ["read-only", "readOnly"]
    ])
  ],
  [
    "claude-code",
    new Map([
      ["plan", "plan"],
      ["default", "ask"],
      ["acceptEdits", "autoEdit"],
      ["bypassPermissions", "fullAccess"]
    ])
  ]
])

export function agentMode(page) {
  if (page.goal != null || page.session.origin !== "codevisor" || !Array.isArray(page.stateUpdates))
    return undefined
  const [state, duplicate] = page.stateUpdates.filter(
    (row) => row?.sessionUpdate === "current_mode_update"
  )
  if (!state || duplicate || !publicSource(state)) return undefined
  const current = state.currentModeId
  return known.get(page.session.harnessId)?.has(current) ? current : undefined
}

function modeList(modes, harness, current) {
  const { availableModes: list } = modes
  const supported = known.get(harness)
  if (
    !publicSource(modes) ||
    !supported ||
    !Array.isArray(list) ||
    list.length < 2 ||
    list.length > supported.size
  )
    throw new Error("Invalid agent modes")
  const unique = new Set()
  const names = new Set()
  const options = list.map((row) => {
    const { id, name, description, canonicalId } = row
    if (
      !publicSource(row) ||
      !supported.has(id) ||
      supported.get(id) !== canonicalId ||
      unique.has(id) ||
      !publicStep(name) ||
      name.length > 40 ||
      names.has(name.toLowerCase()) ||
      !publicStep(description) ||
      description.length > 320
    )
      throw new Error("Invalid agent mode")
    unique.add(id)
    names.add(name.toLowerCase())
    return { id, name, description, access: canonicalId }
  })
  if (!unique.has(current) || !unique.has("plan")) throw new Error("Unknown current mode")
  return options
}

async function inspect(get, snapshot) {
  const { harness, account, route } = snapshot.owner
  const query = new URLSearchParams({ cwd: route.root, harnessId: harness })
  const catalog = await get("capabilities?" + query)
  const scope = checkedScope(catalog, harness)
  const row = catalog.harnesses.find((entry) => entry.harness?.id === harness)
  if (scope.account !== account || row.harness.readiness?.state !== "ready" || !publicSource(row))
    throw new Error("Agent unavailable")
  return modeList(row.modes, harness, snapshot.fields.agent_mode)
}

const failure = (reason) => ({ route: "@mode", ok: false, reason })

export function modeActions({ offers, routes, changing, check, validate, write, get, capture }) {
  const approved = new WeakMap()
  return async (request) => {
    const route = routes.get(request?.session)
    const entry = offers.get(route)
    if (
      !entry?.snapshot.fields.agent_mode ||
      request.ticket !== entry.ticket ||
      changing.has(route.id) ||
      Object.keys(request).length !== 4 ||
      !validId(request.field)
    )
      return failure("changed")
    const { ticket, field, value } = request
    const inspecting = field === "inspect" && value === ""
    const choice = approved.get(entry)
    const current = entry.snapshot.fields.agent_mode
    if (
      !inspecting &&
      (!choice ||
        field !== choice.token ||
        value === current ||
        !choice.options.some((item) => item.id === value))
    )
      return failure("changed")
    approved.delete(entry)
    changing.add(route.id)
    let dispatched = false
    try {
      const fresh = await check(route)
      validate(route, entry, fresh.page, fresh)
      const options = await inspect(get, entry.snapshot)
      if (offers.get(route) !== entry || routes.get(route.id) !== route) return failure("changed")
      if (inspecting) {
        const after = await check(route)
        validate(route, entry, after.page, after)
        if (offers.get(route) !== entry || routes.get(route.id) !== route) return failure("changed")
        const modes = { token: randomUUID(), current, options }
        approved.set(entry, modes)
        return { route: "@mode", ok: true, ticket, agent_modes: structuredClone(modes) }
      }
      if (!isDeepStrictEqual(options, choice.options)) return failure("changed")
      offers.delete(route)
      const body = { modeId: value, clientActionId: randomUUID() }
      const result = await write("POST", "sessions/" + route.id + "/mode", body, (page, state) => {
        validate(route, entry, page, state)
        dispatched = true
      })
      if (!dispatched || result?.modeId !== value) return failure("unknown")
      const { navigation, page, queue } = await check(route)
      const next = capture(route, navigation, page, queue)
      if (
        !next ||
        !Number.isSafeInteger(page.eventCursor) ||
        page.eventCursor < entry.sessionCursor ||
        !Number.isSafeInteger(navigation.eventCursor) ||
        navigation.eventCursor < entry.navCursor ||
        !isDeepStrictEqual(next.owner, entry.snapshot.owner) ||
        next.fields.agent_mode !== value ||
        !isDeepStrictEqual({ ...next.fields, agent_mode: current }, entry.snapshot.fields)
      )
        return failure("unknown")
      return { route: "@mode", ok: true, ticket }
    } catch {
      if (dispatched) return failure("unknown")
      return failure(inspecting ? "unavailable" : "changed")
    } finally {
      changing.delete(route.id)
    }
  }
}

export async function modeReply(line, apply) {
  if (!apply || Buffer.byteLength(line) > 1024) return failure("changed")
  try {
    const request = JSON.parse(line.slice(6))
    const { session, ticket, field, value } = request
    if (
      !validId(session) ||
      !validId(ticket) ||
      !validId(field) ||
      Object.keys(request).length !== 4 ||
      (field === "inspect" ? value !== "" : !validId(value))
    )
      return failure("changed")
    const response = await apply(request)
    if (response?.route !== "@mode") return failure("unknown")
    if (response.ok === true && response.ticket === ticket) {
      const result = { route: "@mode", ok: true, ticket }
      if (field === "inspect") result.agent_modes = response.agent_modes
      return result
    }
    if (["unavailable", "changed"].includes(response.reason)) return failure(response.reason)
  } catch {}
  return failure("unknown")
}
