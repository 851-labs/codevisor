import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { currentConfiguration } from "./delivery-rules.mjs"
import { emptyMap } from "./initial-chat.mjs"
import { modeList, unreportedMode } from "./mode-catalog.mjs"

function matchesConfiguration(page, runtime) {
  const { session, stateUpdates } = page
  const options = runtime.configOptions
  if (!Array.isArray(options) || options.some((row) => !publicSource(row))) return false
  const mode = { sessionUpdate: "current_mode_update", currentModeId: runtime.modes.currentModeId }
  const config = { sessionUpdate: "config_option_update", configOptions: options }
  const actual = currentConfiguration(session, session, [config, mode])
  return !!actual && actual === currentConfiguration(session, session, [...stateUpdates, mode])
}

export async function liveModes(write, owner, validate, expected) {
  const { route, harness, agent } = owner
  const path = "sessions/" + route.id + "/connect"
  let snapshot
  const result = await write("POST", path, undefined, (page, state) => {
    validate(page, state)
    if (!unreportedMode(page) || page.session.agentSessionId !== agent)
      throw new Error("Session changed")
    snapshot = page
  })
  if (
    !snapshot ||
    !publicSource(result) ||
    !emptyMap(result.unappliedConfigSelections) ||
    result.sessionId !== agent ||
    !result.modes ||
    !matchesConfiguration(snapshot, result)
  )
    throw new Error("Couldn’t verify the active agent")
  const current = result.modes.currentModeId
  const options = modeList(result.modes, harness, current)
  if (!isDeepStrictEqual(options, expected)) throw new Error("Agent permissions changed")
  return current
}
