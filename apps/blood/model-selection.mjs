import { setTimeout as delay } from "node:timers/promises"

import { validId } from "./records.mjs"

function validChoice({ harness, model }) {
  return validId(harness) && model?.trim() && model.length <= 256 && !/\p{Cc}/u.test(model)
}

async function load(open, route) {
  const end = performance.now() + 48000
  let reply = await open(route)
  while (reply?.waiting && performance.now() < end) {
    await delay(100)
    reply = await open(route)
  }
  if (!reply?.ok || reply.waiting || reply.route !== route || !Array.isArray(reply.catalog))
    throw new Error("Model discovery failed.")
  return reply.catalog
}

function selected(catalog, { harness, model }) {
  const matches = catalog.filter((p) => p.id === harness)
  if (matches.length !== 1 || matches[0].models.filter((m) => m.id === model).length !== 1)
    throw new Error("Choose an available worktree model.")
  return matches[0]
}

export async function selectModel(values, frame, open, { interactive = false } = {}) {
  const { harness, model, effort } = values
  const preset = harness !== undefined || model !== undefined || effort !== undefined
  if (!preset && !values.models) return
  if (
    !values.worktree ||
    values.tab != null ||
    values.inspector ||
    values.preview ||
    values.worked != null ||
    values.follow != null ||
    (preset && !validChoice(values))
  )
    throw new Error("Choose a harness and model together on worktree New Chat.")

  const catalog = await load(open, "@models")
  if (values.models) {
    if (!catalog.some((provider) => provider.models?.length > 0))
      throw new Error("No worktree models available.")
    frame.models = true
  }
  frame.navigation = { ...frame.navigation, catalog }
  if (!preset) return

  let provider = selected(catalog, values)
  if (interactive && effort !== undefined && provider.configured !== model) {
    const route = "@parameters:" + JSON.stringify({ harness, model, project: "" })
    const resolved = selected(await load(open, route), values)
    if (resolved.configured !== model) throw new Error("Could not confirm model settings.")
    frame.navigation.catalog = catalog.map((p) =>
      p.id === harness ? { ...resolved, models: p.models } : p
    )
    provider = resolved
  }
  if (values.parameters && !provider.efforts?.length && !provider.parameters?.length)
    throw new Error("No available parameters for the selected model.")
  if (effort !== undefined) {
    if (!effort.trim() || provider.efforts.filter((e) => e.id === effort).length !== 1)
      throw new Error("Choose an available reasoning level.")
    frame.effort = effort
  }
  frame.harness = harness
  frame.model = model
}
