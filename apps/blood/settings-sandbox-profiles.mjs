import { fieldId, record } from "./capability-fields.mjs"
import { identifier, publicText } from "./question-fields.mjs"

const pageSize = 200
const inputBytes = 4096
const maxFields = 12
const unsafeText =
  /[\p{C}\p{Zl}\p{Zp}<>/\\@=]|\b\w+:\S|\b[\w-]{32,}|(?:^|\s)--?\w|(?:\w\.)+[a-z]{2,}\b/iu
const privateText =
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza)[\w-]+|\b(?:oauth|auth|jwt|username)\b/i
const sensitive =
  /auth|passw|token|secret|credential|username|login|command|argument|args|script|url|key|cookie|certificate/i
const referenceFields = new Set([
  "image",
  "template",
  "macImage",
  "snapshot",
  "windowsSnapshot",
  "reservation",
  "templateId",
  "gpu",
  "dataCenter",
  "size"
])

export function label(value, fallback = "", limit = 180) {
  if (!publicText(value) || unsafeText.test(value) || privateText.test(value) || !value.trim())
    return fallback
  return value.trim().slice(0, limit).toWellFormed()
}

export function listing(source, offset = 0, back = source.back) {
  const page = { ...source, title: source.title.slice(0, 120).toWellFormed(), groups: [], back }
  const here = () => page
  let count = 0
  for (const group of source.groups) {
    const start = Math.max(0, offset - count)
    const end = offset + pageSize - count
    const rows = group.rows
      .slice(start, end)
      .map((row) => (typeof row === "function" ? row(here) : row))
    if (rows.length) page.groups.push({ ...group, rows })
    count += group.rows.length
    if (count > offset + pageSize) break
  }
  page.actions = [...(source.actions ?? [])]
  if (count > offset + pageSize)
    page.actions.push({ title: "More", run: () => listing(source, offset + pageSize, here) })
  return page
}

export function optionRows(provider, options) {
  const rows = fieldsFor({ provider, options }).map((field) => {
    const title = field.title
    if (!field.items?.length) {
      const detail = field.type === "number" ? range(field) : field.note
      return { title, detail }
    }
    const detail = field.items
      .map((item) => item.label)
      .join(" · ")
      .slice(0, 512)
      .toWellFormed()
    return (back) => ({
      title,
      detail,
      actions: [{ title: "View", run: () => choicesPage(field, field.initial, back) }]
    })
  })
  if (!rows.length) rows.push({ title: "No configurable options" })
  return rows
}

export function profilePage(context) {
  const { profile, provider, options } = context
  const name = profile?.name ?? defaultName(provider)
  const fields = fieldsFor(context)
  const warning = editWarning(context, fields, name)
  const editable = Boolean(context.save && !warning)
  const note = [warning, options.note].filter(Boolean).join(" ")
  const draft = Object.fromEntries(fields.map((field) => [field.key, field.initial]))
  return form({ ...context, fields, editable, note }, { name, draft })
}

function defaultName(provider) {
  const noun = label(provider.sandboxNoun, "Sandbox")
  return noun[0].toUpperCase() + noun.slice(1)
}

function editWarning({ profile, provider, account }, fields, name) {
  if (!account || !provider) return "The provider for this profile is unavailable."
  const keys = new Set(fields.map((field) => field.key))
  const unsupported = provider.profileFields.some((field) => field.required && !keys.has(field.key))
  const missing = Object.keys(profile?.values ?? {}).some((key) => !keys.has(key))
  if (missing || unsupported || fields.length !== keys.size || !validName(name))
    return "This profile includes settings that can only be edited in Codevisor on macOS."
  if (fields.length + 2 > pageSize || fields.filter(inline).length >= maxFields)
    return "This profile has too many settings for this editor."
  return ""
}

function fieldsFor(context) {
  const fields = context.provider?.profileFields ?? []
  return fields.filter(supported).map((field) => prepare(field, context))
}

