import { discoverModels } from "./discovery.mjs"
import { frameCapabilities } from "./launch-config.mjs"
import { projectCatalog } from "./model-catalog.mjs"
import { modelHelp } from "./model-help.mjs"

const path = "@defaults"

export function worktreeModels({
  checkMachine,
  get,
  mode,
  frame,
  selected,
  projects,
  defaults,
  live
}) {
  let catalog
  let changed = false
  const project = defaults?.project ?? projectCatalog
  const recovery = new WeakMap()
  async function load() {
    const capabilities = await get("capabilities")
    const items = project(capabilities)
    if (mode === "interactive") recovery.set(items, modelHelp(capabilities, items))
    return items
  }
  const models =
    frame || mode === "read-only"
      ? undefined
      : discoverModels(load, {
          manual: mode === "interactive"
        })

  function panel(read) {
    if (mode !== "interactive") return read
    return async (line) => {
      const reply = await read(line)
      if (
        !changed ||
        !reply.ok ||
        reply.waiting ||
        reply.panel?.tab !== "harnesses" ||
        reply.panel.auth_pending
      )
        return reply
      changed = false
      return { ...reply, models_changed: true }
    }
  }

  function refresh() {
    catalog = undefined
    projects.settings.refresh()
    models?.refresh()
  }

  async function open(id) {
    if (id === "@models-refresh" && mode === "interactive" && models) {
      if (!models().waiting) refresh()
      return { route: id, ok: true, waiting: true }
    }
    if (models && live && id.startsWith("@opening-skills:")) {
      const settings = projects.settings
      const ticket = settings.skillTicket
      const reply = await settings.loadSkills(id)
      await checkMachine()
      if (settings !== projects.settings || settings.skillTicket !== ticket)
        return { route: id, ok: false }
      return reply
    }
    if (models && id.startsWith("@parameters:")) {
      const settings = projects.settings
      const reply = settings.open(id, catalog)
      if (!reply.ok || reply.waiting) return reply
      const ticket = settings.skillTicket
      await checkMachine()
      if (settings !== projects.settings || settings.skillTicket !== ticket)
        return { route: id, ok: false }
      if (!live) return reply
      const plan = settings.planTicket
      return { ...reply, skill_ticket: ticket, ...(plan && { plan_ticket: plan }) }
    }
    if (id === "@models" && frame) {
      await selected?.verify()
      const result = await frameCapabilities(get, frame, selected?.path)
      return { route: id, ok: true, catalog: projectCatalog(result) }
    }
    if (id === "@models" && models) {
      const reply = models()
      if (!reply.waiting && reply.ok) {
        await checkMachine()
        catalog = reply.catalog
        const preferred = defaults?.preferred(catalog)
        const help = recovery.get(catalog)
        if (preferred || help?.length) {
          return {
            ...reply,
            ...(preferred && { preferred_model: preferred }),
            ...(help?.length && { model_help: help })
          }
        }
      }
      return reply
    }
    throw new Error("Unavailable model request")
  }

  async function change(line) {
    const failed = { route: path, ok: false }
    if (
      !defaults ||
      typeof line !== "string" ||
      !line.startsWith(path + ":") ||
      Buffer.byteLength(line) > 8192
    )
      return failed
    try {
      const choice = JSON.parse(line.slice(path.length + 1))
      if (!choice || typeof choice !== "object" || Array.isArray(choice)) return failed
      if (!Object.hasOwn(choice, "kind"))
        return { route: path, ok: await projects.defaults.change(choice) }
      await checkMachine()
      const list = choice.kind === "model" ? catalog : projects.settings.catalog(choice)
      return { route: path, ok: defaults.change(choice, list) }
    } catch {
      return failed
    }
  }

  return {
    catalog: (key) => projects.settings.catalog(key, catalog),
    plan: (request) => projects.settings.plan(request),
    skill: (request) => projects.settings.skill(request),
    change: defaults ? change : undefined,
    refresh: () => {
      changed = true
      refresh()
    },
    panel,
    open
  }
}
