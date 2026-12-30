import assert from "node:assert/strict"

import { choice, skillFixture, uuid } from "./launch-skills-fixture.mjs"

function modes(harness) {
  const codex = harness === "codex"
  const initial = codex ? "agent-full-access" : "bypassPermissions"
  return {
    currentModeId: initial,
    availableModes: [
      {
        id: initial,
        canonicalId: "fullAccess",
        name: codex ? "Agent (full access)" : "Bypass Permissions",
        description: codex
          ? "Codex can edit files outside this workspace and run commands with network access."
          : "Edits files and runs commands without asking."
      },
      {
        id: "plan",
        canonicalId: "plan",
        name: "Plan",
        description: codex
          ? "Plans first with full system access and no command approvals."
          : "Reads and plans only; presents a plan before making changes."
      }
    ]
  }
}

export async function planFixture(t, options = {}) {
  const { harness = "codex", configure, before, apply, after, connect, installed = true } = options
  const query = { ...choice, harness, ...options.query }
  const actions = []
  let chat
  let provider
  const fixture = await skillFixture(t, {
    installed,
    harness,
    configure(initial, selected) {
      initial.modes = modes(harness)
      selected.modes = modes(harness)
      provider = selected
      configure?.(initial, selected)
    },
    onCreate(event) {
      chat = event
      const { page, routes } = event
      const path = "POST /v1/sessions/" + page.session.id
      const runtime = {
        sessionId: "new-agent-session",
        modes: { ...structuredClone(provider.modes), currentModeId: "plan" },
        configOptions: structuredClone(provider.configOptions),
        skills: structuredClone(provider.skills)
      }
      routes[path + "/mode"] = (body, { navigation }) => {
        actions.push(body)
        assert.deepEqual(Object.keys(body).toSorted(), ["clientActionId", "modeId"])
        assert.match(body.clientActionId, uuid)
        assert.equal(body.modeId, "plan")
        const override = apply?.(body, event)
        if (override) return override
        page.session.agentSessionId = runtime.sessionId
        page.session.updatedAt = "2026-09-12T01:22:55.000Z"
        page.eventCursor++
        navigation.eventCursor++
        page.skills = structuredClone(runtime.skills)
        page.stateUpdates = [
          {
            sessionUpdate: "config_option_update",
            configOptions: structuredClone(runtime.configOptions)
          }
        ]
        after?.({ ...event, navigation, runtime })
        return { status: 202, body: { modeId: body.modeId } }
      }
      routes[path + "/connect"] = (body, { navigation }) => {
        assert.equal(body, undefined)
        return connect?.({ ...event, navigation, runtime }) ?? { status: 200, body: runtime }
      }
      before?.(event)
    }
  })
  const inspection = await fixture.inspect(query)
  const request = { ...query, text: "Plan the release", plan_ticket: inspection.plan_ticket }
  const send = (fields) => fixture.launch({ ...request, ...fields })
  return {
    ...fixture,
    inspection,
    actions,
    send,
    query,
    get chat() {
      return chat
    }
  }
}
