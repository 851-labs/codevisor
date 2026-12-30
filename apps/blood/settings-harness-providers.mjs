import { plainText } from "./question-fields.mjs"
import { validId } from "./records.mjs"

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

export async function harnessProviders({ get, write, info, refresh, id, title, back, accountId }) {
  const { id: serverId, machineId } = info ?? {}
  if (typeof write !== "function") throw new Error("Provider management is unavailable.")
  const source = providerSource(id, accountId)
  const heading = displayName(title) ?? source.title

  function verify() {
    const local = info?.kind === "local" && info.id === serverId && info.machineId === machineId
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
