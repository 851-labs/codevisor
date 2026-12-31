import { plainText } from "./question-fields.mjs"
import { visible } from "./settings-plugin-details.mjs"

const maxFields = 12
const maxBytes = 4096
const maxTitle = 160
const maxHint = 512
const registries = new Set(["npm", "pypi", "oci"])
const catalogKeys = [
  "id",
  "name",
  "description",
  "publisher",
  "version",
  "source",
  "transport",
  "url",
  "iconUrl",
  "docsUrl",
  "install",
  "ageRating",
  "accounts",
  "featureFlag",
  "capabilities"
]
const fieldKeys = [
  "key",
  "label",
  "type",
  "required",
  "default",
  "choices",
  "min",
  "max",
  "help",
  "placeholder"
]
const reservedHeaders = new Set([
  "connection",
  "content-length",
  "host",
  "transfer-encoding",
  "upgrade",
  "proxy-authorization"
])
const sensitive =
  /auth|bearer|cookie|credential|key|pass(?:word|wd|phrase|code)|secret|session|token|jwt|(?:^|[_ -])(?:pat|pwd|pin)(?:$|[_ -])/i
const privateText = /\b(?:sk_|rk_live_|whsec_|ops_)[\w-]+|\b[\da-f]{32,}\b/i

export function pluginInstallFields(item, secureFields) {
  const definitions = installDefinitions(item)
  if (!Array.isArray(definitions) || definitions.length > maxFields) return undefined

  const specs = []
  const keys = new Set()
  for (const field of definitions) {
    const spec = fieldSpec(field, item.install.kind, specs.length)
    if (!spec || keys.has(spec.key.toLowerCase())) return undefined
    if (spec.panel.secret && secureFields !== true) return undefined
    keys.add(spec.key.toLowerCase())
    specs.push(spec)
  }
  if (item.install.kind === "package" && !matchingArguments(item.install.args, keys))
    return undefined

  return {
    fields: specs.map(({ panel }) => ({ ...panel })),
    values: (input) => submittedValues(specs, input)
  }
}

