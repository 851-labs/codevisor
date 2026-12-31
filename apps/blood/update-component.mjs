import { isDeepStrictEqual } from "node:util"

import { timestamp } from "./records.mjs"
import {
  readStatus,
  version,
  harnesses,
  validateRun,
  checkedCatalog,
  checkUpdates,
  cancelRun
} from "./settings-updates.mjs"

export function verifyUpdate(value) {
  if (!value) throw new Error("Update status changed. Check for updates again.")
}

function build(value) {
  verifyUpdate(value === undefined || (Number.isSafeInteger(value) && value >= 0))
  return value
}

function installed(value) {
  verifyUpdate(
    value?.ok === true &&
      version(value.version) &&
      ["ready", "migrating", "failed"].includes(value.database)
  )
  return { current: value.version, build: build(value.buildNumber), database: value.database }
}

export async function machineStatus(host) {
  const [status, server] = await Promise.all([
    readStatus(host.get, host.id, true),
    host.local
      ? { current: version(host.version) || "Connected", database: "ready" }
      : host
          .get("health")
          .then(installed)
          .catch(() => undefined)
  ])
  const { run } = status
  if (!host.local && run?.state === "pausing" && run.pausing && !run.harnessIds.length) {
    const drain = await host.get("restart/drain").catch(() => undefined)
    if (
      drain?.state === "draining" &&
      drain.remaining === run.pausing &&
      drain.harnessIds === undefined &&
      timestamp(drain.startedAt)
    )
      status.pause = drain.startedAt
  }
  return { ...status, server }
}

function target(value, status, channel) {
  const { currentVersion, latestVersion, updateAvailable, checkedAt, migrationState, lastApply } =
    value
  verifyUpdate(
    value.channel === channel && version(currentVersion) && currentVersion === status.server.current
  )
  verifyUpdate(
    version(latestVersion) && typeof updateAvailable === "boolean" && timestamp(checkedAt)
  )
  verifyUpdate(migrationState === "idle")
  const current = build(value.currentBuildNumber)
  const latest = build(value.latestBuildNumber)
  if (current !== undefined && status.server.build !== undefined)
    verifyUpdate(current === status.server.build)
  if (updateAvailable && currentVersion === latestVersion) verifyUpdate(latest > current)
  if (lastApply)
    verifyUpdate(
      ["draining", "installing", "failed"].includes(lastApply.state) && timestamp(lastApply.at)
    )
  return {
    version: latestVersion,
    build: latest,
    currentBuild: current,
    available: updateAvailable,
    phase: lastApply?.state,
    reportAt: lastApply?.at,
    reportTarget: lastApply?.targetVersion,
    message:
      typeof lastApply?.message === "string"
        ? lastApply.message
            .replace(/[\p{Cc}\p{Cf}]/gu, " ")
            .trim()
            .slice(0, 240)
        : undefined,
    channel
  }
}

export async function serverUpdate(host, status, channel, force) {
  verifyUpdate(["stable", "alpha"].includes(channel))
  const path = "update?channel=" + channel + (force ? "&refresh=1" : "")
  return target(await host.get(path), status, channel)
}

export function component(host, status, offer, pending) {
  const current = isDeepStrictEqual(offer?.status, status) ? offer : undefined
  const items = harnesses(status, current?.check)
  const idle =
    status.server?.database === "ready" &&
    status.run?.state === "idle" &&
    !items.some((item) => item.busy)
  const server = current?.server
  const active = server?.phase === "draining" || server?.phase === "installing"
  const name = host.name()
  const ready = idle && !active && !pending && (!host.local || items.length > 0)
  return {
    host,
    name,
    status,
    items,
    server,
    ready,
    pending,
    error: current?.error,
    available: ready && server?.available === true,
    busy:
      active ||
      !!pending ||
      (!!status.run && status.run.state !== "idle") ||
      status.server?.database === "migrating"
  }
}

export async function inspectUpdates(row, channel) {
  const { host, status, items } = row
  verifyUpdate(row.ready)
  const [server, harness] = await Promise.allSettled([
    host.local ? undefined : serverUpdate(host, status, channel, true),
    items.length ? checkUpdates(host.write, items) : undefined
  ])
  const errors = []
  if (server.status === "rejected") errors.push("Couldn’t check the server release.")
  if (harness.status === "rejected") errors.push("Couldn’t check harnesses.")
  return { status, server: server.value, check: harness.value?.check, error: errors.join(" ") }
}

export function updatePlan(row, server, selected) {
  verifyUpdate(row.ready && (server || selected.length))
  verifyUpdate(!server || row.available)
  const harnessIds = selected.map((item) => {
    verifyUpdate(row.items.includes(item) && item.latest)
    return item.id
  })
  return { row, selected, harnessIds, server: server ? row.server : undefined }
}

export async function verifyPlan(plan, channel) {
  const { row, server } = plan
  verifyUpdate(row.name === row.host.name())
  if (server) {
    const current = await serverUpdate(row.host, row.status, channel, false)
    verifyUpdate(isDeepStrictEqual(server, current))
  }
  if (plan.harnessIds.length) {
    const catalog = await row.host.get("harnesses?include=lifecycle")
    const { check } = checkedCatalog(catalog, plan.harnessIds)
    for (const item of plan.selected) {
      const current = check.get(item.id)
      verifyUpdate(
        current?.name === item.name &&
          current.installed === item.installed &&
          current.latest === item.latest &&
          current.major === item.major
      )
    }
  }
  verifyUpdate(isDeepStrictEqual(await machineStatus(row.host), row.status))
}

export async function startUpdates({ row, server, harnessIds }) {
  const payload = { harnessIds, ...(server && { serverChannel: server.channel }) }
  const receipt = await row.host.write("POST", "updates/run", payload, 202)
  const run = validateRun(receipt?.run)
  verifyUpdate(run.harnessIds.every((id) => harnessIds.includes(id)))
  const accepted = receipt.server
  if (server) {
    verifyUpdate(typeof accepted?.accepted === "boolean")
    if (accepted.accepted)
      verifyUpdate(
        accepted.targetVersion === server.version && accepted.targetBuildNumber === server.build
      )
  } else verifyUpdate(accepted === undefined)
  const total = run.harnessIds.length + Number(!!accepted?.accepted)
  verifyUpdate(total === 0 || run.state !== "idle")
  return { total, restart: accepted?.accepted ? server : undefined }
}

export async function stopUpdates(row) {
  verifyUpdate(row.status.pause && isDeepStrictEqual(await machineStatus(row.host), row.status))
  await cancelRun(row.host.write, row.host.get, row.status.run)
}
