import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { plainText } from "./question-fields.mjs"
import { timestamp } from "./records.mjs"
import { guides, PluginAccountIssue } from "./settings-account-steps.mjs"
import { catalogReadKind } from "./settings-plugin-catalog.mjs"
import { pathId, visible } from "./settings-plugin-details.mjs"
import { pluginGuideAction } from "./settings-plugin-guide.mjs"

const withoutFieldSetup = new Set([
  "dev.codevisor/github",
  "dev.codevisor/linear",
  "dev.codevisor/sentry",
  "dev.codevisor/sentry-integration",
  "dev.codevisor/test-events"
])
const maxAccountFields = 11
const unavailable = "Couldn’t verify account setup. Go back and check the installed plugin."
const unconfirmed = "Couldn’t confirm the new account. Check Accounts before trying again."

export function pluginAccountSetup(context, plugin, back) {
  if (!editable(context) || !eligible(plugin)) return undefined
  const { catalogId } = plugin.identity
  const catalog = "plugins/catalog/" + encodeURIComponent(catalogId)
  if (catalogReadKind(catalog) !== "catalog" || withoutFieldSetup.has(catalogId)) return undefined
  if (!allowed(context, catalogId)) return undefined

  const target = {
    context,
    back,
    catalog,
    path: "plugins/" + pathId(plugin.id) + "/accounts",
    plugin: structuredClone(installation(plugin)),
    provider: guides.get(catalogId),
    write: context.write
  }
  return { title: "Add Account…", run: () => begin(target) }
}

function editable(context) {
  return (
    context.interactive !== false &&
    context.secureFields === true &&
    typeof context.write === "function"
  )
}

function ensure(condition) {
  if (!condition) throw new Error(unavailable)
}

function eligible(plugin) {
  const identity = plugin?.identity
  if (!pathId(plugin?.id) || identity?.id !== plugin.id || identity.kind !== "managed") return false
  if (plugin.id.includes("\\") || plugin.id.split("/").some((s) => s === "." || s === ".."))
    return false
  if (typeof identity.catalogId !== "string" || !identity.catalogId.isWellFormed()) return false
  if (!timestamp(identity.createdAt) || !timestamp(plugin.updatedAt)) return false
  return (
    plugin.kind === "managed" &&
    plugin.builtin === false &&
    plugin.bundled === true &&
    plugin.transport === "stdio" &&
    plugin.oauth === false &&
    plugin.enabled === true &&
    plugin.hiddenHere === false &&
    plugin.canEdit === true &&
    ["connected", "disconnected", "needsSetup"].includes(plugin.connectionState)
  )
}

function installation(plugin) {
  const server = { ...plugin }
  delete server.scope
  delete server.browser
  delete server.eventsLocal
  return server
}

async function verify({ context, plugin, write }) {
  const { catalogId } = plugin.identity
  const { byCatalogId } = await context.inventory()
  const current = byCatalogId.get(catalogId)
  ensure(current && isDeepStrictEqual(installation(current), plugin))
  ensure(editable(context) && context.write === write && allowed(context, catalogId))
}

function allowed(context, catalogId) {
  try {
    const blocked = context.blockedPublishers()
    if (!Array.isArray(blocked) || !blocked.every(validPublisher)) return false
    const publisher = catalogId.split("/")[0].toLowerCase()
    return !blocked.some((name) => name.toLowerCase() === publisher)
  } catch {
    return false
  }
}

function validPublisher(name) {
  return typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,199}$/.test(name)
}

function begin(target, retryId) {
  if (!target.provider?.cloud) return openForm(target)
  return {
    title: "Connect Slack",
    back: target.back,
    note: retryId
      ? "Sign in to Codevisor Cloud on this Mac to connect Slack. Then try again to prepare the webhook for this account."
      : "Prepare a Cloud webhook to create a Slack app for this account and receive events.",
    actions: [
      {
        title: retryId ? "Try Again" : "Prepare Slack",
        confirm:
          "Ask the server to prepare a Slack webhook in Codevisor Cloud? This requires an existing cloud connection.",
        run: () => openForm(target, retryId)
      }
    ]
  }
}

