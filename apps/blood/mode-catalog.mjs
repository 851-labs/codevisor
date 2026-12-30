import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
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

export function modeList(modes, harness, current) {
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

function launchModes(harness, { modes }) {
  const current = modes.currentModeId
  const options = modeList(modes, harness, current)
  return { current, options }
}

export function inspectOpeningPlan({ harness }, scope) {
  if (!scope.modes) return undefined
  try {
    const modes = launchModes(harness, scope)
    return { modes, account: scope.account, ticket: randomUUID() }
  } catch {
    return undefined
  }
}

export function verifyOpeningPlan({ harness, plan }, scope) {
  if (!plan) return
  if (plan.account !== scope.account || !isDeepStrictEqual(plan.modes, launchModes(harness, scope)))
    throw new Error("The agent’s Plan mode changed.")
}
