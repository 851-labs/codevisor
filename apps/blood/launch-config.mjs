import {
  available,
  fieldRole,
  fieldChoices,
  fieldId,
  parameterText,
  record,
  selectable
} from "./capability-fields.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { verifyOpeningPlan } from "./mode-catalog.mjs"
import { availableParameters } from "./model-catalog.mjs"
import { verifyOpeningSkill } from "./opening-skills.mjs"

export async function resolveConfiguration(get, path, choice) {
  const { harness, model, effort, parameters } = choice ?? {}
  const explicitModel = identifier(harness) && identifier(model)
  const validEffort = effort === "" || parameterText(effort)
  if (!explicitModel) throw new Error("Choose a harness and model.")
  if (!validEffort) throw new Error("Invalid effort choice.")

  const requested = requestedParameters(parameters)
  const query = new URLSearchParams({ cwd: path, harnessId: harness })
  const picks = []
  let scope = await inspect(get, query)

  async function select(kind, value, id) {
    const field = offeredSelection(scope, kind, value, id)
    picks.push({ kind, id: field.id, value })
    query.set(`config.${field.id}`, value)
    if (field.currentValue !== value) scope = await confirm(get, query, scope.account, picks)
  }

  await select("model", model)
  const ordered = orderedParameterIds(scope, requested)
  if (effort) await select("effort", effort)
  for (const id of ordered) await select("parameter", requested.get(id), id)
  verifyOpeningPlan(choice, scope)
  await verifyOpeningSkill(get, choice, scope)

  return {
    config: Object.fromEntries(picks.map(({ id, value }) => [id, value])),
    modelField: picks[0].id,
    account: scope.account
  }
}

export async function checkSavedConfiguration(get, session) {
  const { cwd, harnessId, harnessAccountId, configSelections = {} } = session
  const query = new URLSearchParams({ cwd, harnessId })
  for (const [id, value] of Object.entries(configSelections)) query.set("config." + id, value)
  const scope = await inspect(get, query)
  if (harnessAccountId !== undefined && scope.account !== harnessAccountId)
    throw new Error("Cannot verify the original harness account.")
  for (const [id, value] of Object.entries(configSelections)) {
    const role = fieldRole({ id })
    const field = offeredSelection(scope, role, value, id)
    if (field.id !== id || field.currentValue !== value)
      throw new Error("Saved configuration is no longer available.")
  }
}

export async function frameCapabilities(get, { harness, model, effort, models }, cwd) {
  const directory = cwd ? new URLSearchParams({ cwd }) : undefined
  const all = directory ? `capabilities?${directory}` : "capabilities"
  if (!harness && !model) return get(all)
  if (!identifier(harness) || !identifier(model)) throw new Error("Choose a harness and model.")
  const query = new URLSearchParams(directory)
  query.set("harnessId", harness)
  const catalog = await get(models ? all : `capabilities?${query}`)
  const initial = checkedScope(catalog, harness)
  const field = offeredField(initial.options, "model", model)
  let selected = initial
  if (field.currentValue !== model) {
    query.set(`config.${field.id}`, model)
    selected = await confirm(get, query, initial.account, [
      { kind: "model", id: field.id, value: model }
    ])
  }
  if (effort !== undefined) offeredField(selected.options, "effort", effort)
  return {
    harnesses: catalog.harnesses.map((row) =>
      row.harness.id === harness ? confirmedRow(row, selected) : row
    )
  }
}

function confirmedRow(row, selected) {
  const current = { ...row, configOptions: selected.options }
  if (selected.modes === undefined) delete current.modes
  else current.modes = selected.modes
  if (selected.skills === undefined) delete current.skills
  else current.skills = selected.skills
  return current
}

const maxParameters = 16

export function requestedParameters(parameters = []) {
  if (!Array.isArray(parameters) || parameters.length > maxParameters)
    throw new Error("Invalid parameter list.")

  const requested = new Map()
  for (const entry of parameters) {
    if (!parameterEntry(entry)) throw new Error("Invalid parameter choice.")
    const { field, value } = entry
    const validField =
      fieldId(field) && fieldRole({ id: field }) === "parameter" && !requested.has(field)
    if (!validField || !parameterText(value)) throw new Error("Invalid parameter choice.")
    requested.set(field, value)
  }
  return requested
}

