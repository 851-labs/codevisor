import { isDeepStrictEqual } from "node:util"

import { identifier, plainText } from "./question-fields.mjs"
import { timestamp, validId } from "./records.mjs"
import { label, listing } from "./settings-sandbox-profiles.mjs"

const daytonaUrl = "https://app.daytona.io/api"
const apiKey = { key: "apiKey", type: "secret", title: "API key", required: true }
const mac = { key: "machineId", type: "machine", required: true }
const providers = new Map([
  ["tart", [mac]],
  ["apple-container", [mac]],
  ["e2b", [apiKey]],
  ["instabox", [apiKey]],
  ["runpod", [apiKey]],
  [
    "daytona",
    [
      apiKey,
      { key: "apiUrl", type: "url", title: "API URL", required: false, default: daytonaUrl },
      { key: "target", type: "string", title: "Region", required: false }
    ]
  ],
  [
    "modal",
    [
      { key: "tokenId", type: "string", title: "Token ID", required: true },
      { key: "tokenSecret", type: "secret", title: "Token secret", required: true }
    ]
  ],
  [
    "vercel",
    [
      { key: "token", type: "secret", title: "Access token", required: true },
      { key: "teamId", type: "choice", title: "Team ID", required: false }
    ]
  ],
  [
    "tart-orchard",
    [
      { key: "controllerUrl", type: "url", title: "Controller URL", required: true },
      { key: "serviceAccountName", type: "string", title: "Service account name", required: true },
      {
        key: "serviceAccountToken",
        type: "secret",
        title: "Service account token",
        required: true
      },
      {
        key: "certificateFingerprint",
        type: "string",
        title: "Certificate fingerprint",
        required: false
      }
    ]
  ]
])
const localProviders = new Set(["tart", "apple-container", "tart-orchard"])
const instructions = new Map([
  ["apple-container", "Requires an Apple silicon Mac with macOS 26 or later."],
  ["e2b", "Create an API key in the E2B dashboard."],
  [
    "instabox",
    "Use a restricted key with machine read, write and delete access and snapshot read access."
  ],
  [
    "modal",
    "Create a token under Settings › API Tokens. Changing the token ID requires its matching secret."
  ],
  [
    "runpod",
    "Allow read and write access to Pods, read access to Catalog and Terminal access for your role."
  ],
  [
    "vercel",
    "Enter a team ID if the token can reach multiple teams. Verification can create a project."
  ],
  ["daytona", "Leave the API URL blank for Daytona Cloud. Use HTTPS for a self-hosted endpoint."],
  [
    "tart-orchard",
    "Use an HTTPS controller. Only enter a SHA-256 fingerprint for a self-signed certificate."
  ]
])

export function providerName(provider) {
  return label(provider?.displayName, "Unknown provider")
}

export function isMachineField(field) {
  return field.type === "machine"
}

export function hostId(provider, account, profile) {
  const accountField = provider?.accountFields.find(isMachineField)
  const profileField = provider?.profileFields.find(isMachineField)
  return (
    (accountField && account?.values[accountField.key]) ??
    (profileField && profile?.values[profileField.key])
  )
}

export function accountHost(model, account) {
  return hostId(model.providers?.get(account.provider), account)
}

export function accountTitles(model) {
  const groups = new Map()
  for (const account of model.accounts?.values() ?? []) {
    const title = titleFor(model, account)
    if (!groups.has(title)) groups.set(title, [])
    groups.get(title).push(account.id)
  }
  const titles = new Map()
  for (const [title, ids] of groups) {
    for (const [index, id] of ids.entries()) {
      const numbered = title.slice(0, 150).toWellFormed() + " · Account " + (index + 1)
      titles.set(id, ids.length === 1 ? title : numbered)
    }
  }
  return titles
}

