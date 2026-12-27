import { validateFlags } from "../desktop/dev-settings.mjs"
import { openFolder, sharedFlags, singleFlag } from "./frame-actions.mjs"
import { openTab, selectedTab } from "./launch-tab.mjs"
import { unique } from "./workspaces.mjs"

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

export function validateNewTab(values, tokens) {
  const key = values["side-chat"] !== undefined ? "side-chat" : "new-tab"
  const modes = values[key]
  if (modes === undefined) return
  validateTabFlags(values, tokens, key)

  const singleMode =
    Array.isArray(modes) && modes.length === 1 && ["tab", "right", "below"].includes(modes[0])
  if (!singleMode) throw new Error(`Use --${key} once with tab, right or below.`)
}

export function validateSplit(values, tokens) {
  const key = values["split-with"] !== undefined ? "split-with" : "float-with"
  const targets = values[key]
  if (targets === undefined) return
  validateTabFlags(values, tokens, key)

  const singleFile =
    Array.isArray(targets) && targets.length === 1 && routeKind(targets[0]) === "file"
  if (!singleFile) throw new Error(`Use --${key} once with file:<pane UUID>.`)
  if (values.tab.toLowerCase() === targets[0].toLowerCase())
    throw new Error(`Choose distinct tabs for --tab and --${key}.`)
}

export async function newTabFrame(values, frame, open) {
  const side = values["side-chat"] !== undefined
  const key = side ? "side-chat" : "new-tab"
  const tab = workspaceTab(values, frame.navigation, "--" + key)
  const workspace = localWorkspace(frame.navigation.workspaces, tab)
  if (!workspace || (side && (!workspace.side_project || workspace.home?.folder !== tab.folder)))
    throw new Error("Choose a tab in an active local workspace and checkout.")

  const page = await activePage(tab, open, "--" + key)
  const result = { ...frame, page, new_tab: values[key][0], ...(side && { side_chat: true }) }
  return withInspector(result, values, tab, open)
}

export async function splitFrame(values, frame, open) {
  const { navigation } = frame
  const [route] = values["split-with"] ?? values["float-with"]
  const left = workspaceTab(values, navigation)
  const right = workspaceTab({ ...values, tab: route }, navigation)
  const owner = localWorkspace(navigation.workspaces, left)
  const sameScope = owner?.tabs.includes(right) && left.folder === right.folder
  if (!sameScope)
    throw new Error("Choose two tabs in the same active local workspace and checkout.")

  const page = await activePage(left, open)
  const split = await activePage(right, open)
  const result = { ...frame, page, split, ...(values["float-with"] && { floating: true }) }
  return withInspector(result, values, left, open)
}

function validateTabFlags(values, tokens, name) {
  const allowed = new Set([...sharedFlags, "no-build", "variant", "tab", "inspector", name])
  if (tokens) validateFlags(tokens, `--${name}`, allowed)

  const conflict = Object.keys(values).find((key) => !allowed.has(key) && values[key] !== undefined)
  if (conflict) throw new Error(`--${name} cannot be used with --${conflict}.`)
  if (!singleFlag(values.worktree)) throw new Error(`Use --worktree once with --${name}.`)
  if (!routeKind(values.tab))
    throw new Error(`--${name} requires one --tab with a session UUID or file:<pane UUID>.`)
}

function routeKind(route) {
  if (typeof route !== "string") return undefined
  if (uuid.test(route)) return "chat"
  return route.startsWith("file:") && uuid.test(route.slice(5)) ? "file" : undefined
}

function workspaceTab(values, navigation, target = "each side of the split") {
  const tab = selectedTab(values, navigation)
  const stable =
    !tab.temporary &&
    !tab.unsupported &&
    !tab.preview &&
    (tab.kind ?? "chat") === routeKind(tab.id) &&
    !hasAlias(navigation.workspaces, tab.id)
  if (!stable) throw new Error(`Choose one active chat or file tab for ${target}.`)
  return tab
}

function hasAlias(workspaces, route) {
  const key = route.toLowerCase()
  const alias = (tab) =>
    typeof tab?.id === "string" && tab.id !== route && tab.id.toLowerCase() === key
  return workspaces.some(({ home, tabs }) => alias(home) || tabs.some(alias))
}

function localWorkspace(workspaces, tab) {
  const root = tab.folder
  const local = typeof root === "string" && /^tree:(?:0|[1-9]\d{0,3})$/.test(root)
  if (!local) return undefined

  return unique(workspaces).find((row) => {
    if (row.archived) return false
    if (row.home === tab) return tab.kind !== "file"
    return row.tabs.includes(tab)
  })
}

async function activePage(tab, open, subject = "A split") {
  const page = await openTab(tab, open)
  const unavailable = page.waiting || page.archived || page.bot_scope
  if (unavailable) throw new Error("This tab is unavailable")

  const file = tab.kind === "file"
  if (file && !verifiedDocument(page)) throw new Error(`${subject} requires a verified document.`)
  if (!file && !Array.isArray(page.lines)) throw new Error("This chat is unavailable")
  return page
}

function verifiedDocument(page) {
  return (
    typeof page.document_id === "string" &&
    /^document:\d+$/.test(page.document_id) &&
    typeof page.document_version === "string" &&
    /^[a-f0-9]{64}$/.test(page.document_version) &&
    typeof page.document_writable === "boolean"
  )
}

async function withInspector(frame, values, tab, open) {
  if (!values.inspector) return frame
  const folder = await openFolder(tab.folder, open)
  return { ...frame, folder }
}