function parameterEntry(entry) {
  return (
    record(entry) &&
    Object.keys(entry).length === 2 &&
    Object.hasOwn(entry, "field") &&
    Object.hasOwn(entry, "value")
  )
}

function orderedParameterIds(scope, requested) {
  if (!requested.size) return []
  for (const [id, value] of requested) offeredSelection(scope, "parameter", value, id)
  return [...parametersFor(scope).keys()].filter((id) => requested.has(id))
}

function parametersFor(scope) {
  scope.parameters ??= new Map(availableParameters(scope.options).map((item) => [item.field, item]))
  return scope.parameters
}

function offeredSelection(scope, kind, value, id) {
  if (kind !== "parameter") return offeredField(scope.options, kind, value)

  const parameter = parametersFor(scope).get(id)
  if (!parameter) throw new Error("Could not identify the parameter setting.")
  if (!parameter.options.some((option) => option.id === value))
    throw new Error("The selected parameter is unavailable.")
  return { id, currentValue: parameter.current }
}

async function confirm(get, query, account, picks) {
  const scope = await inspect(get, query)
  if (scope.account !== account) throw new Error("The active harness account changed.")

  for (const { kind, id, value } of picks) {
    const field = offeredSelection(scope, kind, value, id)
    const confirmed = field.id === id && field.currentValue === value
    if (!confirmed) throw new Error(`The harness did not confirm the selected ${kind}.`)
  }
  return scope
}

async function inspect(get, query) {
  return checkedScope(await get(`capabilities?${query}`), query.get("harnessId"))
}

export function checkedScope(catalog, id) {
  if (!Array.isArray(catalog?.harnesses)) throw new Error("Could not read harness capabilities.")
  const matches = catalog.harnesses.filter((row) => row?.harness?.id === id)
  if (matches.length !== 1) throw new Error("Could not identify the selected harness.")

  const {
    harness,
    configOptions,
    inspectionFailed = false,
    unappliedConfigSelections = {}
  } = matches[0]
  const ready = harness.readiness == null || harness.readiness.state === "ready"
  const inspected =
    inspectionFailed === false && Array.isArray(configOptions) && configOptions.every(record)
  if (!available(harness) || !ready) throw new Error("The selected harness is not ready.")
  if (!inspected) throw new Error("Could not inspect the selected harness.")
  if (!emptyRecord(unappliedConfigSelections)) throw new Error("The harness rejected the settings.")

  const scope = { account: activeAccount(harness.auth), options: configOptions }
  if (
    matches[0].modes !== undefined &&
    harness.readiness?.state === "ready" &&
    publicSource(matches[0])
  )
    scope.modes = matches[0].modes
  if (matches[0].skills !== undefined) scope.skills = matches[0].skills
  return scope
}

function activeAccount(auth) {
  if (auth == null) return undefined
  const { accounts = [] } = auth
  const valid = record(auth) && Array.isArray(accounts) && accounts.every(record)
  if (!valid) throw new Error("Invalid harness account data.")

  const active = accounts.filter((account) => account.isActive === true)
  const id = auth.activeAccountId ?? active[0]?.id
  if (id === undefined && active.length === 0) return undefined
  const ambiguous =
    active.length > 1 ||
    active.some((account) => account.id !== id) ||
    accounts.some((account) => account.id === id && account.isActive === false)
  if (!identifier(id) || ambiguous) throw new Error("Could not verify the active harness account.")
  return id
}

function offeredField(options, kind, value) {
  const matches = options.filter((field) => fieldRole(field) === kind)
  if (matches.length !== 1) throw new Error(`Could not identify the ${kind} setting.`)

  const [field] = matches
  const unique = fieldId(field.id) && options.filter((item) => item.id === field.id).length === 1
  if (!unique || !selectable(field)) throw new Error(`Could not verify the ${kind} setting.`)
  if (!fieldChoices(field, kind)?.get(value))
    throw new Error(`The selected ${kind} is unavailable.`)
  return field
}

function identifier(value) {
  if (typeof value !== "string" || !value || value.trim() !== value) return false
  return !/[\p{Cc}\p{Cs}]/u.test(value)
}

function emptyRecord(value) {
  return record(value) && Object.keys(value).length === 0
}