export function accountSummary(model, account, provider) {
  const rows = [{ title: "Provider", value: providerName(provider) }]
  const host = model.hosts.get(accountHost(model, account))
  if (host) rows.push({ title: "Host", value: host.name, detail: host.status })
  if (provider?.id === "daytona" && supported(model, provider, account) && account.values.target)
    rows.push({ title: "Region", value: account.values.target })
  const note = model.commit && provider ? removalWarning(model, provider, account) : ""
  return { title: "Account", rows, note }
}

export function accountActions(model, provider, account, back) {
  if (!model.commit || !supported(model, provider, account)) return []
  const fields = providers.get(provider.id)
  if (!model.secureFields && fields.some((field) => field.type === "secret")) return []
  const target = { kind: "account", provider, account }
  return [
    {
      title: account ? "Edit Account" : "Add Account",
      run: () => editor(model, target, fields, back)
    }
  ]
}

export function removalActions(model, provider, account) {
  if (!model.commit || !provider || removalWarning(model, provider, account)) return []
  return [
    {
      title: "Delete Account",
      destructive: true,
      confirm:
        "Delete “" +
        model.titles.get(account.id) +
        "” from Codevisor? This removes its saved settings and credentials. Profiles and sandboxes must be removed separately.",
      change: () => model.commit({ kind: "account", provider, account })
    }
  ]
}

export function checkAccountChange(model, latest, { provider, account }, body, info) {
  if (info.kind !== "local" || !validId(info.id) || !validId(info.machineId)) return false
  if (!isDeepStrictEqual(latest.providers?.get(provider.id), provider)) return false
  if (!isDeepStrictEqual(latest.capabilities, model.capabilities)) return false
  if (!latest.accounts || !isDeepStrictEqual([...latest.accounts], [...model.accounts]))
    return false
  const current = { ...latest, local: info.id }
  if (!current.profiles || !supported(current, provider, account)) return false
  if (body) return true
  return (
    isDeepStrictEqual(model.machines, latest.machines) &&
    !removalWarning(current, provider, account)
  )
}

function titleFor(model, account) {
  const provider = model.providers?.get(account.provider)
  const host = model.hosts.get(accountHost(model, account))
  return [providerName(provider), host?.name, publicLabel(account)]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 180)
    .toWellFormed()
}

function safeName(name) {
  if (!plainText(name, 180) || label(name) !== name) return false
  return !/\b(?:ak-|as-|e2b_|rpa_|dtn_)[\w-]+/i.test(name)
}

function publicLabel(account) {
  const name = account?.label
  if (!safeName(name)) return ""
  if (account.identity === name || exposesValue(name, account.values)) return ""
  return name
}

function exposesValue(name, values) {
  return Object.entries(values).some(
    ([key, value]) => key !== "target" && typeof value === "string" && value && name.includes(value)
  )
}

function supported(model, provider, account) {
  const fields = providers.get(provider.id)
  if (!fields || fields.length !== provider.accountFields.length || !model.validCapabilities)
    return false
  if (!fields.every((spec) => matches(provider, spec))) return false
  if (fields.includes(mac)) {
    if (!validId(model.local) || !model.capabilities.has(provider.id)) return false
    if (account && account.values.machineId !== model.local) return false
  }
  return !account || supportedAccount(account, fields)
}

function matches(provider, spec) {
  const field = provider.accountFields.find((candidate) => candidate.key === spec.key)
  if (field?.type !== spec.type || field.required !== spec.required) return false
  if (
    field.visibleWhen !== undefined ||
    field.replacedBy !== undefined ||
    field.choices !== undefined
  )
    return false
  if (field.default !== spec.default || (field.secret === true && spec.type !== "secret"))
    return false
  return spec !== mac || field.capability === provider.id
}

