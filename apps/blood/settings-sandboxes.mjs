import { isDeepStrictEqual } from "node:util"

import { record } from "./capability-fields.mjs"
import { identifier } from "./question-fields.mjs"
import {
  accountActions,
  accountHost,
  accountSummary,
  accountTitles,
  checkAccountChange,
  hostId,
  isMachineField,
  providerName,
  removalActions
} from "./settings-sandbox-accounts.mjs"
import { label, listing, profilePage, optionRows } from "./settings-sandbox-profiles.mjs"

export async function sandboxesPanel({ get, write, info, refresh, secureFields }) {
  const reload = () => sandboxesPanel({ get, write, info, refresh, secureFields })
  const server = serverIdentity(info)
  const [catalog, availability] = await Promise.all([
    catalogFor(get),
    read(get, "sandbox-profiles/availability")
  ])
  catalog.availability = index(availability?.profiles, availabilityRecord, "profileId")
  catalog.local = info.id
  catalog.reload = reload
  catalog.secureFields = secureFields === true
  catalog.hosts = hosts(catalog, info)
  catalog.titles = accountTitles(catalog)
  if (typeof write === "function" && catalog.accounts && catalog.profiles) {
    catalog.commit = changes(catalog, { write, refresh, info, server })
  }

  return listing({
    title: "Sandboxes",
    groups: [
      ...backupGroups(catalog.sandboxes),
      group(
        "Accounts",
        catalog.accounts,
        (account) => accountRow(catalog, account),
        "No accounts yet."
      ),
      ...profileGroups(catalog),
      group(
        "Providers",
        catalog.providers,
        (provider) => providerRow(catalog, provider),
        "No sandbox providers available."
      ),
      group("Hosts", catalog.hosts, (host) => hostRow(catalog, host), "No sandbox hosts connected.")
    ],
    actions: [{ title: "Refresh", run: reload }]
  })
}

async function catalogFor(get) {
  const [providers, accounts, profiles, machines, sandboxes] = await Promise.all([
    read(get, "sandbox-providers"),
    read(get, "sandbox-accounts"),
    read(get, "sandbox-profiles"),
    read(get, "machines"),
    read(get, "sandboxes")
  ])

  return {
    providers: index(providers?.providers, providerRecord),
    accounts: index(accounts?.accounts, accountRecord),
    profiles: index(profiles?.profiles, profileRecord),
    machines: machines?.machines,
    sandboxes,
    validCapabilities:
      Array.isArray(providers?.capabilities) && providers.capabilities.every(validId),
    capabilities: new Set(array(providers?.capabilities)),
    maximums: providers?.maximums ?? {},
    get
  }
}

function serverIdentity(info = {}) {
  return [info.kind, info.id, info.machineId, info.cloudDeviceId, info.version]
}

async function read(get, path) {
  try {
    return structuredClone(await get(path))
  } catch {
    return undefined
  }
}

function array(value) {
  return Array.isArray(value) ? value : []
}

function validId(id) {
  return identifier(id) && id !== "." && id !== ".."
}

function index(items, valid, key = "id") {
  if (!Array.isArray(items)) return undefined
  const rows = new Map()
  for (const item of items) {
    const id = item?.[key]
    if (!validId(id) || rows.has(id) || !valid(item)) return undefined
    rows.set(id, item)
  }
  return rows
}

function providerRecord(provider) {
  if (!Array.isArray(provider.accountFields) || !Array.isArray(provider.profileFields)) return false
  return [...provider.accountFields, ...provider.profileFields].every(
    (field) =>
      record(field) &&
      validId(field.key) &&
      typeof field.label === "string" &&
      (field.max === undefined || Number.isFinite(field.max)) &&
      (field.min === undefined || Number.isFinite(field.min))
  )
}

function accountRecord(item) {
  return (
    validId(item.provider) &&
    record(item.values) &&
    identifier(item.createdAt) &&
    Object.values(item.values).every(
      (value) => typeof value === "boolean" || typeof value === "string" || Number.isFinite(value)
    )
  )
}

function profileRecord(item) {
  return (
    accountRecord(item) &&
    typeof item.name === "string" &&
    (item.accountId === undefined || validId(item.accountId))
  )
}

function availabilityRecord(item) {
  return (
    (item.disabledReason === undefined || typeof item.disabledReason === "string") &&
    (item.full === undefined || typeof item.full === "boolean")
  )
}

function group(title, entries, row, empty) {
  if (!entries) return { title, rows: [{ title: "Couldn’t load this list. Try refreshing." }] }
  const rows = Array.from(entries.values(), row)
  if (!rows.length) rows.push({ title: empty })
  return { title, rows }
}

function backupGroups(sandboxes) {
  const failures = array(sandboxes).filter((item) => typeof item?.backupError === "string")
  if (!failures.length) return []
  return [
    {
      title: "Chat Backups",
      rows: failures.map((item) => ({
        title: label(item.name, "Sandbox"),
        detail: "Chat backup failed. Check the sandbox in Codevisor."
      }))
    }
  ]
}

