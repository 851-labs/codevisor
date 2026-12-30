import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { localCheckout } from "./documents.mjs"
import { validId } from "./records.mjs"
import { projectNavigation, unique } from "./workspaces.mjs"

function indexed(rows) {
  return new Map(unique(rows ?? []).map((item) => [item.id, item]))
}

function terminalOwners(info, navigation, workspaces, target) {
  const panes = indexed(navigation.panes)
  const roots = indexed(navigation.workspaces)
  const projects = indexed(navigation.projects)
  const owners = new Map()
  const sessions = new Map()
  for (const pane of navigation.panes ?? []) {
    if (pane?.paneType !== "terminal" && pane?.resourceKind !== "terminal") continue
    const key = pane.resourceId ?? pane.id
    if (validId(key)) {
      const id = key.toLowerCase()
      sessions.set(id, sessions.has(id) ? undefined : pane)
    }
  }
  for (const workspace of workspaces) {
    const root = roots.get(workspace.id)
    const project = projects.get(root?.projectId)
    if (
      !root?.createdAt ||
      !project?.createdAt ||
      root.isArchived !== false ||
      root.serverId !== info.id
    )
      continue
    for (const tab of workspace.tabs) {
      if (tab.kind !== "terminal" || (target && tab.id !== target)) continue
      const pane = panes.get(tab.id.slice("terminal:".length))
      if (!pane?.createdAt || pane.workspaceId !== root.id || pane.paneType !== "terminal") continue
      const sessionId = pane.resourceId ?? pane.id
      if (!validId(sessionId) || sessions.get(sessionId.toLowerCase()) !== pane) continue
      if (pane.serverId != null && pane.serverId !== info.id) continue
      const checkout = localCheckout(
        root,
        navigation.checkouts ?? [],
        pane.checkoutId ?? root.defaultCheckoutId
      )
      if (
        !checkout ||
        (root.rootDirectory != null &&
          root.defaultCheckoutId === checkout.id &&
          root.rootDirectory !== checkout.path)
      )
        continue
      try {
        owners.set(tab.id, {
          sessionId,
          pane: pane.createdAt,
          project: [project.id, project.createdAt],
          workspace: [root.id, root.createdAt],
          checkout: [checkout.id, checkout.createdAt, checkoutIdentity(checkout.path)],
          cwd: checkout.path
        })
      } catch {
        continue
      }
    }
  }
  return owners
}

function terminalScreen(response) {
  if (
    response?.format !== "text" ||
    typeof response.screen !== "string" ||
    !response.screen.isWellFormed()
  ) {
    throw new Error("Invalid terminal screen")
  }
  const source = response.screen
    .replaceAll("\r\n", "\n")
    .replace(/[\p{Bidi_Control}\p{Cc}\p{Zl}\p{Zp}]/gu, (ch) =>
      ch === "\n" || ch === "\t" ? ch : "�"
    )
  const bytes = Buffer.from(source)
  let start = Math.max(0, bytes.length - 65536)
  while ((bytes[start] & 0xc0) === 0x80) start++
  let count = 0
  for (let i = bytes.length - 1; i >= start; i--) {
    if (bytes[i] === 10 && ++count === 500) {
      start = i + 1
      break
    }
  }
  return { text: bytes.toString("utf8", start), truncated: start > 0 }
}

function runtime(reply) {
  if (
    !validId(reply?.terminalId) ||
    reply.websocketPath !== "/v1/terminals/" + reply.terminalId + "/socket" ||
    !Number.isSafeInteger(reply.nextOutputSeq) ||
    reply.nextOutputSeq < 0
  )
    throw new Error("Invalid terminal")
  return reply.terminalId
}

export function terminalScreens(info, navigation, view, get, post) {
  const owners = terminalOwners(info, navigation, view.workspaces)
  for (const workspace of view.workspaces) {
    for (const tab of workspace.tabs) if (owners.has(tab.id)) tab.terminal_access = true
  }
  const attached = new Map()
  return async (route) => {
    const refresh = route.startsWith("@terminal-refresh:")
    const id = refresh ? "terminal:" + route.slice("@terminal-refresh:".length) : route.slice(1)
    const owner = owners.get(id)
    if (!owner) throw new Error("Terminal not available")
    async function verify() {
      const latest = await get("navigation")
      const visible = projectNavigation(info, latest).workspaces
      const now = terminalOwners(info, latest, visible, id).get(id)
      if (!isDeepStrictEqual(now, owner)) throw new Error("Terminal changed")
    }
    try {
      await verify()
      let terminal = attached.get(id)
      if (!refresh) {
        const { sessionId, cwd } = owner
        terminal = runtime(
          await post("terminals", { sessionId, cwd, cols: 80, rows: 24, attachOnly: true })
        )
        await verify()
      }
      if (!terminal) throw new Error("Attach to the terminal first")
      const screen = terminalScreen(await get("terminals/" + terminal + "/screen?format=text"))
      await verify()
      attached.set(id, terminal)
      return { route, ok: true, terminal: screen }
    } catch (error) {
      attached.delete(id)
      throw error
    }
  }
}
