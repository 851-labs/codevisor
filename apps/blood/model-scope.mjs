import { checkoutIdentity } from "./delivery-rules.mjs"
import { discoverModels } from "./discovery.mjs"
import { checkedScope, frameCapabilities } from "./launch-config.mjs"
import { launchFolder, verifyProject } from "./launch-project.mjs"
import { inspectOpeningPlan } from "./mode-catalog.mjs"
import { projectCatalog } from "./model-catalog.mjs"
import { openingSkills } from "./opening-skills.mjs"
import { validId } from "./records.mjs"
import { assignedSandbox } from "./remote-checkout.mjs"

const prefix = "@parameters:"

function modelQuery(route, catalog) {
  if (!route.startsWith(prefix) || Buffer.byteLength(route) > 4096)
    throw new Error("Invalid model selection.")
  const choice = JSON.parse(route.slice(prefix.length))
  const { harness, model, project, workspace = "" } = choice
  if (
    Object.keys(choice).length !== (Object.hasOwn(choice, "workspace") ? 4 : 3) ||
    (workspace !== "" && (!validId(workspace) || !validId(project))) ||
    !validId(harness) ||
    (project !== "" && !validId(project))
  )
    throw new Error("Invalid model scope.")
  const providers = catalog?.filter((p) => p.id === harness)
  if (providers?.length !== 1 || providers[0].models.filter((m) => m.id === model).length !== 1)
    throw new Error("Choose an available model.")
  return { harness, model, project, workspace }
}

function scopeFolder({ info, navigation, projects }, project) {
  if (!project) return undefined
  const options = projects.filter((p) => p.id === project && !p.unavailable)
  if (options.length !== 1) throw new Error("Choose an available local project.")
  const folder = launchFolder(navigation.projects, info.id, project, assignedSandbox(info))
  return { ...folder, server: info.id, identity: checkoutIdentity(folder.path, info) }
}

async function inspect(source, inspection, catalog) {
  const { choice } = inspection
  const { get, defaults } = source
  const folder = choice.workspace
    ? source.sides.lookup(choice)
    : scopeFolder(source, choice.project)
  const verify = async () => {
    if (!folder) return
    const navigation = await get("navigation")
    if (choice.workspace) await source.sides.verify(folder, navigation)
    else verifyProject(folder, navigation.projects)
  }
  await verify()
  const result = await frameCapabilities(get, choice, folder?.path)
  const scope = checkedScope(result, choice.harness)
  if (defaults) {
    const { account } = scope
    if (
      !defaults.matches(
        catalog.find((p) => p.id === choice.harness),
        account
      )
    )
      throw new Error("The active harness account changed.")
  }
  const project = defaults?.project ?? projectCatalog
  const selected = project(result).filter((p) => p.id === choice.harness)
  if (selected.length !== 1 || selected[0].configured !== choice.model)
    throw new Error("The harness did not offer this model.")
  await verify()
  inspection.plan = inspectOpeningPlan(choice, scope)
  inspection.skills = openingSkills({ choice, scope, verify, get })
  return selected
}

export function modelScope(source) {
  let current
  return {
    extend(navigation, projects) {
      source = { ...source, navigation, projects }
    },
    refresh() {
      current = undefined
    },
    open(route, catalog) {
      if (current?.route !== route) {
        const choice = modelQuery(route, catalog)
        const inspection = { route, choice }
        inspection.read = discoverModels(() => inspect(source, inspection, catalog))
        current = inspection
      }
      const reply = current.read()
      if (!reply.ok) current = undefined
      else if (!reply.waiting) {
        current.selected = reply.catalog
        const options = !current.choice.workspace && source.defaults?.options(reply.catalog[0])
        if (options) return { ...reply, route, preferred_options: options }
      }
      return { ...reply, route }
    },
    get planTicket() {
      return current?.selected && current.plan?.ticket
    },
    plan(request) {
      const option = current?.selected && current.plan
      if (
        !option ||
        request.plan_ticket !== option.ticket ||
        request.harness !== current.choice.harness ||
        request.model !== current.choice.model ||
        request.project !== current.choice.project ||
        (request.workspace ?? "") !== current.choice.workspace
      )
        return undefined
      return option
    },
    get skillTicket() {
      return current?.selected && current.skills.ticket
    },
    loadSkills(route) {
      const active = current
      if (!active?.selected) return { route, ok: false }
      return active.skills.load(route, () => current === active)
    },
    skill(request) {
      return current?.selected && current.skills.select(request)
    },
    catalog(key, defaults) {
      if (!current || !key) return defaults
      const { choice, selected } = current
      if (
        (key.workspace ?? "") !== choice.workspace ||
        key.project !== choice.project ||
        key.harness !== choice.harness ||
        key.model !== choice.model
      )
        return defaults
      if (!key.offer && current.skills?.needsTicket(key.prompt?.text)) return undefined
      return selected
    }
  }
}

export function offeredParameters(provider, requested) {
  if (!Array.isArray(requested) || requested.length > 16) return false
  const seen = new Set()
  for (const pick of requested) {
    if (!pick || typeof pick !== "object" || Object.keys(pick).length !== 2 || seen.has(pick.field))
      return false
    const matches = provider.parameters?.filter((field) => field.field === pick.field)
    if (
      matches?.length !== 1 ||
      matches[0].options.filter((option) => option.id === pick.value).length !== 1
    )
      return false
    seen.add(pick.field)
  }
  return true
}
