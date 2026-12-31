import { posix } from "node:path"

import { workspaceArchive } from "./archive-change.mjs"
import { ensure } from "./archive-check.mjs"
import { relayProfile, remoteCheckout } from "./remote-checkout.mjs"
import { verifyDirectory } from "./remote-projects.mjs"
import { restoreEvidence } from "./restore-events.mjs"

async function storage(transport, info, scope, target, record) {
  const project = remoteCheckout(target.owner.folder, info)
  const root = remoteCheckout(scope.root, info)
  ensure(project && root && !transport.sandbox && scope.serverId === info.id)
  await verifyDirectory(transport, project.path)
  if (scope.worktree) {
    const relative = posix.relative(root.path, project.path)
    ensure(relative === ".." || relative.startsWith("../"))
    await verifyDirectory(transport, root.path, !record)
  } else ensure(project.path === root.path)
  await transport.checkMachine()
  return { project, root, record }
}

function previousTabs(row, routes) {
  const tabs = []
  for (const tab of row.tabs) {
    let previous
    if (row.archived) {
      const pane = tab.id.slice("archive:".length)
      const match = Array.from(routes.values()).find(
        (r) => r.workspaceId === row.id && r.pane === pane
      )
      previous = match?.id ?? (tab.kind === "terminal" ? "terminal:" + pane : undefined)
    } else {
      const pane =
        tab.kind === "terminal" ? tab.id.slice("terminal:".length) : routes.get(tab.id)?.pane
      if (pane) previous = "archive:" + pane
    }
    tabs.push(previous ? { ...tab, previous } : tab)
  }
  return { ...row, tabs }
}

export function archiveActions(transport, info, routes, prepare) {
  const owner = relayProfile(info)
  if (!owner || transport.sandbox) return undefined
  let current
  let reviewed
  let busy = false

  async function replace(id, listing, archived) {
    const staged = await prepare(false, listing)
    const row = staged.visible.find((item) => item.id === id)
    ensure(row && !!row.archived === archived && row.archive_control)
    const previous = archived ? new Map(routes) : routes
    staged.apply()
    return { workspace: previousTabs(row, previous), before: "" }
  }

  function stage(navigation, active, retired) {
    const next = workspaceArchive({
      info,
      navigation,
      rows: [...active, ...retired.filter((row) => row.home?.kind === "chat")],
      get: transport.get,
      write: transport.write,
      remoteStorage: (scope, target, record) => storage(transport, info, scope, target, record),
      async evidence(from, through, workspace) {
        const stream = await transport.restoreStream(from)
        const result = await restoreEvidence(stream, from, through, workspace)
        await transport.checkMachine()
        return result
      },
      replace
    })
    return () => {
      current = next
    }
  }

  async function change(line) {
    const rejected = { route: "@archive", ok: false, delivery: "rejected" }
    if (busy) return rejected
    busy = true
    const before = reviewed
    reviewed = undefined
    try {
      ensure(!transport.sandbox)
      ensure(relayProfile(info) === owner && typeof line === "string" && line.length <= 4096)
      const { ticket } = JSON.parse(line.slice("@archive:".length))
      const actions = ticket ? before : current
      if (!actions) return rejected
      await transport.checkMachine()
      const reply = await actions.change(line)
      if (reply.delivery === "review") reviewed = actions
      return reply
    } catch {
      return rejected
    } finally {
      busy = false
    }
  }
  return { stage, register: (row, listing) => current?.register(row, listing), change }
}