async function openForm(target, retryId) {
  const draft = {}
  target.current = draft
  try {
    if (target.provider) draft.id = retryId ?? randomUUID()
    const snapshot = await load(target, draft.id)
    ensure(target.current === draft)
    return editor(target, draft, snapshot)
  } catch (error) {
    if (
      error instanceof PluginAccountIssue &&
      !error.key &&
      target.provider?.cloud &&
      target.current === draft
    )
      return begin(target, draft.id)
    return { title: "Add Account", back: target.back, note: unavailable, groups: [] }
  }
}

async function load(target, id, previous) {
  const { context, catalog, path, provider } = target
  await verify(target)
  const entry = structuredClone(await context.get(catalog))
  checkEntry(target, entry)
  if (previous) ensure(isDeepStrictEqual(previous.entry, entry))

  const { accounts } = structuredClone(await context.get(path))
  const taken = checkAccounts(accounts, entry)
  ensure(!taken.has(id))
  if (previous) ensure(isDeepStrictEqual(previous.accounts, accounts))

  let guide
  if (provider) {
    const result = await context.get(path + "/" + id + "/guide")
    if (result instanceof PluginAccountIssue) throw result
    guide = structuredClone(result)
    checkGuide(provider, entry.accounts.guide, guide, id)
    if (previous) ensure(isDeepStrictEqual(previous.guide, guide))
  }
  await verify(target)
  return { entry, accounts, guide, taken }
}

function checkEntry({ plugin, provider }, entry) {
  const { catalogId, name } = plugin.identity
  ensure(entry?.id === catalogId && entry.publisher === catalogId.split("/")[0])
  ensure(entry.version && entry.version === plugin.catalogVersion)
  ensure(entry.source === "first-party" && entry.install?.kind === "bundled")
  ensure(entry.transport === "stdio" && entry.name === name && plugin.title === name)

  const spec = entry.accounts
  ensure(spec && spec.oauth === undefined && Array.isArray(spec.fields))
  ensure(spec.fields.length && spec.fields.length <= maxAccountFields)
  ensure(spec.fields.every(simpleField))
  const keys = spec.fields.map(({ key }) => key.toLowerCase())
  ensure(new Set(keys).size === keys.length)
  if (!provider) return ensure(spec.guide === undefined && publicName(name))
  ensure(provider.name === name && matchesSteps(provider, spec.guide))
  checkGuideFields(provider, spec)
}

function checkGuideFields(provider, spec) {
  const ingress = JSON.stringify(spec.guide.steps).match(/\{\{ingress\.[\w-]+\}\}/g) ?? []
  ensure(isDeepStrictEqual(ingress, provider.cloud ? ["{{ingress.slack}}"] : []))
  const expected = provider.steps.flatMap(({ key }) => (key ? [key] : []))
  const actual = spec.fields.map(({ key }) => key)
  ensure(isDeepStrictEqual(actual, expected) && spec.fields.every((field) => field.required))
}

function matchesSteps(provider, guide) {
  if (!Array.isArray(guide?.steps) || guide.steps.length !== provider.steps.length) return false
  if (typeof guide.title !== "string" || typeof guide.summary !== "string") return false
  return provider.steps.every(({ key }, index) => {
    const step = guide.steps[index]
    if (!step || typeof step.title !== "string" || typeof step.detail !== "string") return false
    if (key) return step.link === undefined && isDeepStrictEqual(step.fields, [key])
    return isDeepStrictEqual(step.fields ?? [], []) && step.link?.url?.startsWith("https://")
  })
}

function checkGuide(provider, spec, guide, id) {
  ensure(guide?.accountId === id && matchesSteps(provider, guide))
  ensure(spec.title === guide.title && spec.summary === guide.summary)
  for (const [index, step] of guide.steps.entries()) {
    const source = spec.steps[index]
    ensure(source.title === step.title && source.detail === step.detail)
    ensure(source.link?.title === step.link?.title)
    if (!provider.cloud) ensure(source.link?.url === step.link?.url)
  }
}

