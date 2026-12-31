import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { readChannel } from "./settings-developer.mjs"
import { identity, updatesPanel } from "./settings-updates.mjs"
import { updateCenterPage } from "./update-center-page.mjs"
import {
  component,
  inspectUpdates,
  machineStatus,
  serverUpdate,
  startUpdates,
  stopUpdates,
  verifyPlan,
  verifyUpdate
} from "./update-component.mjs"

const restartWindow = 5 * 60 * 1000

function installed(server, target) {
  if (!server || server.database !== "ready" || server.current !== target.version) return false
  return target.build === undefined || server.build >= target.build
}

async function resultFor(host, status, target, now) {
  if (!target) return {}
  if (installed(status.server, target))
    return { message: "Server updated to " + target.version + "." }
  if (status.server?.database === "failed")
    return { message: "The server could not finish updating its data." }
  if (status.server) {
    const report = await serverUpdate(host, status, target.channel, false).catch(() => undefined)
    const matches = report && (!report.reportTarget || report.reportTarget === target.version)
    if (matches && report.phase === "failed" && report.reportAt !== target.reportAt)
      return { message: report.message || "The server update failed." }
    if (matches && ["installing", "draining"].includes(report.phase))
      return { pending: target, message: report.message || "Updating…" }
  }
  if (status.run && status.run.state !== "idle") return { pending: target }
  if (now - target.at > restartWindow)
    return { message: "Couldn’t confirm the server update. Refresh Status before trying again." }
  return { pending: target }
}

export function machineUpdateCenter(local, connect, confirmed, clock = Date.now) {
  const original = identity(local.info)
  if (!local.write || !connect || !original) return () => updatesPanel(local)
  const home = {
    local: true,
    name: () => "This Mac",
    id: local.info.id,
    version: local.info.version,
    get: local.get,
    write: local.write
  }
  const pending = new Map()
  const checked = new Map()
  let current

  function connected() {
    verifyUpdate(isDeepStrictEqual(identity(local.info), original))
    const remotes = connect()
    const machines = [home, ...remotes]
    const ids = new Set()
    for (const host of machines) {
      const name = host.name()
      verifyUpdate(
        typeof name === "string" &&
          name.trim() &&
          name.length <= 256 &&
          !/[\p{Cc}\p{Cf}]/u.test(name)
      )
      verifyUpdate(validId(host.id) && !ids.has(host.id.toLowerCase()))
      ids.add(host.id.toLowerCase())
    }
    return machines
  }

  function ensureCurrent(model) {
    const machines = connected()
    verifyUpdate(
      model.rows.length === machines.length &&
        model.rows.every(({ host, name }, i) => host === machines[i] && name === host.name())
    )
  }

  async function read(host, release) {
    const status = await machineStatus(host)
    const result = await resultFor(host, status, pending.get(host), clock())
    if (!result.pending && pending.delete(host) && result.message)
      checked.set(host, { status, outcome: result.message })
    const previous = checked.get(host)
    if (
      previous &&
      (!isDeepStrictEqual(previous.status, status) ||
        (previous.server && previous.server.channel !== release))
    )
      checked.delete(host)
    const row = component(host, status, checked.get(host), result.pending)
    row.message = result.message || checked.get(host)?.outcome
    return row
  }

  async function channel() {
    const choice = await readChannel(home.get)
    return choice.entry?.value ?? "stable"
  }

  async function load(notice = "", prior) {
    const machines = connected()
    for (const cache of [checked, pending]) {
      for (const host of cache.keys()) if (!machines.includes(host)) cache.delete(host)
    }
    const release = await channel().catch(() => undefined)
    const rows = await Promise.all(machines.map((host) => read(host, release)))
    const model = { rows, release, notice }
    ensureCurrent(model)
    if (
      prior &&
      current === prior &&
      prior.release === release &&
      isDeepStrictEqual(prior.rows, rows)
    )
      return undefined
    current = model
    return updateCenterPage(model, {
      observe: () => (current === model ? load(notice, model) : undefined),
      reload: () => load(),
      check: () => change(model, () => inspect(model)),
      start: (plans) => change(model, () => submit(model, plans)),
      cancel: (row) =>
        change(model, async () => {
          verifyUpdate(model.rows.includes(row))
          await stopUpdates(row)
          pending.delete(row.host)
          checked.delete(row.host)
          return "Cancelled the update on " + row.name + ". Paused chats will resume."
        })
    })
  }

  async function change(model, action) {
    verifyUpdate(current === model && confirmed())
    current = undefined
    ensureCurrent(model)
    const release = await channel().catch(() => undefined)
    verifyUpdate(release === model.release)
    let notice
    try {
      notice = await action()
    } finally {
      await local.refresh?.()
    }
    return load(notice)
  }

  async function inspect(model) {
    const ready = model.rows.filter((row) => row.ready)
    verifyUpdate(ready.length)
    const results = await Promise.allSettled(
      ready.map(async (row) => {
        checked.delete(row.host)
        verifyUpdate(isDeepStrictEqual(await machineStatus(row.host), row.status))
        ensureCurrent(model)
        const offer = await inspectUpdates(row, model.release)
        if (["draining", "installing"].includes(offer.server?.phase))
          pending.set(row.host, { ...offer.server, at: clock() })
        checked.set(row.host, offer)
        return !offer.error
      })
    )
    const errors = results.filter((result) => result.status !== "fulfilled" || !result.value)
    if (errors.length)
      return "Some updates couldn’t be checked. Review the status for each computer."
    return ""
  }

  async function submit(model, plans) {
    verifyUpdate(plans.length && plans.every((plan) => model.rows.includes(plan.row)))
    await Promise.all(plans.map((plan) => verifyPlan(plan, model.release)))
    ensureCurrent(model)
    let total = 0
    const expected = plans.reduce(
      (n, plan) => n + plan.harnessIds.length + Number(!!plan.server),
      0
    )
    const problems = []
    for (const plan of plans) {
      const { row } = plan
      checked.delete(row.host)
      try {
        ensureCurrent(model)
        if (plan.server) verifyUpdate((await channel()) === model.release)
        if (plans.length > 1) await verifyPlan(plan, model.release)
        ensureCurrent(model)
        verifyUpdate(confirmed())
        const result = await startUpdates(plan)
        total += result.total
        if (result.restart) pending.set(row.host, { ...result.restart, at: clock() })
      } catch {
        problems.push(row.name)
        break
      }
    }
    const progress = total + " of " + expected + " updates accepted."
    if (problems.length)
      return (
        progress +
        " Couldn’t confirm the request on " +
        problems[0] +
        ". No further updates were started. Refresh Status to check."
      )
    if (total !== expected)
      return progress + " Check for updates again after the current run finishes."
    return progress + " Progress refreshes automatically."
  }

  return async () => {
    if (!connect().length) {
      current = undefined
      checked.clear()
      pending.clear()
      return updatesPanel(local)
    }
    return load()
  }
}
