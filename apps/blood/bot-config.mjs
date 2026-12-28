import { checkedScope, requestedParameters } from "./launch-config.mjs"
import { projectCatalog, selectFields } from "./model-catalog.mjs"
import { unique } from "./workspaces.mjs"

export function botConfig(get) {
  let editor = {}

  async function run(next, resolve) {
    editor = next
    function current() {
      if (editor !== next) fail()
    }

    async function read(query) {
      current()
      const catalog = await get(`capabilities?${query}`)
      current()
      return scopes(catalog)
    }

    try {
      const result = await resolve(read)
      current()
      return result
    } catch {
      return fail()
    }
  }

  return {
    get selectedAccount() {
      return editor.selected?.account
    },

    choices() {
      const next = {}
      return run(next, async (read) => {
        next.catalog = await read(new URLSearchParams({ cwd: "" }))
        return Array.from(next.catalog.values(), ({ provider }) => structuredClone(provider))
      })
    },

    select(choice) {
      const next = { catalog: editor.catalog }
      return run(next, async (read) => {
        const { harness, model } = choice
        const initial = next.catalog?.get(harness)
        if (!initial || !includes(initial.provider.models, model)) fail()

        next.selected = await inspect(read, initial, model)
        return structuredClone(next.selected.provider)
      })
    },

    async configuration(choice) {
      if (!editor.selected) fail()
      const next = { ...editor }
      return run(next, (read) => configuration(read, next.selected, choice))
    }
  }
}

async function configuration(read, selected, { harness, model, effort, parameters }) {
  const matches = selected.provider.id === harness && selected.provider.configured === model
  if (!matches || typeof effort !== "string" || !Array.isArray(parameters)) fail()

  const picks = overrides(selected, effort, requestedParameters(parameters))
  const applied = []
  let scope = await inspect(read, selected, model, picks)

  for (const pick of picks) {
    applied.push(pick)
    if (scope.defaults[pick.id] === pick.value) continue
    scope = await inspect(read, selected, model, picks, applied)
  }
  return scope.defaults
}

function overrides(scope, effort, requested) {
  const fields = scope.provider.parameters ?? []
  const picks = fields
    .filter(({ field }) => requested.has(field))
    .map(({ field }) => ({ id: field, value: requested.get(field) }))
  if (picks.length !== requested.size) fail()
  if (effort) picks.unshift({ id: scope.effortField, value: effort, effort: true })
  for (const pick of picks) verify(scope, pick)
  return picks
}

function verify({ provider, effortField }, { id, value, effort }) {
  if (effort) {
    if (!id || id !== effortField || !includes(provider.efforts, value)) fail()
    return
  }
  const parameter = provider.parameters?.find((entry) => entry.field === id)
  if (!parameter || !includes(parameter.options, value)) fail()
}

function includes(options, value) {
  return options.some((option) => option.id === value)
}

async function inspect(read, initial, model, picks = [], applied = []) {
  const harnessId = initial.provider.id
  const query = new URLSearchParams({ cwd: "", harnessId })
  query.set(`config.${initial.modelField}`, model)
  for (const { id, value } of applied) query.set(`config.${id}`, value)

  const scope = (await read(query)).get(harnessId)
  if (!scope || scope.account !== initial.account) fail()
  if (scope.modelField !== initial.modelField || scope.provider.configured !== model) fail()
  for (const pick of picks) verify(scope, pick)
  for (const { id, value } of applied) {
    if (scope.defaults[id] !== value) fail()
  }
  return scope
}

function scopes(catalog) {
  if (!Array.isArray(catalog?.harnesses)) fail()
  const rows = catalog.harnesses.map((row) => ({ id: row?.harness?.id, row }))
  const result = new Map()
  for (const { id, row } of unique(rows)) {
    const scope = projectScope(row)
    if (scope) result.set(id, scope)
  }
  return result
}

function projectScope(row) {
  const { harness } = row
  const checked = eligibleScope(row)
  if (!checked) return undefined
  const { account, options } = checked
  if (hidden(row) || hidden(harness) || !usableAccount(harness, account)) return undefined

  const configOptions = options.map(visibleField)
  const [provider] = projectCatalog({ harnesses: [{ ...row, configOptions }] })
  if (!provider) return undefined

  const fields = selectFields(configOptions)
  const model = fields.find((field) => field.role === "model")
  if (!model) return undefined
  const ids = new Set(model.options.map((option) => option.id))
  provider.models = provider.models.filter((option) => ids.has(option.id))
  if (!provider.models.length) return undefined
  if (!ids.has(provider.configured)) delete provider.configured

  const effort = fields.find((field) => field.role === "effort")
  const defaults = fields.filter((field) => field.current).map(({ id, current }) => [id, current])
  return {
    provider,
    account,
    modelField: model.id,
    effortField: effort?.id,
    defaults: Object.fromEntries(defaults)
  }
}

function eligibleScope(row) {
  try {
    return checkedScope({ harnesses: [row] }, row.harness.id)
  } catch {
    return undefined
  }
}

function usableAccount({ auth, id }, account) {
  if (!auth) return true
  if (!usableState(auth.state)) return false
  if (!auth.accounts?.length) return true
  const matches = auth.accounts.filter((entry) => entry.id === account)
  if (!account || matches.length !== 1) return false
  const [active] = matches
  if (hidden(active)) return false
  if (active.isActive !== undefined && active.isActive !== true) return false
  if (active.harnessId !== undefined && active.harnessId !== id) return false
  return usableState(active.authState)
}

function usableState(state) {
  return state === undefined || state === "authenticated" || state === "notRequired"
}

function visibleField(field) {
  const mode = field.id === "mode" || field.category === "mode"
  if (!mode && hidden(field)) return { ...field, disabled: true }
  if (!field.id || typeof field.currentValue !== "string") return { ...field, disabled: true }
  if (!Array.isArray(field.options)) return field
  if (!field.options.every(validEntry)) return { ...field, disabled: true }
  return { ...field, options: field.options.map(visibleEntry) }
}

function validEntry(entry) {
  if (entry?.options === undefined) return simple(entry)
  return entry.value === undefined && Array.isArray(entry.options) && entry.options.every(simple)
}

function simple(entry) {
  return (
    typeof entry?.value === "string" && entry.options === undefined && entry.group === undefined
  )
}

function visibleEntry(entry) {
  if (hidden(entry)) return { ...entry, disabled: true }
  if (entry.options) return { ...entry, options: entry.options.map(visibleEntry) }
  return entry
}

function hidden(item) {
  return (
    item.hidden || item.visible === false || item.disabled || item.blocked || item.enabled === false
  )
}

function fail() {
  throw new Error("Could not verify bot settings.")
}