function editor(target, draft, snapshot) {
  const { entry, guide } = snapshot
  const { provider } = target
  const fields = entry.accounts.fields.map(({ key, required, type }) => ({
    key,
    title: fieldTitle(key, provider),
    placeholder: hints.get(type) ?? "",
    required,
    value: "",
    secret: !(type === "email" && key === "email" && entry.id === "dev.codevisor/gmail-imap")
  }))
  if (!guide) fields.unshift({ key: "label", title: "Account label (optional)", value: "" })
  const rows = provider?.steps.map(({ title, detail }, i) => ({
    title: i + 1 + ". " + title,
    detail,
    actions: [pluginGuideAction(entry, guide, i)].filter(Boolean)
  }))
  const confirm =
    "Save this account for " +
    entry.name +
    "? Codevisor may start the plugin, send these details to its service for verification and sync the account across devices."

  function back() {
    if (target.current === draft) target.current = undefined
    return target.back()
  }

  async function change(inputs) {
    const submission = Symbol()
    try {
      ensure(target.current === draft)
      const body = request(snapshot, inputs)
      target.current = submission
      await load(target, draft.id, snapshot)
      ensure(target.current === submission)
      const saved = await target.write("POST", target.path, body, 200)
      checkSaved(snapshot, body, saved)
      return await back()
    } catch (error) {
      if (error instanceof PluginAccountIssue && target.current === submission) {
        if (!error.key && provider?.cloud) return begin(target, draft.id)
        const rejected = fields.find((field) => field.key === error.key)
        if (rejected) {
          const next = { id: draft.id }
          target.current = next
          const updated = editor(target, next, snapshot)
          return {
            ...updated,
            note:
              entry.name +
              " rejected the " +
              rejected.title +
              " field. Check the value and enter your details again."
          }
        }
      }
    }
    throw new Error(unconfirmed)
  }

  return {
    title: "Connect " + entry.name,
    note: provider?.note,
    back,
    groups: [
      { title: entry.name, rows: rows ?? [{ title: "Use a public label without credentials." }] }
    ],
    fields,
    actions: [{ title: guide ? "Connect" : "Add Account", confirm, change }]
  }
}

const reserved = new Set(["label", "id", "accountid", "serverid", "plugin", "values", "prototype"])
const hints = new Map([
  ["boolean", "Enter true or false"],
  ["number", "Enter a number"],
  ["url", "HTTPS address without credentials or query parameters"]
])
const secretTitles = new Map([
  ["apiKey", "API key"],
  ["apiToken", "API token"],
  ["token", "Token"],
  ["accessToken", "Access token"],
  ["password", "Password"],
  ["secret", "Secret"],
  ["clientSecret", "Client secret"],
  ["serviceAccountToken", "Service account token"],
  ["appPassword", "App password"],
  ["signingSecret", "Signing secret"],
  ["userToken", "User OAuth token"]
])

function publicName(text) {
  return plainText(text, 120) && visible(text, 120) === text && !/\bops[_-]/i.test(text)
}

function simpleField(field) {
  const key = field?.key
  if (typeof key !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(key)) return false
  if (reserved.has(key.toLowerCase()) || Object.hasOwn(Object.prototype, key)) return false
  if (typeof field.required !== "boolean" || typeof field.label !== "string") return false
  if (field.when !== undefined || field.generated !== undefined || field.default !== undefined)
    return false
  if (field.choices !== undefined || field.capability !== undefined || field.secret !== undefined)
    return false
  if (secretTitles.has(key)) return field.type === "secret"
  if (key === "email" || key === "url") return field.type === key
  if (!publicName(key)) return false
  return ["string", "email", "secret", "url", "number", "boolean"].includes(field.type)
}

function fieldTitle(key, provider) {
  if (secretTitles.has(key)) return secretTitles.get(key)
  if (key === "email") return provider ? "Gmail address" : "Email address"
  if (key === "url") return "Service URL"
  return key[0].toUpperCase() + key.slice(1).replaceAll(/[_-]|(?=[A-Z])/g, " ")
}

function normalized(text) {
  return text.normalize("NFKC").trim().replaceAll(/\s+/g, " ").toLowerCase()
}

function names({ id, label, identity, values }) {
  const result = new Set()
  for (const text of [id, label, identity, values.email]) {
    if (text === undefined) continue
    ensure(typeof text === "string" && text.trim())
    result.add(normalized(text))
  }
  if (values.url) result.add(new URL(values.url).host)
  return result
}