function providerRow(model, provider) {
  const title = providerName(provider)
  const platform = new Map([
    ["linux", "Linux"],
    ["win32", "Windows"],
    ["darwin", "macOS"]
  ])
  const detail = [label(provider.sandboxNoun), platform.get(provider.platform)]
    .filter(Boolean)
    .join(" · ")
  const setup = (back) => accountActions(model, provider, undefined, back)
  function view(back) {
    const page = listing({
      title,
      back,
      groups: [
        { title: "Provider", rows: [{ title, detail }] },
        accountGroup(model, (account) => account.provider === provider.id),
        { title: "Profile Options", rows: optionRows(provider, {}) }
      ]
    })
    const actions = setup(() => page)
    if (model.commit && !actions.length)
      page.note = "This device can’t set up this provider here. Use Codevisor on a supported Mac."
    page.actions.push(...actions)
    return page
  }
  return (back) => ({
    title,
    detail,
    value: provider.tested === false ? "Untested" : "",
    actions: [{ title: "View", run: () => view(back) }, ...setup(back)]
  })
}

function accountGroup(model, matches) {
  const accounts = model.accounts && [...model.accounts.values()].filter(matches)
  return group("Accounts", accounts, (account) => accountRow(model, account), "No accounts yet")
}

function hosts(model, info) {
  const byId = new Map()
  const machines = array(model.machines).filter((item) => item && !item.ephemeral)
  const local = machines.find((item) => item.id === info.id)
  const name = label(info.name, label(local?.name, "This Mac"))
  if (model.capabilities.size) {
    byId.set(info.id, { id: info.id, name, status: "Local" })
  }
  for (const item of [...(model.accounts?.values() ?? []), ...(model.profiles?.values() ?? [])]) {
    const provider = model.providers?.get(item.provider)
    const id = hostId(provider, item, item)
    if (!validId(id) || byId.has(id)) continue
    if (id === info.id) {
      byId.set(id, { id, name, status: "Unsupported" })
      continue
    }
    const machine = machines.find((m) => m.id === id)
    const status = machine?.online ? "Online" : "Offline"
    byId.set(id, {
      id,
      name: label(machine?.name, "Another Mac"),
      status: machine ? status : "Not connected"
    })
  }
  return byId
}

function hostedHere(model, provider) {
  return [...provider.accountFields, ...provider.profileFields].some(
    (field) => isMachineField(field) && model.capabilities.has(field.capability)
  )
}

function hostRow(model, host) {
  const providers = [...(model.providers?.values() ?? [])].filter(
    (provider) => host.id === model.local && hostedHere(model, provider)
  )
  const groups = providers.map((provider) => ({
    title: providerName(provider),
    rows: optionRows(provider, { maximums: model.maximums[provider.id] })
  }))
  const profiles =
    model.profiles &&
    [...model.profiles.values()].filter((profile) => {
      const provider = model.providers?.get(profile.provider)
      return hostId(provider, linked(model, profile), profile) === host.id
    })
  return (back) => ({
    title: host.name,
    value: host.status,
    detail: providers.map(providerName).join(" · ").slice(0, 512).toWellFormed(),
    actions: [
      {
        title: "View",
        run: () =>
          listing({
            title: host.name,
            back,
            groups: [
              accountGroup(model, (account) => accountHost(model, account) === host.id),
              group(
                "Profiles",
                profiles,
                (profile) => profileRow(model, profile),
                "No profiles on this host"
              ),
              ...groups
            ],
            note:
              host.id === model.local
                ? ""
                : "Host limits are available on the Mac that runs these profiles."
          })
      }
    ]
  })
}

function linked(model, profile) {
  const account = model.accounts?.get(profile.accountId)
  if (account?.provider === profile.provider) return account
  return undefined
}

function accountRow(model, account) {
  const provider = model.providers?.get(account.provider)
  const title = model.titles.get(account.id)
  const profiles =
    model.profiles && [...model.profiles.values()].filter((p) => linked(model, p) === account)
  const count = profiles?.length
  const unit = count === 1 ? "profile" : "profiles"
  const detail = profiles ? `${count} ${unit}` : "Profiles unavailable"

  function editActions(previous) {
    if (!model.commit || !provider) return []
    return [
      { title: "Add Profile", run: () => openProfile(model, account, undefined, previous) },
      ...accountActions(model, provider, account, previous)
    ]
  }

  return (back) => {
    const actions = [
      {
        title: "View",
        run: async () => {
          const options = await accountOptions(model, provider, account)
          const groups = [
            accountSummary(model, account, provider),
            group("Profiles", profiles, (p) => profileRow(model, p), "No profiles yet")
          ]
          if (provider)
            groups.push({ title: "Profile Options", rows: optionRows(provider, options) })
          const page = listing({ title, groups, back, note: options.note })
          page.actions.push(...editActions(() => page), ...removalActions(model, provider, account))
          return page
        }
      }
    ]
    return { title, detail, actions: [...actions, ...editActions(back)] }
  }
}