function supportedAccount(account, fields) {
  const { secretsSet, values } = account
  if (!timestamp(account.createdAt) || !Array.isArray(secretsSet)) return false
  if (
    account.id.includes("\\") ||
    account.id.split("/").some((part) => part === "." || part === "..")
  )
    return false
  if (account.label !== undefined && !publicLabel(account)) return false
  const secrets = fields.filter((field) => field.type === "secret")
  if (secretsSet.length !== new Set(secretsSet).size) return false
  if (!secretsSet.every((key) => secrets.some((field) => field.key === key))) return false
  for (const [key, value] of Object.entries(values)) {
    if (account.provider === "vercel" && key === "projectId" && identifier(value)) continue
    const field = fields.find((candidate) => candidate.key === key)
    if (!field || field.type === "secret" || !validInput(field, value)) return false
  }
  return fields.every(
    (field) => !field.required || field.type === "secret" || Object.hasOwn(values, field.key)
  )
}

function removalWarning(model, provider, account) {
  if (!localProviders.has(provider.id)) return "Manage cloud account removal in Codevisor on macOS."
  if (!supported(model, provider, account) || !onlyThisMachine(model))
    return "Can’t verify usage on all machines. Manage removal in Codevisor on macOS."
  if ([...model.profiles.values()].some((profile) => profile.accountId === account.id))
    return "Remove the profiles using this account before deleting it."
  if (!unused(model, account)) return "Couldn’t verify that no sandboxes use this account."
  return ""
}

function onlyThisMachine({ machines, local }) {
  if (!Array.isArray(machines) || machines.length !== 1) return false
  const machine = machines[0]
  return (
    machine?.id === local &&
    machine.isCurrent === true &&
    machine.online === true &&
    machine.ephemeral === undefined &&
    typeof machine.name === "string" &&
    !!machine.name.trim()
  )
}

function unused({ sandboxes, accounts, profiles }, account) {
  if (!Array.isArray(sandboxes)) return false
  const ids = new Set()
  for (const item of sandboxes) {
    if (!identifier(item?.id) || ids.has(item.id) || !providers.has(item.provider)) return false
    if (!identifier(item.projectId) || !timestamp(item.createdAt) || !identifier(item.state))
      return false
    ids.add(item.id)
    if (item.accountId === account.id || accounts.get(item.accountId)?.provider !== item.provider)
      return false
    if (item.profileId !== undefined && profiles.get(item.profileId)?.accountId !== item.accountId)
      return false
  }
  return true
}

function editor(model, target, fields, back) {
  const { provider, account } = target
  const name = providerName(provider)
  const title = account ? model.titles.get(account.id) : name
  const rows = [{ title }]
  if (fields.includes(mac)) rows.push({ title: "Host", value: model.hosts.get(model.local).name })
  const inputs = fields.filter((field) => !isMachineField(field))
  return listing({
    title: (account ? "Edit " : "Set Up ") + name,
    back,
    note: guidance(provider, account),
    groups: [{ title: "Account", rows }],
    fields: [
      { key: "label", title: "Account label", value: publicLabel(account) },
      ...inputs.map((field) => input(field, account))
    ],
    actions: [
      {
        title: account ? "Save Changes" : "Add Account",
        confirm: confirmation(provider, title),
        change: async (values) => model.commit(target, request(model, target, fields, values))
      }
    ]
  })
}

function guidance(provider, account) {
  const notes = []
  if (!localProviders.has(provider.id))
    notes.push(
      "Codevisor Cloud keeps your keys and sign-ins. Cloud providers require sandbox consent."
    )
  if (provider.id === "daytona" && account)
    notes.push(
      "Changing the API URL requires a new API key. Re-enter a custom URL when replacing the key."
    )
  else if (instructions.has(provider.id)) notes.push(instructions.get(provider.id))
  if (account && provider.id === "tart-orchard")
    notes.push(
      "Re-enter the URL when replacing the token. Changes to the controller, account name or fingerprint require a new token."
    )
  if (account && provider.accountFields.some((field) => field.type === "secret"))
    notes.push("Leave saved credentials blank to keep them.")
  return notes.join(" ")
}

