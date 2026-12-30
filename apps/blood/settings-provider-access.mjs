import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { harness } from "./settings-harness-catalog.mjs"

const profiles = "harnesses/opencode/accounts"

function selected(rows, id) {
  const matches = rows.filter((row) => row.id.toLowerCase() === id.toLowerCase())
  if (matches.length !== 1 || matches[0].id !== id) throw new Error()
  return matches[0]
}

function targetFor(catalog, id) {
  const item = harness(selected(catalog, id))
  if (!item.mutable || !item.ready || item.installed === false) throw new Error()
  const { name, path, launch, version, enabled, wanted, phase } = item
  return { name, path, launch, version, enabled, wanted, phase }
}

function profileFor(accounts, accountId, catalog) {
  const profile = selected(accounts, accountId)
  const { harnessId, profileKind, label, isActive } = profile
  if (harnessId !== "opencode" || !["default", "managed"].includes(profileKind)) throw new Error()
  if (profileKind === "managed" && accountId.toLowerCase() === "default") throw new Error()
  if (typeof label !== "string" || typeof isActive !== "boolean") throw new Error()
  if (accounts.filter((row) => row.profileKind === "default").length > 1) throw new Error()

  const owners = catalog.flatMap((item) =>
    (item.auth?.accounts ?? [])
      .filter((row) => row.id.toLowerCase() === accountId.toLowerCase())
      .map((row) => ({ id: item.id, row }))
  )
  if (owners.length > 1) throw new Error()
  for (const { id, row } of owners) {
    if (
      id !== harnessId ||
      row.harnessId !== id ||
      row.id !== accountId ||
      row.profileKind !== profileKind
    )
      throw new Error()
  }
  return { profileKind, label, isActive }
}

export function providerAccess({ id, info, read, write, refresh, source, accountId, verify }) {
  const { id: serverId, machineId, version } = info
  let initial

  function check(server) {
    verify()
    if (
      !validId(machineId) ||
      server?.kind !== "local" ||
      server.id !== serverId ||
      server.machineId !== machineId ||
      server.version !== version ||
      info.version !== version
    )
      throw new Error()
  }

  async function scope() {
    check(await read("info"))
    const catalog = await read("harnesses?include=lifecycle")
    const target = targetFor(catalog, id)
    let profile
    if (source.profile) profile = profileFor(await read(profiles), accountId, catalog)
    check(info)
    const current = { target, profile }
    initial ??= current
    if (!isDeepStrictEqual(initial, current)) throw new Error()
    return profile?.profileKind === "managed"
  }

  async function load() {
    const managed = await scope()
    const items = await read(source.path)
    if (!Array.isArray(items)) throw new Error()
    if (source.profile) await scope()
    check(info)
    return { managed, items: structuredClone(items) }
  }

  async function recheck(provider) {
    const { items } = await load()
    if (!isDeepStrictEqual(selected(items, provider.id), provider)) throw new Error()
  }

  async function confirm(providerId, expected) {
    const { items } = await load()
    const absent = !items.some((row) => row.id.toLowerCase() === providerId.toLowerCase())
    if (expected === undefined && absent) return
    const item = selected(items, providerId)
    if (!Array.isArray(item.methods) || item.credentialType !== expected) throw new Error()
  }

  async function send(method, path, body, status) {
    check(info)
    try {
      const result = await write(method, path, body, status)
      check(info)
      if (status === 204 && result !== undefined) throw new Error()
      return result
    } finally {
      refresh()
    }
  }

  return { id, accountId, load, scope, recheck, confirm, read, send, refresh }
}

export function providerSession() {
  let commands = []
  let busy = false

  function once(operation) {
    const index = commands.push(operation) - 1
    const expected = commands
    return async (values) => {
      if (busy || commands !== expected) throw new Error("Reopen Providers before continuing.")
      busy = true
      const perform = commands[index]
      commands.length = 0
      commands = []
      try {
        return await perform(values)
      } finally {
        busy = false
      }
    }
  }

  function protect(page) {
    if (page.back) page.back = once(page.back)
    if (page.observe) page.observe = once(page.observe)
    for (const item of [page, ...page.groups.flatMap((group) => group.rows)]) {
      for (const button of item.actions ?? []) {
        if (button.change) button.change = once(button.change)
        if (button.run) button.run = once(button.run)
      }
    }
    return page
  }
  return protect
}