function profileGroups(model) {
  const row = (profile) => profileRow(model, profile)
  if (!model.profiles?.size) return [group("Profiles", model.profiles, row, "No profiles yet")]
  const profiles = [...model.profiles.values()]
  const known = profiles.filter((p) => linked(model, p))
  const others = profiles.filter((p) => !linked(model, p))
  const groups = []
  if (known.length) groups.push({ title: "Profiles", rows: known.map(row) })
  if (others.length) groups.push({ title: "Other Profiles", rows: others.map(row) })
  return groups
}

function profileStatus(model, profile) {
  const entry = model.availability?.get(profile.id)
  if (!entry) return { value: "Unknown", detail: "Availability couldn’t be checked." }
  if (entry.full)
    return { value: "Full", detail: label(entry.disabledReason, "No capacity right now.", 512) }
  if (entry.disabledReason !== undefined)
    return {
      value: "Unavailable",
      detail: label(entry.disabledReason, "Can’t start on this machine.", 512)
    }
  return { value: "Available", detail: "" }
}

function profileRow(model, profile) {
  const account = linked(model, profile)
  const owner = account ? model.titles.get(account.id) : "Account unavailable"
  const { value, detail } = profileStatus(model, profile)
  return (back) => ({
    title: label(profile.name, "Unnamed profile"),
    value,
    detail: [owner, detail].filter(Boolean).join(" · ").slice(0, 512).toWellFormed(),
    actions: [{ title: "Open", run: () => openProfile(model, account, profile, back) }]
  })
}

async function accountOptions(model, provider, account) {
  if (!provider || !account) return {}
  const host = accountHost(model, account)
  const local = host === model.local
  const limits = local ? model.maximums[provider.id] : {}
  const result = await read(
    model.get,
    `sandbox-accounts/${encodeURIComponent(account.id)}/maximums`
  )
  const maximums = { ...limits, ...result?.maximums }
  if (!record(result?.maximums)) {
    return {
      maximums,
      note: "Account limits couldn’t be loaded. Showing provider defaults and known host limits."
    }
  }
  return { maximums, choices: result.choices }
}

async function openProfile(model, account, profile, back) {
  const provider = model.providers?.get(account?.provider ?? profile.provider)
  const options = await accountOptions(model, provider, account)
  const owner = account ? model.titles.get(account.id) : "Account unavailable"
  const target = { account, profile, provider, options }
  const host = model.hosts.get(model.local)
  return profilePage({
    ...target,
    back,
    owner,
    host,
    capabilities: model.capabilities,
    availability: profile && profileStatus(model, profile),
    save: model.commit && account && provider && ((body) => model.commit(target, body)),
    remove: model.commit && profile && (() => model.commit(target))
  })
}

function changes(model, { write, refresh, info, server }) {
  let busy = false
  return async (target, body) => {
    if (busy) throw new Error("Refresh Sandboxes before making another change.")
    busy = true
    try {
      if (target.kind === "account") {
        const latest = await catalogFor(model.get)
        const current = await read(model.get, "info")
        if (!current || !isDeepStrictEqual(server, serverIdentity(current))) throw stale()
        if (!checkAccountChange(model, latest, target, body, current)) throw stale()
      } else await recheck(model, target, body)
      if (!isDeepStrictEqual(server, serverIdentity(info))) throw stale()
      await submit(write, target, body)
    } catch (error) {
      busy = false
      throw error
    }
    try {
      await refresh()
      return await model.reload()
    } catch {
      throw new Error("The change succeeded. Reopen Sandboxes to see the latest settings.")
    }
  }
}

function stale() {
  return new Error("Sandbox settings changed or couldn’t be verified. Refresh and try again.")
}

async function recheck(model, { provider, account, profile, options }, body) {
  const accounts = index((await read(model.get, "sandbox-accounts"))?.accounts, accountRecord)
  if (!accounts || !isDeepStrictEqual(accounts.get(account?.id ?? profile.accountId), account))
    throw stale()
  if (body) {
    const definitions = await read(model.get, "sandbox-providers")
    const providers = index(definitions?.providers, providerRecord)
    if (!isDeepStrictEqual(providers?.get(provider.id), provider)) throw stale()
    if (!isDeepStrictEqual(new Set(array(definitions.capabilities)), model.capabilities))
      throw stale()
    const latest = await accountOptions(
      { ...model, maximums: definitions.maximums ?? {} },
      provider,
      account
    )
    if (!isDeepStrictEqual(options, latest)) throw stale()
  }
  if (!profile) return
  const current = index((await read(model.get, "sandbox-profiles"))?.profiles, profileRecord)
  if (!isDeepStrictEqual(current?.get(profile.id), profile)) throw stale()
}

async function submit(write, target, body) {
  const account = target.kind === "account"
  const collection = account ? "sandbox-accounts" : "sandbox-profiles"
  const item = account ? target.account : target.profile
  try {
    if (!item) {
      await write("POST", collection, body, 201)
      return
    }
    const path = collection + "/" + encodeURIComponent(item.id)
    if (body) await write("PUT", path, body, 200)
    else await write("DELETE", path, undefined, 204)
  } catch {
    if (account)
      throw new Error("Couldn’t change the sandbox account. Refresh and check your settings.")
    throw new Error("Couldn’t change the sandbox profile. Refresh and check your settings.")
  }
}
