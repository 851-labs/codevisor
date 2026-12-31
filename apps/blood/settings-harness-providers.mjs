import { plainText } from "./question-fields.mjs"
import { validId } from "./records.mjs"
import { providerAccess, providerSession } from "./settings-provider-access.mjs"
import { providerActions } from "./settings-provider-flow.mjs"
import { label, providerForm, supportedMethod } from "./settings-provider-prompts.mjs"

const profilesPath = "harnesses/opencode/accounts"
const pageSize = 200
const unavailable = "Unavailable on this machine"
const piMethods = new Map([
  ["oauth", "Provider Account"],
  ["api_key", "API Key"]
])
const openCodeMethods = new Map([
  ["oauth", "Provider Account"],
  ["api", "API Key"]
])

export async function harnessProviders({
  get,
  write,
  info,
  refresh,
  id,
  title,
  back,
  accountId,
  authAvailable,
  connectedComputer
}) {
  const { id: serverId, machineId } = info ?? {}
  if (typeof write !== "function") throw new Error("Provider management is unavailable.")
  const source = providerSource(id, accountId)
  const heading = displayName(title) ?? source.title

  function verify() {
    const local =
      (info?.kind === "local" || (connectedComputer && info?.kind === "remote")) &&
      info.id === serverId &&
      info.machineId === machineId
    if (!local || !validId(serverId)) throw new Error("The local server changed. Reopen Settings.")
  }

  async function read(path) {
    verify()
    const result = await get(path)
    verify()
    return result
  }

  async function currentProfile() {
    if (!source.profile) return true
    const accounts = await read(profilesPath)
    if (!Array.isArray(accounts)) throw new Error("Couldn’t load profiles.")
    const matches = accounts.filter((account) => account?.id === accountId)
    return matches.length === 1 && matches[0].harnessId === "opencode"
  }

  async function open(offset, items) {
    verify()
    try {
      if (!(await currentProfile())) return stale()
      if (!items) {
        const data = await read(source.path).catch(() => undefined)
        if (source.profile && !(await currentProfile())) return stale()
        items = providerRows(data, source)
      }
      verify()
      return list({ title: heading, back, open, reload }, items, offset)
    } catch {
      verify()
      return message("Couldn’t load providers on this machine. Try refreshing.")
    }
  }

  function reload(offset) {
    return {
      title: "Refresh",
      run: () => {
        verify()
        refresh()
        return open(offset)
      }
    }
  }

  function stale() {
    return message("This OpenCode profile is no longer available. Go back to choose a profile.")
  }

  function message(note) {
    return { title: heading, back, note, groups: [], actions: [reload(0)] }
  }

  if (authAvailable === true) {
    verify()
    const access = providerAccess({ id, accountId, info, read, write, refresh, source, verify })
    return interactiveProviders(access, source, heading, back)
  }
  return open(0)
}

function providerSource(id, accountId) {
  if (id === "pi" && accountId === undefined)
    return {
      title: "Pi Providers",
      path: "harnesses/pi/providers",
      method: (method) => piMethods.get(method),
      credential: (type) => piMethods.get(type)
    }
  if (id !== "opencode" || !validId(accountId)) throw new Error("Invalid provider selection.")
  return {
    title: "OpenCode Providers",
    profile: true,
    path: profilesPath + "/" + encodeURIComponent(accountId) + "/providers",
    method: (method) => openCodeMethods.get(method?.type),
    credential: (type) => {
      if (type === "wellknown") return "External Credential"
      return openCodeMethods.get(type)
    }
  }
}

function displayName(value) {
  if (!plainText(value, 120) || !/^[\p{L}\p{N}][\p{L}\p{N} ()+&·_-]*$/u.test(value))
    return undefined
  if (/\b(?:header|error|failed|exception|authorization)\b/i.test(value)) return undefined
  return value
}

function providerRows(data, source) {
  if (!Array.isArray(data)) throw new Error("Couldn’t read providers.")
  const configured = []
  const available = []
  const unknown = []
  for (const provider of data) {
    if (!Array.isArray(provider?.methods)) throw new Error("Couldn’t read provider methods.")
    const title = displayName(provider.name) ?? "Unnamed provider"
    const methods = new Set(provider.methods.map(source.method).filter(Boolean))
    const supported = [...methods].join(", ") || "None reported"
    const row = { title, detail: "Supported methods · " + supported }
    const type = source.credential(provider.credentialType)
    if (type) {
      row.value = type
      if (source.profile && provider.accountLabel === unavailable) row.detail = unavailable
      configured.push(row)
    } else if (provider.credentialType === undefined) {
      available.push(row)
    } else {
      unknown.push(row)
    }
  }
  return [
    { title: "Configured", rows: configured },
    { title: "Not configured", rows: available },
    { title: "Status unknown", rows: unknown }
  ]
}

function list(client, items, start) {
  const count = items.reduce((total, group) => total + group.rows.length, 0)
  const offset = start < count ? start : 0
  const groups = []
  let index = 0
  for (const group of items) {
    const from = Math.max(0, offset - index)
    const rows = group.rows.slice(from, offset + pageSize - index)
    if (rows.length) groups.push({ title: group.title, rows })
    index += group.rows.length
    if (index >= offset + pageSize) break
  }
  if (!count) groups.push({ title: "This machine", rows: [{ title: "No providers found" }] })

  const actions = [client.reload(offset)]
  if (offset + pageSize < count)
    actions.push({ title: "More", run: () => client.open(offset + pageSize, items) })
  const back = offset ? () => client.open(offset - pageSize, items) : client.back
  const note = "Configuration reported by this machine. Live connections haven’t been tested."
  return { title: client.title, back, note, groups, actions }
}

