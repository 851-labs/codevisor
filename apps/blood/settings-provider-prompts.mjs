import { plainText } from "./question-fields.mjs"

const maxChoices = 200
const maxFields = 12

export function label(value, fallback, flowId) {
  if (!plainText(value, 120) || /\b(?:header|error|failed|exception|authorization)\b/i.test(value))
    return fallback
  if (flowId && value.toLowerCase().includes(flowId.toLowerCase())) return fallback
  return value
}

function nonempty(value) {
  return (
    typeof value === "string" && value.trim() && value.length <= 4096 && !/[\r\n\0]/.test(value)
  )
}

function choices(options, key) {
  if (!Array.isArray(options) || !options.length || options.length > maxChoices) return false
  const values = options.map((option) => option?.[key])
  return new Set(values).size === values.length && values.every(nonempty)
}

function supported(prompt, previous) {
  if (
    !nonempty(prompt?.key) ||
    previous.has(prompt.key) ||
    Object.hasOwn(Object.prototype, prompt.key)
  )
    return false
  if (typeof prompt.message !== "string" || !Array.isArray(prompt.options)) return false
  if (prompt.required !== undefined && typeof prompt.required !== "boolean") return false
  if (prompt.defaultValue !== undefined && typeof prompt.defaultValue !== "string") return false
  const condition = prompt.when
  if (
    condition !== undefined &&
    (!previous.has(condition?.key) ||
      !["eq", "neq"].includes(condition.op) ||
      typeof condition.value !== "string")
  )
    return false
  if (prompt.type === "text") return prompt.options.length === 0
  return prompt.type === "select" && choices(prompt.options, "value")
}

export function supportedMethod(method, providerId) {
  if (
    !nonempty(method?.id) ||
    !["api", "oauth"].includes(method.type) ||
    typeof method.label !== "string"
  )
    return false
  if (!Array.isArray(method.prompts) || method.prompts.length > 100) return false
  const previous = new Set()
  for (const prompt of method.prompts) {
    if (!supported(prompt, previous)) return false
    previous.add(prompt.key)
  }
  if (providerId !== "claude-agent") return true
  return (
    method.id === "claude-login" &&
    method.type === "oauth" &&
    method.prompts.some(
      (prompt) =>
        prompt.key === "account" &&
        prompt.type === "select" &&
        !prompt.when &&
        prompt.options.some((option) => option.value !== "new")
    )
  )
}

function visible({ when }, answers) {
  if (!when) return true
  if (answers.get(when.key) === undefined) return false
  return (answers.get(when.key) === when.value) === (when.op === "eq")
}

function optionRows(options, initial, choose, flowId) {
  return options.map((option, index) => ({
    title: label(option.label, "Option " + (index + 1), flowId),
    detail: label(option.hint ?? option.description, undefined, flowId),
    ...(initial !== undefined && { checked: option.value === initial }),
    actions: [choose(option)]
  }))
}

function selection(client, method, answers, prompt) {
  let options = prompt.options
  const account = client.providerId === "claude-agent" && prompt.key === "account"
  if (account) options = options.filter((option) => option.value !== "new")
  const initial = prompt.defaultValue ?? options[0].value
  function choose(value) {
    const next = new Map(answers)
    next.set(prompt.key, value)
    return providerForm(client, method, next)
  }
  const rows = optionRows(options, initial, (option) => ({
    title: "Choose",
    run: () => choose(option.value)
  }))
  const actions = []
  if (!account && prompt.required === false)
    actions.push({ title: "Skip", run: () => choose(undefined) })
  return client.protect({
    title: client.title,
    note: client.scope,
    back: client.back,
    groups: [{ title: label(prompt.message, "Choose an option"), rows }],
    actions
  })
}

function hint(prompt, conditional) {
  if (conditional) return "Only if applicable"
  if (prompt.defaultValue) return "Leave blank to use the provider default"
  return label(prompt.placeholder, undefined)
}