function supported(field) {
  if (!fieldId(field.key) || sensitive.test(field.key) || field.key === "name") return false
  if (!/^[a-z]\w{0,63}$/i.test(field.key)) return false
  if (!label(field.label) || sensitive.test(field.label)) return false
  if (field.type === "string") return referenceFields.has(field.key)
  return ["boolean", "machine", "choice", "number"].includes(field.type)
}

function prepare(field, { profile, options, host, capabilities }) {
  const saved = profile?.values[field.key]
  const maximum = options.maximums?.[field.key]
  const limit = Number.isFinite(maximum) ? maximum : undefined
  const initial = saved ?? field.default
  const prepared = {
    ...field,
    items: undefined,
    initial,
    title: label(field.label, "", 160),
    unit: label(field.unit, "", 24),
    note: fieldNote(field),
    max: Math.min(field.max ?? Infinity, limit ?? Infinity)
  }

  if (field.type === "boolean") prepared.initial = initial === true
  if (field.type === "machine") {
    const canHost = host && (!field.capability || capabilities.has(field.capability))
    prepared.items = []
    if (canHost) prepared.items.push({ value: host.id, label: host.name })
    if (saved && saved !== host?.id) prepared.items.push({ value: saved, label: "Another Mac" })
  }
  if (field.type === "number" && Array.isArray(field.steps)) {
    prepared.items = steps(prepared, saved, limit)
    if (saved === undefined) prepared.initial = nearest(prepared.items, initial)
  }

  const offered = options.choices?.[field.key]
  if (field.type === "choice" || (field.type === "string" && offered?.length)) {
    const choices = offered?.length ? offered : field.choices
    prepared.items = choicesFor(choices, limit, saved)
    if (saved === undefined && !selection(prepared, initial)) {
      const largest = prepared.items.findLast((item) => Number.isFinite(Number(item.value)))
      if (largest) prepared.initial = largest.value
    }
  }
  return prepared
}

function fieldNote(field) {
  if (field.key === "volumeGB" && field.section === "lifecycle")
    return "GPU charges continue until you pause or delete the Pod. Only the workspace persists when paused. Storage charges continue until deletion."
  return label(field.description, label(field.help, "", 512), 512)
}

function choicesFor(choices, limit, saved) {
  if (!Array.isArray(choices)) return []
  const items = []
  for (const choice of choices) {
    if (!record(choice) || !optionValue(choice.value) || !label(choice.label)) continue
    if (choice.value !== saved && Number(choice.value) > limit) continue
    const item = { value: choice.value, label: label(choice.label) }
    if (Number.isFinite(choice.hourlyRateUSD)) item.rate = choice.hourlyRateUSD
    items.push(item)
  }
  return items
}

function optionValue(value) {
  if (!identifier(value) || !publicText(value) || privateText.test(value)) return false
  return !/^(?:https?|data|file|javascript|mailto|ssh):|:\/\/|^-|[\\@=]|\.\.|(?:^|\s)--?\w/i.test(
    value
  )
}

function steps(field, saved, limit) {
  const minimum = field.min ?? field.steps[0] ?? 0
  const fallback = field.fallbackMax ?? field.steps.at(-1) ?? field.max
  const ceiling = limit ?? Math.max(fallback, saved ?? fallback)
  const top = Math.min(field.max, ceiling)
  const sizes = new Set([...field.steps, top])
  return [...sizes]
    .filter((n) => Number.isSafeInteger(n) && n >= minimum && n <= top)
    .map((value) => ({ value, label: quantity(field, value) }))
}

function nearest(items, value) {
  let best = items[0]?.value
  for (const item of items) {
    if (Math.abs(item.value - value) < Math.abs(best - value)) best = item.value
  }
  return best
}

function quantity(field, number) {
  return [String(number), field.unit].filter(Boolean).join(" ")
}

function range(field) {
  const minimum = field.min ?? 0
  if (!Number.isFinite(field.max)) return "At least " + quantity(field, minimum)
  return minimum + " – " + quantity(field, field.max)
}

