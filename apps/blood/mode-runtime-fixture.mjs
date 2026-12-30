import assert from "node:assert/strict"

import { sessionId } from "./delivery-fixture.mjs"

export const connection = "POST /v1/sessions/" + sessionId + "/connect"
export const change = "POST /v1/sessions/" + sessionId + "/mode"

export function liveAgent({ detail, routes, provider, writes }, current) {
  const state = {
    reads: 0,
    active: {
      sessionId: detail.session.agentSessionId,
      modes: { ...structuredClone(provider.modes), currentModeId: current },
      configOptions: structuredClone(detail.stateUpdates[0].configOptions)
    }
  }
  routes[connection] = (body) => {
    assert.equal(body, undefined)
    state.reads++
    return { status: 200, body: state.active }
  }
  routes[change] = (body) => {
    writes.push(body)
    if (!state.ignore) state.active.modes.currentModeId = body.modeId
    detail.eventCursor++
    return { status: 202, body: { modeId: body.modeId } }
  }
  return state
}
