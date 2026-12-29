import { fieldChoices, fieldRole } from "./capability-fields.mjs"
import { select, sessionId } from "./delivery-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"

const configRoute = "POST /v1/sessions/" + sessionId + "/config"

export async function configServer(t, options = {}) {
  const server = await queuedServer(t, options)
  const { detail, routes } = server
  const updates = detail.stateUpdates
  const defaults = { ...detail.session.configSelections }
  const picks = []
  const results = new Map()

  function configure(reply) {
    routes[configRoute] = (body, context) => {
      picks.push(structuredClone(body))
      const apply = () => applyPick(body)
      if (reply) return reply(body, context, apply)
      return apply()
    }
  }

  function applyPick(body) {
    if (!validPick(body)) return { status: 400, body: { error: "Invalid config request" } }
    const { configId, value, clientActionId } = body
    if (results.has(clientActionId)) return structuredClone(results.get(clientActionId))

    const { configOptions } = updates[0]
    const field = configOptions.find((option) => option.id === configId)
    if (!field) return { status: 500, body: { error: "Unknown config option: " + configId } }

    selectValue(server, field, value, defaults)
    server.navigation.eventCursor++
    detail.eventCursor++

    const reply = { status: 202, body: { configId, configOptions: structuredClone(configOptions) } }
    if (clientActionId !== undefined) results.set(clientActionId, structuredClone(reply))
    return reply
  }

  configure(options.configure ?? routes[configRoute])
  return { ...server, updates, picks, configure }
}

function validPick(body) {
  return (
    typeof body?.configId === "string" &&
    typeof body.value === "string" &&
    (body.clientActionId === undefined || typeof body.clientActionId === "string")
  )
}

function selectValue(server, field, value, defaults) {
  const choice = fieldChoices(field, fieldRole(field))?.get(value)
  select(server, field.id, choice?.value ?? defaults[field.id])
  if (field.id !== "model") return

  if (!choice) select(server, "effort", defaults.effort)
  select(server, "speed", defaults.speed)
}