function confirmation(provider, title) {
  if (!localProviders.has(provider.id))
    return "Save “" + title + "” to Codevisor Cloud and verify with the provider?"
  if (provider.id === "tart-orchard")
    return "Save “" + title + "” and verify with the Orchard controller?"
  return ""
}

function input(field, account) {
  const { key, title } = field
  if (key === "target") return { key, title, value: account?.values.target ?? "" }
  const kept = account && (account.secretsSet.includes(key) || Object.hasOwn(account.values, key))
  return {
    key,
    title,
    secret: true,
    value: "",
    required: field.required && !kept,
    placeholder: kept ? "Leave blank to keep saved value" : ""
  }
}

function read(value) {
  if (
    typeof value !== "string" ||
    Buffer.byteLength(value) > 4096 ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(value)
  )
    throw new Error("Use a shorter value on one line.")
  return value.trim()
}

function validInput(field, value) {
  if (typeof value !== "string" || !value || value !== value.trim()) return false
  if (Buffer.byteLength(value) > 4096 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return false
  if (field.type === "url") return validEndpoint(value)
  if (field.key === "target") return /^[a-z][a-z0-9-]{0,23}$/.test(value) && safeName(value)
  if (field.key === "certificateFingerprint")
    return /^(?:[a-f\d]{2}[ :-]?){31}[a-f\d]{2}$/i.test(value)
  return true
}

function validEndpoint(value) {
  if (!/^https:\/\/[^/]/i.test(value) || /[\\@?#\s]/u.test(value) || !URL.canParse(value))
    return false
  const url = new URL(value)
  return Boolean(url.hostname && !url.username && !url.password)
}

function request(model, { provider, account }, fields, inputs = {}) {
  const name = read(inputs.label ?? publicLabel(account))
  if (name && !safeName(name)) throw new Error("Enter a plain account label.")
  const values = {}
  for (const field of fields) {
    const value = fieldValue(field, account, inputs, model.local)
    if (value) values[field.key] = value
  }
  if (account) checkRotation(provider, account.values, values, inputs)
  if (name && exposesValue(name, values)) throw new Error("Choose a different account label.")
  if (values.target && exposesValue(values.target, values)) throw new Error("Check the region.")
  return { provider: provider.id, ...(name && { label: name }), values }
}

function fieldValue(field, account, inputs, host) {
  if (isMachineField(field)) return host
  const key = field.key
  let value = read(Object.hasOwn(inputs, key) ? inputs[key] : "")
  if (!value && field.type === "secret" && account?.secretsSet.includes(key)) return undefined
  if (!value && !(key === "target" && Object.hasOwn(inputs, key)))
    value = account?.values[key] ?? field.default
  if (!value && !field.required) return undefined
  if (!validInput(field, value))
    throw new Error("Check the required account fields and their format.")
  return value
}

function checkRotation(provider, previous, values, inputs) {
  if (values.serviceAccountToken && !inputs.controllerUrl?.trim())
    throw new Error("Re-enter the controller URL when replacing the token.")
  if (values.apiKey && values.apiUrl && values.apiUrl !== daytonaUrl && !inputs.apiUrl?.trim())
    throw new Error("Re-enter the custom URL when replacing the API key.")
  const changed = (key) => values[key] !== previous[key]
  if (
    provider.id === "daytona" &&
    values.apiUrl !== (previous.apiUrl ?? daytonaUrl) &&
    !values.apiKey
  )
    throw new Error("Enter a new API key when changing the API URL.")
  if (changed("tokenId") && !values.tokenSecret)
    throw new Error("Enter a new token secret when changing the token ID.")
  if (
    ["controllerUrl", "serviceAccountName", "certificateFingerprint"].some(changed) &&
    !values.serviceAccountToken
  )
    throw new Error("Enter a new token when changing the controller, account name or fingerprint.")
}