function textFields(method, answers) {
  const fields = []
  const inputs = new Map()
  const deferred = new Set()
  for (const prompt of method.prompts) {
    const conditional = deferred.has(prompt.when?.key)
    if (!conditional && !visible(prompt, answers)) continue
    if (prompt.type === "select") {
      if (!answers.has(prompt.key)) return { selection: prompt }
      if (conditional) deferred.add(prompt.key)
      continue
    }
    deferred.add(prompt.key)
    const key = "input" + fields.length
    const title = label(prompt.message, "Provider input " + (fields.length + 1))
    const required = !conditional && prompt.required !== false && !prompt.defaultValue
    fields.push({
      key,
      title,
      secret: true,
      required,
      placeholder: hint(prompt, conditional)
    })
    inputs.set(prompt.key, key)
  }
  if (method.type === "api")
    fields.push({ key: "apiKey", title: "API Key", secret: true, required: true })
  return { fields, inputs }
}

function payload(method, answers, inputs, values) {
  if (method.pi) return { method: method.id }
  const body = { methodId: method.id }
  if (method.type === "api") {
    if (!nonempty(values.apiKey)) return undefined
    body.apiKey = values.apiKey.trim()
  }
  const result = new Map()
  for (const prompt of method.prompts) {
    if (!visible(prompt, result)) continue
    let value = answers.get(prompt.key)
    if (prompt.type === "text") {
      value = values[inputs.get(prompt.key)]?.trim() || prompt.defaultValue?.trim()
    }
    if (nonempty(value)) result.set(prompt.key, value)
    else if (prompt.required !== false) return undefined
  }
  if (result.size) body.inputs = Object.fromEntries(result)
  return body
}

function summary(method, answers) {
  const rows = [{ title: method.title }]
  for (const prompt of method.prompts) {
    const value = answers.get(prompt.key)
    if (value === undefined) continue
    const index = prompt.options.findIndex((option) => option.value === value)
    rows.push({
      title: label(prompt.message, "Selection " + rows.length),
      value: label(prompt.options[index].label, "Option " + (index + 1))
    })
  }
  return [{ title: "Sign-in method", rows }]
}

export function providerForm(client, method, answers = new Map(), warning) {
  const { fields, inputs, selection: choice } = textFields(method, answers)
  if (choice) return selection(client, method, answers, choice)
  if (fields.length > maxFields)
    return client.protect({
      title: client.title,
      back: client.back,
      groups: [],
      note: "This method needs more fields than Settings supports."
    })

  const action = {
    title: client.replacing ? "Replace" : "Sign In",
    confirm: client.confirm + " Selected method · " + method.title,
    destructive: client.replacing,
    change(values = {}) {
      const body = payload(method, answers, inputs, values)
      if (!body)
        return providerForm(client, method, answers, "Complete the required provider fields.")
      return client.start(method.type, body)
    }
  }
  return client.protect({
    title: client.title,
    back: client.back,
    fields,
    actions: [action],
    note: warning ?? client.scope,
    groups: summary(method, answers)
  })
}

export function answerForm(flow, answer) {
  const prompt = flow.prompt
  if (!prompt) {
    if (flow.authorization?.method !== "code") return undefined
    return answerField("Authorization Code", answer)
  }
  if (!nonempty(prompt.id) || !Array.isArray(prompt.options)) return undefined
  if (prompt.type === "select") {
    if (!choices(prompt.options, "id")) return undefined
    const rows = optionRows(
      prompt.options,
      undefined,
      (option) => ({
        title: "Choose",
        change: () => answer.change(option.id),
        confirm: answer.confirm
      }),
      flow.id
    )
    return { group: { title: label(prompt.message, "Choose an option", flow.id), rows } }
  }
  if (prompt.type === "manual_code") return answerField("Authorization Code", answer)
  if (prompt.type === "secret") return answerField("Secret response", answer)
  if (prompt.type !== "text") return undefined
  return answerField(label(prompt.message, "Provider response", flow.id), answer)
}

function answerField(title, answer) {
  return {
    field: { key: "answer", title, secret: true, required: true },
    action: { ...answer, change: ({ answer: value } = {}) => answer.change(value?.trim()) }
  }
}
