import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { localCheckout } from "./documents.mjs"
import { validId } from "./records.mjs"
import { parseTerminalInput, sendTerminalInput } from "./terminal-line.mjs"
import { liveTerminal } from "./terminal-live.mjs"
import { terminalStart } from "./terminal-start.mjs"
import { projectNavigation, unique } from "./workspaces.mjs"

function indexed(rows) {
  return new Map(unique(rows ?? []).map((item) => [item.id, item]))
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function terminalKey(value) {
  if (validId(value)) return true
  return (
    typeof value === "string" &&
    value.length === 73 &&
    value[36] === ":" &&
    uuid.test(value.slice(0, 36)) &&
    uuid.test(value.slice(37))
  )
}

function terminalOwners(info, navigation, workspaces, target) {
  const panes = indexed(navigation.panes)
  const roots = indexed(navigation.workspaces)
  const projects = indexed(navigation.projects)
  const chats = new Map(unique(navigation.sessions ?? []).map((row) => [row.id.toLowerCase(), row]))
  const owners = new Map()
  const sessions = new Map()
  for (const pane of navigation.panes ?? []) {
    if (pane?.paneType !== "terminal" && pane?.resourceKind !== "terminal") continue
    const key = pane.resourceId ?? pane.id
    if (terminalKey(key)) {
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
      const sessionId = pane.resourceId ?? (uuid.test(pane.id) ? pane.id.toUpperCase() : pane.id)
      if (!terminalKey(sessionId) || sessions.get(sessionId.toLowerCase()) !== pane) continue
      if (pane.serverId != null && pane.serverId !== info.id) continue
      const paired = sessionId.includes(":")
      const chat = chats.get(sessionId.slice(0, 36).toLowerCase())
      if (
        paired &&
        (sessionId.slice(37).toLowerCase() !== pane.id.toLowerCase() ||
          !chat?.createdAt ||
          chat.workspaceId !== root.id ||
          chat.serverId !== root.serverId ||
          chat.projectId !== root.projectId ||
          chat.archivedAt != null ||
          chat.isArchived)
      )
        continue
      const checkout = localCheckout(
        root,
        navigation.checkouts ?? [],
        pane.checkoutId ?? (paired ? chat.checkoutId : undefined) ?? root.defaultCheckoutId
      )
      if (
        !checkout ||
        (paired &&
          ((chat.checkoutId != null && chat.checkoutId !== checkout.id) ||
            (chat.cwd != null && chat.cwd !== checkout.path))) ||
        (root.rootDirectory != null &&
          root.defaultCheckoutId === checkout.id &&
          root.rootDirectory !== checkout.path)
      )
        continue
      try {
        owners.set(tab.id, {
          sessionId,
          chat: paired ? [chat.id, chat.createdAt] : undefined,
          pane: pane.createdAt,
          project: [project.id, project.createdAt],
          workspace: [root.id, root.createdAt],
          checkout: [checkout.id, checkout.createdAt, checkoutIdentity(checkout.path, info)],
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
  return { terminalId: reply.terminalId, nextOutputSeq: reply.nextOutputSeq }
}

export function terminalScreens(context, get, write, connection) {
  const { info, navigation, view, project = projectNavigation } = context
  const owners = terminalOwners(info, navigation, view.workspaces)
  const known = new Map(owners)
  function present(workspaces, accepted) {
    for (const workspace of workspaces) {
      for (const tab of workspace.tabs) {
        if (tab.kind !== "terminal") continue
        const existing = known.get(tab.id)
        if (existing && !isDeepStrictEqual(accepted.get(tab.id), existing)) accepted.delete(tab.id)
        if (accepted.has(tab.id)) tab.terminal_access = true
      }
      if (connection.terminal)
        workspace.tabs = workspace.tabs.filter(
          (tab) => tab.kind !== "terminal" || accepted.has(tab.id)
        )
    }
  }
  present(view.workspaces, owners)
  function bind(listing, workspace, tab, sessionId, checkout) {
    const owner = terminalOwners(info, listing, [workspace], tab.id).get(tab.id)
    if (
      known.has(tab.id) ||
      owner?.sessionId !== sessionId ||
      !isDeepStrictEqual(owner.checkout[2], checkout)
    )
      throw new Error("New terminal changed")
    context.terminalAdded?.(listing, workspace, tab)
    known.set(tab.id, owner)
    owners.set(tab.id, owner)
  }
  const start = terminalStart(context, get, write, bind)
  const attached = new Map()
  let offer
  async function verify(id, owner) {
    const latest = await get("navigation")
    const visible = project(info, latest).workspaces
    const now = terminalOwners(info, latest, visible, id).get(id)
    if (owners.get(id) !== owner || !isDeepStrictEqual(now, owner))
      throw new Error("Terminal changed")
  }
  async function attach({ sessionId, cwd }) {
    return runtime(
      await write("POST", "terminals", { sessionId, cwd, cols: 80, rows: 24, attachOnly: true })
    )
  }
  async function launch({ sessionId, cwd }, cols, rows) {
    return runtime(await write("POST", "terminals", { sessionId, cwd, cols, rows }))
  }
  const live = liveTerminal(
    connection,
    owners,
    verify,
    attach,
    ({ action, tab, focused }) => {
      if (focused || action === "open" || offer?.id === tab) offer = undefined
      if (action === "launch" || action === "restart") attached.delete(tab)
    },
    launch
  )
  const screen = (terminal) =>
    get("terminals/" + terminal + "/screen?format=text").then(terminalScreen)

  async function input(line) {
    const route = "@terminal-input"
    const failure = { route, ok: false, reason: "changed" }
    const request = parseTerminalInput(line)
    if (!request || !offer || offer.ticket !== request.ticket || offer.keys !== request.keys)
      return failure
    const reviewed = offer
    offer = undefined
    const { id, owner, target } = reviewed
    async function current() {
      await verify(id, owner)
      if (
        !isDeepStrictEqual(await attach(owner), target) ||
        !isDeepStrictEqual(await screen(target.terminalId), reviewed.screen)
      )
        throw new Error("Terminal changed")
      await verify(id, owner)
      if (attached.get(id) !== target.terminalId) throw new Error("Terminal closed")
    }
    await current()
    const reason = await sendTerminalInput(connection, target, request.data, current)
    return { route, ok: reason === "sent", reason }
  }
  async function handle(route) {
    if (route.startsWith("@terminal-live:")) return live(route)
    if (route.startsWith("@terminal-plan:") || route.startsWith("@terminal-create:")) {
      offer = undefined
      return start(route)
    }
    if (route.startsWith("@terminal-input:")) {
      try {
        return await input(route)
      } catch {
        return { route: "@terminal-input", ok: false, reason: "changed" }
      }
    }
    const match = /^@terminal(-refresh|-compose|-keys)?:([a-zA-Z0-9_-]{1,128})$/.exec(route)
    if (!match) throw new Error("Invalid terminal route")
    const id = "terminal:" + match[2]
    const owner = owners.get(id)
    if (!owner) throw new Error("Terminal not available")
    offer = undefined
    try {
      await verify(id, owner)
      let terminal = attached.get(id)
      let target
      if (!match[1]) {
        terminal = (await attach(owner)).terminalId
        await verify(id, owner)
      }
      if (!terminal) throw new Error("Attach to the terminal first")
      if (match[1] === "-compose" || match[1] === "-keys") {
        target = await attach(owner)
        if (target.terminalId !== terminal || target.nextOutputSeq < 1)
          throw new Error("Terminal changed")
      }
      const snapshot = await screen(terminal)
      await verify(id, owner)
      attached.set(id, terminal)
      if (target) {
        const ticket = randomUUID()
        offer = { ticket, id, owner, target, screen: snapshot, keys: match[1] === "-keys" }
        return { route, ok: true, terminal: { ...snapshot, input_ticket: ticket } }
      }
      return { route, ok: true, terminal: snapshot }
    } catch (error) {
      attached.delete(id)
      throw error
    }
  }

  handle.stage = (workspaces, listing, map, append = false) => {
    const install = start.stage(workspaces, listing, map, append)
    const next = terminalOwners(info, listing, workspaces)
    present(workspaces, next)
    return () => {
      install()
      if (!append)
        for (const id of owners.keys()) {
          if (next.has(id)) continue
          owners.delete(id)
          attached.delete(id)
          if (offer?.id === id) offer = undefined
        }
      for (const [id, owner] of next) {
        if (owners.has(id)) continue
        known.set(id, owner)
        owners.set(id, owner)
      }
      live.reconcile()
    }
  }
  return handle
}
