import { selectFrameProject } from "./frame-locations.mjs"
import { selectedTab } from "./launch-tab.mjs"

export const sharedFlags = [
  "worktree",
  "dark",
  "size",
  "scale",
  "hide-sidebar",
  "timings",
  "output"
]
const paletteFlags = new Set([
  ...sharedFlags,
  "no-build",
  "palette",
  "palette-query",
  "bots",
  "tab",
  "harness",
  "model",
  "effort"
])

export function singleFlag(value) {
  if (!Array.isArray(value)) return value === true
  return value.length === 1 && value[0] === true
}

function validateAction(values, action) {
  if (!singleFlag(values[action]) || !singleFlag(values.worktree) || !values.tab)
    throw new Error("Use --" + action + " once with --worktree and --tab.")
  const allowed = new Set([...sharedFlags, "no-build", "tab", action])
  const conflict = Object.keys(values).find((flag) => !allowed.has(flag) && values[flag] != null)
  if (conflict) throw new Error(`--${action} cannot be used with --${conflict}.`)
}

function validatePalette(values) {
  if (!singleFlag(values.palette)) throw new Error("Use --palette once.")
  if (!singleFlag(values.worktree)) throw new Error("Use --worktree once with --palette.")

  const conflict = Object.keys(values).find(
    (flag) => !paletteFlags.has(flag) && values[flag] != null
  )
  if (conflict) throw new Error(`--palette cannot be used with --${conflict}.`)
}

export function showsUpdates(values) {
  if (values.updates || values.palette || values["sidebar-drawer"]) return true
  if (values["hide-sidebar"] || values.tab?.startsWith("archive:")) return false
  const width = Number(values.size?.split("x")[0])
  return Number.isInteger(width) && width >= 720 && width <= 2560
}

export async function openFolder(root, open) {
  const folder = await open(root)
  const available = folder?.ok === true && folder.route === root && !folder.waiting
  if (!available) throw new Error("The checkout is unavailable")
  return folder
}

function validateParameters(values) {
  if (
    !singleFlag(values.parameters) ||
    !singleFlag(values.worktree) ||
    !values.harness ||
    !values.model
  )
    throw new Error("Use --parameters once with --worktree, --harness and --model.")
  const allowed = new Set([
    ...sharedFlags,
    "no-build",
    "project",
    "parameters",
    "draft-stdin",
    "harness",
    "model",
    "effort"
  ])
  const conflict = Object.keys(values).find((flag) => !allowed.has(flag) && values[flag] != null)
  if (conflict) throw new Error(`--parameters cannot be used with --${conflict}.`)
}

export async function panelDetails(frame, open, root) {
  if (!root) throw new Error("This tab has no local checkout")
  const route = "info:" + root
  const reply = await open(route)
  if (!reply?.ok || reply.route !== route || !reply.details?.project)
    throw new Error("The workspace details are unavailable.")
  frame.info = reply
}

export async function commandBots(open, directory) {
  if (directory && !directory.some((row) => !row.archived && row.side > 0)) return []
  const route = directory ? "@bot-portraits" : "@bot-choices"
  const reply = await open(route)
  const rows = reply?.bots
  if (
    !reply?.ok ||
    reply.route !== route ||
    !Array.isArray(rows) ||
    rows.length > 128 ||
    rows.some((row) => !row?.id || !row.name || row.archived) ||
    new Set(rows.map((row) => row.id)).size !== rows.length
  )
    throw new Error("Unavailable bot choices for this command palette.")
  return rows
}

export async function frameActions(values, frame, open) {
  const { navigation } = frame
  if (values.parameters) {
    validateParameters(values)
    frame.parameters = true
  }
  selectFrameProject(values, frame)
  if (values.archive) {
    validateAction(values, "archive")
    const tab = selectedTab(values, navigation)
    const row = navigation.workspaces.find(
      (entry) => entry.archive_control && (entry.home === tab || entry.tabs.includes(tab))
    )
    if (!row) throw new Error("Archive review unavailable.")
    const review = await open("@archive-review:" + row.id)
    if (
      !review?.ok ||
      review.route !== "@archive" ||
      review.key !== row.id ||
      review.archived !== !!row.archived ||
      review.name !== row.name ||
      review.delivery !== "review" ||
      review.ticket !== "read-only"
    )
      throw new Error("Unverified archive review.")
    frame.archive = review
  } else if (values.tab?.startsWith("archive:")) {
    const allowed = new Set([...sharedFlags, "no-build", "tab"])
    if (
      !singleFlag(values.worktree) ||
      Object.keys(values).some((flag) => !allowed.has(flag) && values[flag] != null)
    )
      throw new Error("Open a read-only archived tab with --worktree and --tab alone.")
  }
  if (values.rename) {
    validateAction(values, "rename")
    const tab = selectedTab(values, navigation)
    if (
      !navigation.workspaces.some(
        (row) => row.rename && (row.home === tab || row.tabs.includes(tab))
      )
    )
      throw new Error("This workspace cannot be renamed.")
    frame.rename = true
  }
  if (values.palette) {
    validatePalette(values)
    frame.palette = true
    if (values["palette-query"]) frame.palette_query = values["palette-query"][0]
  }
  if (values.projects) {
    if (!singleFlag(values.projects) || !singleFlag(values.worktree))
      throw new Error("Use --projects once with --worktree.")
    const allowed = new Set([
      ...sharedFlags,
      "no-build",
      "projects",
      "project",
      "harness",
      "model",
      "effort",
      "draft-stdin"
    ])
    const conflict = Object.keys(values).find((flag) => !allowed.has(flag) && values[flag] != null)
    if (conflict) throw new Error(`--projects cannot be used with --${conflict}.`)
    frame.projects = true
  }
  if (values.updates) {
    if (!singleFlag(values.updates) || !singleFlag(values.worktree))
      throw new Error("Use --updates once with --worktree.")
    const allowed = new Set([...sharedFlags, "updates", "tab", "no-build", "bots"])
    const conflict = Object.keys(values).find((flag) => !allowed.has(flag) && values[flag] != null)
    if (conflict) throw new Error(`--updates cannot be used with --${conflict}.`)
    if (!navigation.has_updates || !navigation.updates)
      throw new Error("No verified worktree update report.")
    frame.updates = true
  }
}
