import { validateFlags } from "../desktop/dev-settings.mjs"
import { openFolder, sharedFlags, singleFlag } from "./frame-actions.mjs"
import { openTab, selectedTab } from "./launch-tab.mjs"
import { unique } from "./workspaces.mjs"

const allowed = new Set([...sharedFlags, "no-build", "variant", "tab", "split-with", "inspector"])
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

export function validateSplit(values, tokens) {
  const targets = values["split-with"]
  if (targets === undefined) return
  if (tokens) validateFlags(tokens, "--split-with", allowed)

  const conflict = Object.keys(values).find((key) => !allowed.has(key) && values[key] !== undefined)
  if (conflict) throw new Error(`--split-with cannot be used with --${conflict}.`)
  if (!singleFlag(values.worktree)) throw new Error("Use --worktree once with --split-with.")
  if (!routeKind(values.tab))
    throw new Error("--split-with requires one --tab with a session UUID or file:<pane UUID>.")

  const singleFile =
    Array.isArray(targets) && targets.length === 1 && routeKind(targets[0]) === "file"
  if (!singleFile) throw new Error("Use --split-with once with file:<pane UUID>.")
  if (values.tab.toLowerCase() === targets[0].toLowerCase())
    throw new Error("Choose distinct tabs for --tab and --split-with.")
}

export async function splitFrame(values, frame, open) {
  const { navigation } = frame
  const [route] = values["split-with"]
  const left = splitTab(values, navigation)
  const right = splitTab({ ...values, tab: route }, navigation)
  const sameScope = sameWorkspace(navigation.workspaces, left, right) && sameCheckout(left, right)
  if (!sameScope)
    throw new Error("Choose two tabs in the same active local workspace and checkout.")

  const page = await activePage(left, open)
  const split = await activePage(right, open)
  const result = { ...frame, page, split }
  if (values.inspector) result.folder = await openFolder(left.folder, open)
  return result
}

function routeKind(route) {
  if (typeof route !== "string") return undefined
  if (uuid.test(route)) return "chat"
  return route.startsWith("file:") && uuid.test(route.slice(5)) ? "file" : undefined
}

function splitTab(values, navigation) {
  const tab = selectedTab(values, navigation)
  const stable =
    !tab.temporary &&
    !tab.unsupported &&
    !tab.preview &&
    (tab.kind ?? "chat") === routeKind(tab.id) &&
    !hasAlias(navigation.workspaces, tab.id)
  if (!stable) throw new Error("Choose one active chat or file tab for each side of the split.")
  return tab
}

function hasAlias(workspaces, route) {
  const key = route.toLowerCase()
  const alias = (tab) =>
    typeof tab?.id === "string" && tab.id !== route && tab.id.toLowerCase() === key
  return workspaces.some(({ home, tabs }) => alias(home) || tabs.some(alias))
}

function sameWorkspace(workspaces, left, right) {
  const owner = unique(workspaces).find((row) => row.tabs.includes(right))
  if (!owner || owner.archived) return false
  if (owner.home === left) return left.kind !== "file"
  return owner.tabs.includes(left)
}

function sameCheckout(left, right) {
  const root = left.folder
  return typeof root === "string" && /^tree:(?:0|[1-9]\d{0,3})$/.test(root) && root === right.folder
}

async function activePage(tab, open) {
  const page = await openTab(tab, open)
  const unavailable = page.waiting || page.archived || page.bot_scope
  if (unavailable) throw new Error("This tab is unavailable")

  const file = tab.kind === "file"
  if (file && !verifiedDocument(page)) throw new Error("A split requires a verified document.")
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
