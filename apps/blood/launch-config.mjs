export async function resolveConfiguration(get, path, choice) {
  const { harness, model, effort } = choice ?? {}
  const explicitModel = identifier(harness) && identifier(model)
  const validEffort = effort === "" || identifier(effort)
  if (!explicitModel) throw new Error("Choose a harness and model.")
  if (!validEffort) throw new Error("Invalid effort choice.")

  const query = new URLSearchParams({ cwd: path, harnessId: harness })
  let scope = await inspect(get, query)
  const picks = []

  for (const [kind, value] of Object.entries({ model, effort })) {
    if (value === "") continue
    const field = offeredField(scope.options, kind, value)
    picks.push({ kind, id: field.id, value })
    query.set(`config.${field.id}`, value)
    if (field.currentValue !== value) scope = await confirm(get, query, scope.account, picks)
  }

  return {
    config: Object.fromEntries(picks.map(({ id, value }) => [id, value])),
    modelField: picks[0].id,
    account: scope.account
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
      row.harness.id === harness ? { ...row, configOptions: selected.options } : row
    )
  }
}

async function confirm(get, query, account, picks) {
  const scope = await inspect(get, query)
  if (scope.account !== account) throw new Error("The active harness account changed.")

  for (const { kind, id, value } of picks) {
    const field = offeredField(scope.options, kind, value)
    const confirmed = field.id === id && field.currentValue === value
    if (!confirmed) throw new Error(`The harness did not confirm the selected ${kind}.`)
  }
  return scope
}

async function inspect(get, query) {
  return checkedScope(await get(`capabilities?${query}`), query.get("harnessId"))
}

function checkedScope(catalog, id) {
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
  const inspected = inspectionFailed === false && Array.isArray(configOptions)
  if (!available(harness) || !ready) throw new Error("The selected harness is not ready.")
  if (!inspected) throw new Error("Could not inspect the selected harness.")
  if (!emptyRecord(unappliedConfigSelections)) throw new Error("The harness rejected the settings.")

  return { account: activeAccount(harness.auth), options: configOptions }
}

function activeAccount(auth) {
  if (auth == null) return undefined
  const { accounts = [] } = auth
  if (!record(auth) || !Array.isArray(accounts)) throw new Error("Invalid harness account data.")
  const active = accounts.filter((account) => account.isActive === true)
  const id = auth.activeAccountId ?? active[0]?.id
  if (id === undefined && active.length === 0) return undefined
  const ambiguous = active.length > 1 || active.some((account) => account.id !== id)
  if (!identifier(id) || ambiguous) throw new Error("Could not verify the active harness account.")
  return id
}

function offeredField(options, kind, value) {
  const matches = options.filter(fields[kind])
  if (matches.length !== 1) throw new Error(`Could not identify the ${kind} setting.`)

  const [field] = matches
  const unique = identifier(field.id) && options.filter((item) => item.id === field.id).length === 1
  if (!unique || !available(field) || typeof field.currentValue !== "string")
    throw new Error(`Could not verify the ${kind} setting.`)
  if (!offered(field.options, value)) throw new Error(`The selected ${kind} is unavailable.`)
  return field
}

const fields = {
  model: (field) => field.id === "model" || field.category === "model",
  effort: (field) => {
    if (fields.model(field) || field.id === "mode") return false
    if (field.category) return field.category === "thought_level"
    return ["thought_level", "reasoning", "effort"].includes(field.id)
  }
}

function offered(options, value) {
  if (!Array.isArray(options)) return false
  let found = false
  for (const entry of options) {
    const choices = entry?.options === undefined ? [entry] : entry.options
    if (!Array.isArray(choices)) return false
    if (entry?.options !== undefined && entry.value !== undefined) return false
    for (const item of choices) {
      if (typeof item?.value !== "string" || item.options !== undefined) return false
      if (item.value !== value) continue
      if (found || !available(entry) || !available(item)) return false
      found = true
    }
  }
  return found
}

function identifier(value) {
  if (typeof value !== "string" || !value || value.trim() !== value) return false
  return !/[\p{Cc}\p{Cs}]/u.test(value)
}

function available(item) {
  return (item.enabled ?? true) === true && !item.disabled && !item.blocked
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function emptyRecord(value) {
  return record(value) && Object.keys(value).length === 0
}
