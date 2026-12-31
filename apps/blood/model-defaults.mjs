import { hash } from "node:crypto"

import { checkedScope } from "./launch-config.mjs"
import { isProfileRecord } from "./local-profile.mjs"
import { projectCatalog } from "./model-catalog.mjs"
import { validId } from "./records.mjs"
import { relayProfile } from "./remote-checkout.mjs"
import { unique } from "./workspaces.mjs"

const maxBytes = 64 * 1024
const choiceKeys = ["harness", "model", "project", "kind", "field", "value"]

export function modelDefaults({ storage, info }) {
  const accounts = new WeakMap()
  const scope = machineKey(info)
  let read, saved
  if (scope) {
    try {
      read = storage("model-defaults")
      saved = selection(read().profile, scope)
    } catch {}
  }

  function project(capabilities) {
    const catalog = projectCatalog(capabilities)
    for (const provider of catalog) {
      try {
        accounts.set(provider, checkedScope(capabilities, provider.id).account)
      } catch {}
    }
    return catalog
  }

  function matches(provider, account) {
    return accounts.has(provider) && accounts.get(provider) === account
  }

  function modelKey(provider, model) {
    return stamp([scope, provider.id, accounts.get(provider), model])
  }

  function available() {
    return saved !== undefined && scope === machineKey(info)
  }

  function preferred(catalog) {
    if (!available() || !Array.isArray(catalog)) return undefined
    let found
    for (const provider of unique(catalog)) {
      if (!accounts.has(provider)) continue
      for (const { id: model } of provider.models) {
        if (modelKey(provider, model) !== saved.last) continue
        if (found) return undefined
        found = { harness: provider.id, model }
      }
    }
    return found
  }

  function options(provider) {
    if (!available() || !accounts.has(provider) || !provider.configured) return undefined
    const settings = saved.options[modelKey(provider, provider.configured)]
    if (!settings) return undefined

    const result = { effort: "", picks: [] }
    for (const { field, options: choices } of parameters(provider)) {
      const wanted = settings[stamp(field)]
      if (!wanted) continue
      const value = offeredOption(choices, (id) => stamp(id) === wanted)
      if (!value) continue
      if (field === "") result.effort = value
      else result.picks.push({ field, value })
    }
    return result
  }

  function change(choice, catalog) {
    try {
      if (!read || scope !== machineKey(info) || !validChoice(choice)) return false
      if (!Array.isArray(catalog)) return false
      const provider = unique(catalog).find((item) => item.id === choice.harness)
      if (!accounts.has(provider) || !offered(provider, choice, catalog.length)) return false

      const key = modelKey(provider, choice.model)
      const next = persist(read, scope, key, choice)
      if (!next) return false
      saved = next
      return true
    } catch {
      return false
    }
  }

  return {
    get available() {
      return available()
    },
    preferred,
    options,
    change,
    project,
    matches
  }
}

function machineKey(info) {
  const profile = relayProfile(info)
  if (profile) return stamp([info.id, profile])
  if (info?.kind !== "local" || !validId(info.id) || !validId(info.machineId)) return undefined
  return stamp([info.id, info.machineId])
}

function stamp(value) {
  return hash("sha256", JSON.stringify(value))
}

function validChoice(choice) {
  return (
    isProfileRecord(choice) &&
    Reflect.ownKeys(choice).length === choiceKeys.length &&
    choiceKeys.every(
      (key) => typeof Object.getOwnPropertyDescriptor(choice, key)?.value === "string"
    ) &&
    (choice.project === "" || validId(choice.project))
  )
}

function offered(provider, { kind, model, field, value }, count) {
  if (provider.models.filter((item) => item.id === model).length !== 1) return false
  if (kind === "model") return field === "" && value === ""
  if (kind !== "parameter" || count !== 1 || provider.configured !== model) return false

  const fields = parameters(provider).filter((item) => item.field === field)
  return fields.length === 1 && offeredOption(fields[0].options, (id) => id === value) !== undefined
}

function parameters(provider) {
  const effort = { field: "", options: provider.efforts }
  return [effort, ...(provider.parameters ?? [])].filter(
    ({ field, persistent }) => field !== "mode" && field !== "persistent" && !persistent
  )
}

function offeredOption(options, accepts) {
  const matches = options.filter(({ id }) => id !== "persistent" && accepts(id))
  if (matches.length === 1) return matches[0].id
  return undefined
}

function persist(read, scope, key, { kind, field, value }) {
  const { profile, save } = read()
  const previous = selection(profile, scope)
  const options = { ...previous?.options }
  if (kind === "parameter") options[key] = { ...options[key], [stamp(field)]: stamp(value) }

  const next = { last: key, options }
  if (tooLarge({ ...profile, [scope]: next })) return undefined
  profile[scope] = next
  save()
  return next
}

function tooLarge(profile) {
  return Buffer.byteLength(JSON.stringify(profile)) + 1 >= maxBytes
}

function selection(profile, scope) {
  if (tooLarge(profile) || !validEntries(profile, validSelection))
    throw new Error("Invalid model defaults")
  return profile[scope]
}

function validSelection(entry) {
  return (
    isProfileRecord(entry) &&
    Object.keys(entry).length === 2 &&
    digest(entry.last) &&
    validEntries(entry.options, (settings) => validEntries(settings, digest))
  )
}

function validEntries(entries, valid) {
  return (
    isProfileRecord(entries) &&
    Object.entries(entries).every(([key, value]) => digest(key) && valid(value))
  )
}

function digest(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
}