function interactiveProviders(access, source, heading, back) {
  const protect = providerSession()
  const reopen = (offset, query) => () => open(offset, query)

  async function open(offset = 0, query = "", snapshot) {
    try {
      if (snapshot) await access.scope()
      const { managed, items } = snapshot ?? (await access.load())
      const searchFor = (text) => open(0, text, { managed, items })
      const clear = () => searchFor("")
      const scope = scopeName(source, managed)
      const reload = reopen(offset, query)
      const context = { access, source, managed, scope, protect, reload }
      const groups = discovery(context, items, query)
      const client = {
        title: heading,
        open: (index) => open(index, query, { managed, items }),
        back: query ? clear : back,
        reload: (index) => ({
          title: "Refresh",
          run: () => {
            access.refresh()
            return open(index, query)
          }
        })
      }
      const page = list(client, groups, offset)
      page.note = scope
      page.fields = [
        { key: "search", title: "Search providers", value: plainText(query, 120) ? query : "" }
      ]
      page.actions.unshift({ title: "Search", run: ({ search }) => searchFor(search.trim()) })
      if (query) page.actions.push({ title: "Clear Search", run: clear })
      return protect(page)
    } catch {
      return protect({
        title: heading,
        back,
        groups: [],
        note: "Couldn’t verify providers. Reopen Harnesses to check this machine and profile.",
        actions: [{ title: "Refresh", run: () => open() }]
      })
    }
  }
  return open()
}

function scopeName(source, managed) {
  if (managed) return "Managed OpenCode profile · Provider accounts and API keys"
  if (source.profile) return "Default OpenCode profile on this machine · Provider accounts only"
  return "Pi on this machine · Provider accounts only"
}

function folded(value) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
}

function discovery(context, items, query) {
  const { source, managed } = context
  const configured = []
  const available = []
  const seen = new Set()
  const search = folded(query)
  for (const provider of items) {
    if (typeof provider?.id !== "string" || !/^[a-z0-9_-][a-z0-9._-]{0,127}$/i.test(provider.id))
      continue
    if (!Array.isArray(provider.methods)) throw new Error()
    const key = provider.id.toLowerCase()
    if (seen.has(key)) throw new Error()
    seen.add(key)
    const title = displayName(provider.name)
    if (!title || !folded(title).includes(search)) continue
    const credential = source.credential(provider.credentialType)
    if (!credential && provider.credentialType !== undefined) continue
    const methods = availableMethods(provider, source, managed)
    const removable = credential && (managed || provider.credentialType === "oauth")
    if (!methods.length && !removable && !credential) continue
    const row = providerRow(context, provider, title, methods, credential, removable)
    if (credential) configured.push(row)
    else available.push(row)
  }
  return [
    { title: "Configured", rows: configured },
    { title: "Not configured", rows: available }
  ]
}

function availableMethods(provider, source, managed) {
  if (!source.profile) {
    if (!provider.methods.includes("oauth")) return []
    return [{ id: "oauth", type: "oauth", title: "Provider Account", prompts: [], pi: true }]
  }
  const methods = []
  const seen = new Set()
  for (const method of provider.methods) {
    if (seen.has(method?.id)) return []
    seen.add(method?.id)
    if (!managed && method?.type !== "oauth") continue
    if (!supportedMethod(method, provider.id)) continue
    const { id, type, prompts } = method
    methods.push({ id, type, prompts, title: label(method.label, source.method(method)) })
  }
  if (methods.length > pageSize) return []
  return methods
}

function providerTarget({ managed, source }, title) {
  if (managed) return title + " in this managed OpenCode profile"
  if (source.profile) return title + " in the default OpenCode profile on this machine"
  return title + " in Pi on this machine"
}

function providerRow(context, provider, title, methods, credential, removable) {
  const { access, source, protect, reload, scope } = context
  const path = source.path + "/" + encodeURIComponent(provider.id)
  const operations = providerActions(access, protect, reload, title)
  const destination = providerTarget(context, title)
  const actions = []
  if (methods.length) {
    const replacing = Boolean(credential)
    const confirm = replacing
      ? `Replace the existing ${credential} for ${destination}? This can overwrite its saved credential.`
      : `Sign in to ${destination}? This can contact the provider.`
    const client = {
      title,
      scope,
      protect,
      replacing,
      confirm,
      providerId: provider.id,
      back: reload,
      start: (type, body) => operations.start(provider, path, type, body)
    }
    actions.push({
      title: replacing ? "Replace…" : "Sign In…",
      run: () => chooseMethod(client, methods)
    })
  }
  if (removable)
    actions.push({
      title: "Sign Out",
      destructive: true,
      confirm: "Remove the saved " + credential + " for " + destination + "?",
      change: () => operations.remove(provider, path)
    })
  const supported = [...new Set(methods.map((method) => method.title))].join(", ")
  let detail = supported.length <= 500 ? supported : "Multiple sign-in methods"
  if (credential && !removable) detail = "Managed by the harness on this machine."
  if (source.profile && provider.accountLabel === unavailable) detail = unavailable
  return { title, value: credential, detail, actions }
}

function chooseMethod(client, methods) {
  if (methods.length === 1) return providerForm(client, methods[0])
  const rows = methods.map((method, index) => ({
    title: method.title,
    detail: "Method " + (index + 1),
    actions: [{ title: "Choose", run: () => providerForm(client, method) }]
  }))
  return client.protect({
    title: client.title,
    back: client.back,
    note: client.scope,
    groups: [{ title: "Sign-in method", rows }]
  })
}