function checkAccounts(accounts, entry) {
  ensure(Array.isArray(accounts))
  const types = new Map(entry.accounts.fields.map(({ key, type }) => [key, type]))
  const seen = new Set()
  for (const account of accounts) {
    ensure(pathId(account?.id) && account.plugin === entry.id && timestamp(account.createdAt))
    ensure(account.method === "fields" && ["ok", "reauthorize"].includes(account.status))
    checkStoredFields(account, types)
    const keys = names(account)
    for (const name of entry.id === "dev.codevisor/slack" ? [normalized(account.id)] : keys) {
      ensure(!seen.has(name))
      seen.add(name)
    }
  }
  return seen
}

function checkStoredFields({ values, secretsSet }, types) {
  ensure(Array.isArray(secretsSet) && secretsSet.length === new Set(secretsSet).size)
  ensure(secretsSet.every((key) => types.get(key) === "secret"))
  ensure(values && typeof values === "object" && !Array.isArray(values))
  for (const [key, value] of Object.entries(values)) {
    const type = types.get(key)
    ensure(type && type !== "secret")
    const expected = ["boolean", "number"].includes(type) ? type : "string"
    ensure(typeof value === expected)
  }
}

function request({ entry, guide, taken }, inputs) {
  const values = {}
  for (const field of entry.accounts.fields) {
    const value = read(inputs, field.key)
    if (!value && !field.required) continue
    ensure(value)
    values[field.key] = fieldValue(field, value)
  }
  ensure(Object.keys(values).length)
  if (guide) checkCredentials(entry.id, values)

  const label = guide ? "" : read(inputs, "label")
  if (label) ensure(publicName(label) && !exposesValue(label, values))
  const id = guide?.accountId
  const body = { ...(id && { id }), ...(label && { label }), values }
  for (const name of names(body)) ensure(!taken.has(name))
  return body
}

function exposesValue(label, values) {
  const text = normalized(label)
  return Object.values(values).some((v) => typeof v === "string" && text.includes(normalized(v)))
}

function checkCredentials(id, values) {
  if (id === "dev.codevisor/gmail-imap")
    ensure(/^[a-z]{16}$/i.test(values.appPassword.replaceAll(" ", "")))
  if (id === "dev.codevisor/slack") {
    ensure(/^[a-f\d]{32}$/i.test(values.signingSecret))
    ensure(/^xoxp-\S+$/.test(values.userToken))
  }
}

function read(inputs, key) {
  if (!Object.hasOwn(inputs, key)) return ""
  const value = inputs[key]
  ensure(typeof value === "string" && Buffer.byteLength(value) <= 4096)
  ensure(!/[\p{C}\p{Zl}\p{Zp}]/u.test(value))
  return value.trim()
}

function fieldValue(field, value) {
  if (field.type === "url") {
    ensure(/^https:\/\/[^/]/i.test(value) && !/[\\@?#\s]/u.test(value) && URL.canParse(value))
    return value.replace(/\/+$/, "")
  }
  if (field.type === "email") ensure(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
  if (field.type === "boolean") {
    ensure(value === "true" || value === "false")
    return value === "true"
  }
  if (field.type === "number") {
    const number = Number(value)
    ensure(Number.isFinite(number))
    if (field.min !== undefined) ensure(number >= field.min)
    if (field.max !== undefined) ensure(number <= field.max)
    return number
  }
  return value
}

function checkSaved({ entry, taken }, body, saved) {
  for (const name of checkAccounts([saved], entry)) ensure(!taken.has(name))
  ensure(saved.status === "ok")
  if (body.id) ensure(saved.id === body.id)
  if (body.label) ensure(saved.label === body.label)
  const values = {}
  const secrets = []
  for (const { key, type } of entry.accounts.fields) {
    if (!Object.hasOwn(body.values, key)) continue
    if (type === "secret") secrets.push(key)
    else values[key] = body.values[key]
  }
  ensure(isDeepStrictEqual(saved.values, values))
  ensure(saved.secretsSet.length === secrets.length)
  ensure(secrets.every((key) => saved.secretsSet.includes(key)))
  if (entry.id === "dev.codevisor/gmail-imap") ensure(saved.identity === values.email.toLowerCase())
}