function selection(field, value) {
  return field.items?.find((item) => item.value === value)
}

function applicable(field, draft) {
  const when = field.visibleWhen
  return !when || draft[when.key] === when.value
}

function shown(field, draft) {
  return applicable(field, draft) && !(field.replacedBy && draft[field.replacedBy])
}

function inline(field) {
  return field.type === "number" && !field.items
}

function form(context, state) {
  const { profile, editable, fields, owner, availability, back, note } = context
  const active = fields.filter((field) => shown(field, state.draft))
  const inputs = active.filter(inline)
  const capture = (values) => readInputs(state, inputs, values)
  const fieldGroup = (title, section) => {
    const rows = active
      .filter((field) => field.section === section)
      .map((field) => fieldRow(field, context, state, capture))
    return { title, rows }
  }
  const main = fieldGroup("Settings")
  const amount = gpuCost(context, state.draft)
  if (amount) main.rows.push({ title: "GPU cost while running", value: amount })

  const groups = [
    { title: "Account", rows: [{ title: owner, ...availability }] },
    main,
    fieldGroup("Lifecycle", "lifecycle"),
    fieldGroup("Advanced", "advanced")
  ]
  const page = {
    title: profile ? label(profile.name, "Sandbox profile", 120) : "New Profile",
    groups: groups.filter((group) => group.rows.length),
    actions: [],
    back,
    note
  }
  if (editable) {
    page.fields = [
      { key: "name", title: "Profile name", required: true, value: state.name },
      ...inputs.map((field) => numberInput(field, state.draft))
    ]
    page.actions.push({
      title: profile ? "Save Changes" : "Add Profile",
      change: async (values) => context.save(request(context, capture(values)))
    })
  }
  if (context.remove)
    page.actions.push({
      title: "Delete Profile",
      destructive: true,
      confirm: "Delete “" + label(profile.name, "this profile", 120) + "” from " + owner + "?",
      change: context.remove
    })
  return listing(page)
}

function price(value) {
  return "$" + value.toFixed(2) + "/hr"
}

function gpuCost(context, draft) {
  if (context.provider?.id !== "runpod" || !(draft.gpuCount > 0)) return undefined
  const gpu = context.fields.find((field) => field.key === "gpu")
  const rate = gpu && selection(gpu, draft.gpu)?.rate
  if (Number.isFinite(rate)) return price(rate * draft.gpuCount)
  return undefined
}

function fieldRow(field, context, state, capture) {
  const current = state.draft[field.key]
  const row = { title: field.title, value: displayValue(field, current), detail: field.note }
  if (inline(field)) {
    row.detail = range(field)
    if (context.editable) delete row.value
  }
  if (!context.editable || inline(field)) return row

  const choose = (previous, value) =>
    form(context, {
      ...previous,
      draft: { ...previous.draft, [field.key]: value }
    })
  if (field.type === "boolean") {
    row.checked = current
    row.actions = [{ title: "Toggle", run: (values) => choose(capture(values), !current) }]
  } else if (field.items) {
    row.actions = [
      {
        title: "Choose",
        run: (values) => {
          const previous = capture(values)
          return choicesPage(
            field,
            current,
            () => form(context, previous),
            (value) => choose(previous, value)
          )
        }
      }
    ]
  } else if (editableReference(field)) {
    row.actions = [
      {
        title: "Edit",
        run: (values) => {
          const previous = capture(values)
          return referencePage(
            field,
            current,
            () => form(context, previous),
            (value) => choose(previous, value)
          )
        }
      }
    ]
  } else if (current && !field.required && current !== field.default) {
    row.actions = [{ title: "Reset", run: (values) => choose(capture(values), field.default) }]
  }
  return row
}

