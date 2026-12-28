import { selectFrameProject } from "./frame-locations.mjs"
import { selectedTab } from "./launch-tab.mjs"

export const sharedFlags = [
  "worktree",
  "dark",
  "size",
  "scale",
  "hover",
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

export async function botFrame(values, frame, open, frameOptions) {
  const allowed = new Set([
    ...sharedFlags,
    "no-build",
    "bots",
    "palette",
    "palette-query",
    "updates",
    "thread",
    "info",
    "attachment",
    "lightbox",
    "draft-stdin",
    "sidebar-drawer"
  ])
  const conflict = Object.keys(frameOptions).some(
    (flag) => !allowed.has(flag) && values[flag] != null
  )
  const composing = values["draft-stdin"] || values.attachment || values.lightbox
  if (
    !frame.navigation.bot_access ||
    values.bots.length !== 1 ||
    conflict ||
    (composing && (!values.worktree || values.thread))
  )
    throw new Error("Use --bots once with --worktree. Drafts need an active bot conversation.")
  const thread = values.thread?.[0]
  const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
  if (values.thread && (values.thread.length !== 1 || !uuid.test(thread)))
    throw new Error("Use --thread once with a thread UUID.")
  const {
    checkout,
    machine,
    symbol,
    harnesses,
    artwork,
    branch_art,
    new_bot_art,
    workspaces,
    has_updates,
    updates
  } = frame.navigation
  frame.navigation = {
    checkout,
    machine,
    symbol,
    harnesses,
    artwork,
    branch_art,
    new_bot_art,
    bot_access: true
  }
  if (has_updates) Object.assign(frame.navigation, { has_updates, updates })
  if (frame.palette) frame.navigation.workspaces = workspaces
  const bots = await open("@bots")
  if (!bots.ok || bots.route !== "@bots" || !Array.isArray(bots.bots))
    throw new Error("The bot list is unavailable.")
  frame.bots = bots
  const selected = bots.bots.find((row) => !row.archived)
  if (selected) {
    const route = "bot:" + selected.id
    frame.page = await open(route)
    if (!frame.page.ok || frame.page.route !== route)
      throw new Error("The bot conversation is unavailable.")
  }
  if (values.info) {
    if (!frame.page) throw new Error("No active bot workspace.")
    await panelDetails(frame, open, frame.page.route)
  }
  if (composing && !frame.page?.bot_scope) throw new Error("No active bot composer.")
  if (thread) {
    if (
      !frame.page?.lines?.some(
        (row) => row.thread === thread && ["voice", "thread"].includes(row.marker)
      )
    )
      throw new Error("The selected bot has no visible events for this thread.")
    const route = frame.page.route + ":" + thread
    frame.thread = thread
    frame.thread_page = await open(route)
    if (
      !frame.thread_page?.ok ||
      frame.thread_page.route !== route ||
      !frame.thread_page.thread_title
    )
      throw new Error("The bot thread is unavailable.")
  }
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