function record(value) {
  if (!value || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

function onlyKeys(value, allowed) {
  return record(value) && Object.keys(value).every((key) => allowed.includes(key))
}

function installDefinitions(item) {
  if (!onlyKeys(item, catalogKeys) || !record(item.install)) return undefined
  if (!knownEntry(item)) return undefined
  const { install, transport, url, accounts } = item
  if (install.kind === "remote") return remoteFields(item)
  if (transport !== "stdio" || url !== undefined) return undefined
  if (install.kind === "bundled") return bundledFields(item)
  if (install.kind !== "package" || accounts !== undefined) return undefined
  return packageFields(install)
}

function knownEntry(item) {
  if (!line(item.id) || !line(item.name) || !line(item.version)) return false
  if (!item.name.trim() || !item.version.trim()) return false
  const [publisher, slug, extra] = item.id.split("/")
  if (!publisher || publisher !== item.publisher || !slug || extra !== undefined) return false
  if (slug === "." || slug === "..") return false
  if (!/^[a-z\d][a-z\d.-]*\/[a-z\d._-]+$/i.test(item.id)) return false
  return item.source === "first-party" || item.source === "popular"
}

function remoteFields({ install, transport, url, accounts }) {
  if (!onlyKeys(install, ["kind", "url", "fields"]) || accounts !== undefined) return undefined
  if (transport !== "http" || url !== install.url || !safeEndpoint(url)) return undefined
  return install.fields
}

function bundledFields({ source, install, accounts }) {
  if (source !== "first-party" || !onlyKeys(install, ["kind"])) return undefined
  if (accounts !== undefined && (!record(accounts) || !Array.isArray(accounts.fields)))
    return undefined
  return []
}

function packageFields(install) {
  if (!onlyKeys(install, ["kind", "registryType", "command", "args", "fields"])) return undefined
  if (!registries.has(install.registryType) || !line(install.command) || !install.command.trim())
    return undefined
  if (!Array.isArray(install.args) || !install.args.length) return undefined
  return install.fields
}

function safeEndpoint(url) {
  return line(url) && /^https:\/\/[^/]/i.test(url) && !/[\\@?#\s]/u.test(url) && URL.canParse(url)
}

function matchingArguments(args, keys) {
  const expected = new Set([...keys].filter((key) => key.startsWith("arg:")))
  for (const [index, arg] of args.entries()) {
    if (!line(arg)) return false
    if (!arg.includes("${arg:")) continue
    const previous = args[index - 1]
    if (previous?.startsWith("-") && sensitive.test(previous)) return false
    const match = /^\$\{(arg:\d+)\}$/.exec(arg)
    if (!match || !expected.delete(match[1])) return false
  }
  return !expected.size
}

function line(value) {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value) <= maxBytes &&
    !/[\p{C}\p{Zl}\p{Zp}]/u.test(value)
  )
}

function fieldSpec(field, kind, index) {
  if (!onlyKeys(field, fieldKeys) || typeof field.required !== "boolean") return undefined
  if (!line(field.key) || !line(field.label) || !field.label.trim()) return undefined
  if (field.help !== undefined && typeof field.help !== "string") return undefined
  if (field.placeholder !== undefined && typeof field.placeholder !== "string") return undefined
  const [target, name, extra] = field.key.split(":")
  if (!name || extra !== undefined || !validTarget(kind, target, name)) return undefined

  const secret =
    target === "header" ||
    field.type === "secret" ||
    sensitive.test(name) ||
    sensitive.test(field.label)
  if (target === "arg" && (secret || !field.required)) return undefined
  if (secret && field.choices !== undefined) return undefined
  const title = fieldTitle(target, name, field.label)
  if (!title) return undefined

  const rule = valueRule(field)
  if (!rule) return undefined
  const value = defaultValue(field, rule, secret)
  if (value === undefined) return undefined
  const panel = {
    key: "install" + index,
    title,
    value,
    required: field.required,
    placeholder: rule.hint,
    ...(secret && { secret: true })
  }
  return { key: field.key, target, panel, valid: rule.valid }
}

function fieldTitle(target, name, label) {
  if (target !== "arg") {
    if (name.length > maxTitle || privateText.test(name) || visible(name, maxTitle) !== name)
      return undefined
    return name
  }
  const title = label.replace(/^--?/, "")
  if (!publicValue(title) || title.length > maxTitle) return undefined
  return title
}

function publicValue(value) {
  return plainText(value, maxHint) && !privateText.test(value) && visible(value, maxHint) === value
}

function validTarget(kind, target, name) {
  if (Object.hasOwn(Object.prototype, name) || name === "prototype") return false
  if (kind === "remote")
    return (
      target === "header" &&
      /^[a-z\d][a-z\d_-]*$/i.test(name) &&
      !reservedHeaders.has(name.toLowerCase())
    )
  if (target === "env") return /^[a-z_][a-z\d_]*$/i.test(name)
  return target === "arg" && /^(?:0|[1-9]\d*)$/.test(name)
}

function valueRule({ type, choices, min, max }) {
  if (type !== "choice" && choices !== undefined) return undefined
  if (type !== "number" && (min !== undefined || max !== undefined)) return undefined
  switch (type) {
    case "string":
    case "secret":
      return { hint: "", valid: () => true }
    case "boolean":
      return {
        hint: "Enter true or false",
        valid: (value) => value === "true" || value === "false"
      }
    case "number":
      return numberRule(min, max)
    case "choice":
      return choiceRule(choices)
    default:
      return undefined
  }
}

function numberRule(min, max) {
  if (min !== undefined && !Number.isFinite(min)) return undefined
  if (max !== undefined && !Number.isFinite(max)) return undefined
  if (min > max) return undefined
  function valid(value) {
    const number = Number(value)
    return Number.isFinite(number) && !(number < min || number > max)
  }
  return { hint: "Enter a number", valid }
}

function choiceRule(choices) {
  if (!Array.isArray(choices) || !choices.length || choices.length > maxHint) return undefined
  const options = new Set()
  for (const choice of choices) {
    if (!onlyKeys(choice, ["label", "value"]) || choice.label !== choice.value) return undefined
    if (!publicValue(choice.value) || options.has(choice.value)) return undefined
    options.add(choice.value)
  }
  const hint = "Enter one of " + [...options].join(", ")
  if (hint.length > maxHint) return undefined
  return { hint, valid: (value) => options.has(value) }
}

function defaultValue(field, rule, secret) {
  const value = field.default
  if (value === undefined) return ""
  if (secret || (typeof value !== "string" && typeof value !== field.type)) return undefined
  const text = String(value)
  if (!publicValue(text) || !rule.valid(text)) return undefined
  return text
}

function invalid() {
  throw new Error("Check the required plugin fields and their format.")
}

function submittedValues(specs, input) {
  if (!record(input)) invalid()
  const known = (key) => specs.some(({ panel }) => panel.key === key)
  if (!Object.keys(input).every(known)) invalid()

  const values = {}
  for (const { key, target, panel, valid } of specs) {
    const entry = Object.getOwnPropertyDescriptor(input, panel.key)
    const raw = entry ? entry.value : ""
    if (!line(raw)) invalid()
    const value = raw.trim() || panel.value
    if (!value && !panel.required) continue
    if (!value || !valid(value)) invalid()
    if (target === "header" && /[^ -~]/u.test(value)) invalid()
    values[key] = value
  }
  return values
}

export function pluginPayload(values) {
  if (!record(values) || Object.keys(values).length > maxFields) return false
  const seen = new Set()
  for (const [key, value] of Object.entries(values)) {
    const [target, name, extra] = key.split(":")
    if (!line(key) || !name || extra !== undefined || seen.has(key.toLowerCase())) return false
    if (!validTarget("package", target, name) || sensitive.test(name) || privateText.test(name))
      return false
    if (!line(value) || !value.trim() || value !== value.trim()) return false
    seen.add(key.toLowerCase())
  }
  return true
}
