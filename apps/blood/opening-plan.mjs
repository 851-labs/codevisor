import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { leadingSkill, projectSkills, sessionSkills } from "./composer-skills.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { agentStatus, currentConfiguration } from "./delivery-rules.mjs"
import { emptyMap } from "./initial-chat.mjs"
import { agentMode, modeList } from "./mode-catalog.mjs"

export function selectedPlan(request, previous, select) {
  const token = request.plan_ticket
  if (token === undefined || token === "") return undefined
  if (typeof token !== "string") throw new Error("Invalid Plan selection")
  if (previous?.ticket === request.ticket && previous.plan?.ticket === token) return previous.plan
  const plan = select?.(request)
  if (!plan || plan.ticket !== token) throw new Error("Expired Plan selection")
  return plan
}

function ensurePublic(page) {
  const { origin, ...session } = page.session
  if (origin !== "codevisor" || !publicSource(page) || !publicSource(session))
    throw new Error("Unexpected opening session")
}

function configuration(page, live) {
  const { session, stateUpdates } = page
  if (!Array.isArray(stateUpdates)) throw new Error("Missing state")
  const types = new Set()
  for (const row of stateUpdates) {
    if (!publicSource(row) || types.has(row.sessionUpdate)) throw new Error("Conflicting state")
    types.add(row.sessionUpdate)
  }
  if (types.has("current_mode_update") && agentMode(page) !== "plan")
    throw new Error("Plan changed")
  const updates = [...stateUpdates]
  if (!types.has("current_mode_update"))
    updates.push({ sessionUpdate: "current_mode_update", currentModeId: "plan" })
  if (!types.has("config_option_update") && live)
    updates.push({ sessionUpdate: "config_option_update", configOptions: live })
  if (!types.has("config_option_update") && !live) {
    if (
      updates.some(
        (row) => !["current_mode_update", "available_commands_update"].includes(row.sessionUpdate)
      )
    )
      throw new Error("Unknown state")
    return undefined
  }
  const config = currentConfiguration(session, session, updates)
  if (!config) throw new Error("Plan configuration changed")
  return config
}

function verifySkill(key, page, extra = []) {
  const skill = leadingSkill(key.prompt.text, sessionSkills(page, extra))
  if (key.offer?.local && !extra.length && !skill) return
  if (!isDeepStrictEqual(key.offer?.skill, skill)) throw new Error("Opening skill changed")
}

export async function retainPlanDraft(check, route, validate) {
  try {
    const { navigation, page, queue } = await check(route)
    ensurePublic(page)
    const summary = navigation.sessions.find((row) => row.id === route.id)
    const agent = page.session.agentSessionId
    if (agent && agentStatus(summary, page.session, navigation.sessions) !== "current") return false
    validate(navigation, page, queue, agent)
    return true
  } catch {
    return false
  }
}

export async function startInPlan({ post, get }, key, route, validate) {
  const session = "sessions/" + route.id
  const body = { modeId: "plan", clientActionId: randomUUID() }
  let cursor
  const receipt = await post(session + "/mode", body, (page, { navigation, queue }) => {
    ensurePublic(page)
    validate(navigation, page, queue)
    cursor = page.eventCursor
  })
  if (cursor === undefined || receipt?.modeId !== "plan") throw new Error("Plan not accepted")

  let agent
  let confirmed
  function verify(navigation, page, queue) {
    ensurePublic(page)
    const { agentSessionId } = page.session
    const summary = navigation.sessions.find((row) => row.id === route.id)
    if (
      !summary ||
      page.eventCursor < cursor ||
      (agent && agent !== agentSessionId) ||
      agentStatus(summary, page.session, navigation.sessions) !== "current"
    )
      throw new Error("Agent changed")
    validate(navigation, page, queue, agentSessionId)
    const current = configuration(page, confirmed?.options)
    if (confirmed && current !== confirmed.config) throw new Error("Model changed")
    verifySkill(key, page)
    agent = agentSessionId
    cursor = page.eventCursor
  }

  async function prepare() {
    let checked
    const runtime = await post(session + "/connect", undefined, (page, { navigation, queue }) => {
      verify(navigation, page, queue)
      checked = page
    })
    if (
      !checked ||
      !publicSource(runtime) ||
      !emptyMap(runtime.unappliedConfigSelections) ||
      runtime.sessionId !== agent ||
      runtime.modes?.currentModeId !== "plan" ||
      !isDeepStrictEqual(modeList(runtime.modes, key.harness, "plan"), key.plan.modes.options)
    )
      throw new Error("Live Plan mode not confirmed")
    const options = runtime.configOptions
    const config = configuration(checked, options)
    if (!config || config !== configuration({ ...checked, stateUpdates: [] }, options))
      throw new Error("Live settings changed")
    if (confirmed && confirmed.config !== config) throw new Error("Agent configuration changed")
    if (key.offer?.local) {
      const extra = await projectSkills(get, route)
      if (!extra.length) throw new Error("Project skill missing")
      verifySkill(key, checked, extra)
    }
    confirmed = { options, config }
  }
  return { verify, prepare }
}