function displayValue(field, value) {
  if (value === undefined) return "Not set"
  if (field.items) return selection(field, value)?.label ?? "Choose another option"
  if (field.type === "number" && Number.isFinite(value)) return quantity(field, value)
  if (field.type === "boolean") return value ? "On" : "Off"
  if (editableReference(field) && simpleName(field, value)) return value
  return value === field.default ? "Default" : "Custom"
}

function choicesPage(field, current, back, choose) {
  const rows = field.items.map((item) => ({
    title: item.label,
    detail: item.rate === undefined ? "" : price(item.rate),
    value: current === item.value ? "Selected" : "",
    actions: choose ? [{ title: "Select", run: () => choose(item.value) }] : []
  }))
  if (!rows.length) rows.push({ title: "No options available. Check the provider and try again." })
  const actions = []
  if (choose && !field.required && field.default === undefined)
    actions.push({ title: "Clear", run: () => choose(undefined) })
  return listing({ title: field.title, groups: [{ title: "Options", rows }], actions, back })
}

function editableReference(field) {
  return (
    !/id\b/i.test(field.title) &&
    !["reservation", "templateId", "gpu", "dataCenter"].includes(field.key)
  )
}

function simpleName(field, value) {
  if (!optionValue(value)) return false
  if (field.key === "image" && /^[\w][\w-]{0,63}:[\w][\w.-]{0,127}$/.test(value)) return true
  return /^[\w][\w.-]{0,127}$/.test(value) && label(value) === value
}

function referencePage(field, current, back, choose) {
  const value = simpleName(field, current) ? current : ""
  const actions = [
    {
      title: "Use Name",
      run: (values) => {
        const input = inputText(values?.reference)
        if (!simpleName(field, input))
          throw new Error("Enter a short name without a path or address.")
        return choose(input)
      }
    }
  ]
  if (!field.required || field.default !== undefined)
    actions.push({ title: "Reset", run: () => choose(field.default) })
  return {
    title: field.title.slice(0, 120).toWellFormed(),
    groups: [],
    back,
    note: "Enter a name without a path or address. Changes apply when you save the profile.",
    fields: [{ key: "reference", title: field.title, value }],
    actions
  }
}

function numberInput(field, draft) {
  const value = draft[field.key]
  return {
    key: field.key,
    title: field.title,
    required: field.required === true,
    value: Number.isFinite(value) ? String(value) : "",
    placeholder: range(field)
  }
}

function inputText(value) {
  if (
    typeof value !== "string" ||
    Buffer.byteLength(value) > inputBytes ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(value)
  )
    throw new Error("Enter a shorter value on one line.")
  return value.trim()
}

function validName(name) {
  return (
    Buffer.byteLength(name) <= inputBytes && label(name, "", inputBytes) === name && name !== ""
  )
}

function readInputs(state, inputs, values) {
  const name = inputText(values?.name ?? state.name)
  if (name && !validName(name)) throw new Error("Enter a plain profile name.")
  const draft = { ...state.draft }
  for (const field of inputs) {
    if (!Object.hasOwn(values ?? {}, field.key)) continue
    const input = inputText(values[field.key])
    if (input && !/^\d+(?:\.\d+)?$/.test(input))
      throw new Error("Enter a number within the shown limits.")
    draft[field.key] = input ? Number(input) : field.default
  }
  return { name, draft }
}

function request(context, { name, draft }) {
  if (!validName(name)) throw new Error("Enter a profile name.")
  const values = {}
  for (const field of context.fields) {
    if (!applicable(field, draft)) continue
    const value = draft[field.key]
    if (value === undefined && !field.required) continue
    if (!validValue(field, value)) throw new Error("Check the profile options and their limits.")
    values[field.key] = value
  }
  return { name, provider: context.provider.id, accountId: context.account.id, values }
}

function validValue(field, value) {
  if (field.items) return Boolean(selection(field, value))
  if (field.type === "boolean") return typeof value === "boolean"
  if (field.type === "number")
    return Number.isFinite(value) && value >= (field.min ?? 0) && value <= field.max
  return optionValue(value) && /^\w/.test(value)
}
