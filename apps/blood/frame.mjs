import { spawnSync } from "node:child_process"
import { chmodSync, linkSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { paletteOptions, validatePaletteQuery } from "../desktop/dev-frame-palette.mjs"
import {
  frameEnvironment,
  settingsDisplay,
  settingsOptions,
  settingsTargets
} from "../desktop/dev-settings.mjs"
import { frameVariants } from "../desktop/dev-variants.mjs"
import {
  commandBots,
  frameActions,
  openFolder,
  panelDetails,
  sharedFlags,
  showsUpdates
} from "./frame-actions.mjs"
import { frameActivity, validateToolResult } from "./frame-activity.mjs"
import { editorFrame, validateEditorCommand } from "./frame-find.mjs"
import { imageFrame, imageSelected, validateImage } from "./frame-image.mjs"
import { newTabFrame, splitFrame, validateNewTab, validateSplit } from "./frame-split.mjs"
import { openTab, selectedTab } from "./launch-tab.mjs"
import { selectModel } from "./model-selection.mjs"
import { imagePacket } from "./picture-wire.mjs"
import { Selections } from "./staging.mjs"
import { launchPacket } from "./typography.mjs"

export { selectModel }

export const frameOptions = {
  ...settingsOptions,
  worktree: { type: "boolean", multiple: true },
  tab: { type: "string" },
  "split-with": { type: "string", multiple: true },
  "float-with": { type: "string", multiple: true },
  "open-image": { type: "string", multiple: true },
  "new-tab": { type: "string", multiple: true },
  "side-chat": { type: "string", multiple: true },
  harness: { type: "string" },
  model: { type: "string" },
  models: { type: "boolean" },
  parameters: { type: "boolean", multiple: true },
  projects: { type: "boolean", multiple: true },
  project: { type: "string", multiple: true },
  locations: { type: "boolean", multiple: true },
  ...paletteOptions,
  rename: { type: "boolean", multiple: true },
  updates: { type: "boolean", multiple: true },
  archive: { type: "boolean", multiple: true },
  bots: { type: "boolean", multiple: true },
  thread: { type: "string", multiple: true },
  harnesses: { type: "boolean", multiple: true },
  opening: { type: "boolean", multiple: true },
  lightbox: { type: "boolean", multiple: true },
  attachment: { type: "string", multiple: true },
  effort: { type: "string" },
  "draft-stdin": { type: "boolean" },
  "find-stdin": { type: "boolean", multiple: true },
  "go-to-line": { type: "boolean", multiple: true },
  preview: { type: "boolean" },
  follow: { type: "string" },
  worked: { type: "string" },
  "above-bottom": { type: "string" },
  tools: { type: "boolean" },
  "tool-result": { type: "string", multiple: true },
  "hide-sidebar": { type: "boolean" },
  "sidebar-drawer": { type: "boolean", multiple: true },
  inspector: { type: "boolean" },
  info: { type: "boolean", multiple: true }
}

const defaultSize = "1280x820"

function validateFrameOptions(values, tokens) {
  validatePaletteQuery(values)
  validateImage(values, tokens)
  validateNewTab(values, tokens)
  validateSplit(values, tokens)
  validateToolResult(values, tokens)
}

export function frameWorktree(values, tokens) {
  validateFrameOptions(values, tokens)
  if (values.settings) {
    const { options } = framePlan(values)
    return { frame: options, reportUpdates: false }
  }
  if (values["find-stdin"] || values["go-to-line"]) validateEditorCommand(values)
  if (!values.variant) {
    const frame = { size: defaultSize, ...values }
    return { frame, reportUpdates: showsUpdates(frame) }
  }

  const { options, targets } = framePlan(values)
  const reportUpdates = targets.some(({ width, height }) =>
    showsUpdates({ ...options, size: `${width}x${height}` })
  )
  return { frame: options, reportUpdates }
}

function framePlan(values) {
  const { variant, ...options } = values
  if (options.settings) return { options, targets: settingsTargets(values) }
  if (variant && !options.worktree) throw new Error("Use --variant with --worktree.")
  if (!options.output?.endsWith(".png") || lstatSync(options.output, { throwIfNoEntry: false }))
    throw new Error("Specify a new PNG file with --output")

  const base = { ...frameDisplay(options), output: resolve(options.output) }
  const sidebarDrawer = !!options["sidebar-drawer"]
  const variants = frameVariants(variant, { ...base, sidebarDrawer })
  return { options, targets: [base, ...variants] }
}

function frameDisplay(values) {
  const size = values.size ?? defaultSize
  const [w, h] = size.split("x").map(Number)
  const validSize = size === w + "x" + h && Number.isInteger(w) && Number.isInteger(h)
  if (!validSize) throw new Error("Use a window size such as 1280x820")
  const validScale = ["1", "2"].includes(values.scale)
  const inBounds = w >= 420 && w <= 2560 && h >= 320 && h <= 1600
  if (!inBounds || !validScale) throw new Error("Use 420x320 to 2560x1600 points at scale 1 or 2")
  return { width: w, height: h, scale: Number(values.scale), dark: !!values.dark }
}

async function readDraft(input) {
  if (input.isTTY) throw new Error("Pipe the UTF-8 draft to standard input.")
  const bytes = []
  let size = 0
  for await (const chunk of input) {
    size += chunk.length
    if (size > 65536) throw new Error("Use at most 64 KiB of draft text.")
    bytes.push(chunk)
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(bytes))
}

async function botFrame(values, frame, open) {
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
    workspaces,
    has_updates,
    updates
  } = frame.navigation
  frame.navigation = { checkout, machine, symbol, harnesses, artwork, branch_art, bot_access: true }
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

export async function frameData(values, navigation, open, input) {
  validateFrameOptions(values)
  const frame = await prepareFrame(values, navigation, open, input)
  if (frame.palette && navigation.bot_access) {
    const rows = await commandBots(open, frame.bots?.bots)
    if (rows.length) frame.bot_choices = rows
  }
  return frame
}

async function prepareFrame(values, navigation, open, input) {
  if (values.settings) {
    const display = settingsDisplay(values)
    const blank = { checkout: navigation?.checkout, workspaces: [], files: [], pages: [] }
    return { navigation: blank, ...display, settings: true, sidebar: false }
  }
  const frame = { navigation, ...frameDisplay(values), sidebar: !values["hide-sidebar"] }
  if (imageSelected(values, navigation)) return imageFrame(values, frame, open)
  if (values["new-tab"] || values["side-chat"]) return newTabFrame(values, frame, open)
  if (values["split-with"] || values["float-with"]) return splitFrame(values, frame, open)
  if (values["find-stdin"] || values["go-to-line"])
    return editorFrame(values, frame, open, input ?? process.stdin)

  await frameActions(values, frame, open)
  if (
    values.info &&
    (!values.worktree ||
      values.info.length !== 1 ||
      values.inspector ||
      values["sidebar-drawer"] ||
      values.lightbox ||
      (!values.bots && !values.tab))
  )
    throw new Error("Use --info once with a worktree tab or bot and no other inspector or overlay.")
  if (values["sidebar-drawer"]) {
    if (
      values["sidebar-drawer"].length !== 1 ||
      frame.width >= 720 ||
      !frame.sidebar ||
      values.inspector ||
      values.models ||
      values.harnesses ||
      values.lightbox
    )
      throw new Error(
        "Use --sidebar-drawer once below 720 points without another overlay or --hide-sidebar."
      )
    frame.sidebar_drawer = true
  }
  if (values.bots) await botFrame(values, frame, open)
  else if (values.thread) throw new Error("Use --thread with --bots.")
  if (values["draft-stdin"]) {
    if (values.preview || values.follow != null)
      throw new Error("Draft text needs a visible composer.")
    frame.draft = await readDraft(input ?? process.stdin)
  }
  if (
    values.lightbox &&
    (values.lightbox.length !== 1 || !values.attachment || values.models || values.harnesses)
  )
    throw new Error("Use --lightbox once with a visible image attachment.")
  if (values.attachment) {
    if (
      !values.worktree ||
      values.preview ||
      values.follow != null ||
      values.harnesses ||
      values.attachment.length < 1 ||
      values.attachment.length > 10
    )
      throw new Error("Use one to ten --attachment paths in a worktree composer.")
    const files = new Selections({ maxBytes: 32 * 1024 * 1024 })
    try {
      frame.assets = []
      for (const path of values.attachment) frame.assets.push(await files.stage(resolve(path)))
      if (values.lightbox) {
        const asset = frame.assets.find((item) => item.rgba)
        if (!asset) throw new Error("The lightbox needs a supported image attachment.")
        frame.lightbox = asset.id
        frame.image = await files.picture(asset.id)
      }
    } finally {
      await files.close()
    }
  }
  if (values.bots) return frame
  if (values.opening) {
    if (
      values.opening.length !== 1 ||
      values.models ||
      !values.harness ||
      !values.model ||
      (!frame.draft?.trim() && !frame.assets?.length) ||
      Buffer.byteLength(frame.draft ?? "") > 8192 ||
      navigation.launch
    ) {
      throw new Error(
        "Use --opening once with --harness, --model and either --draft-stdin or --attachment in New Chat."
      )
    }
    frame.opening = true
  }
  const offset = values["above-bottom"]
  if (offset != null) {
    if (!/^\d{1,4}$/.test(offset) || Number(offset) > 4096)
      throw new Error("Choose --above-bottom between 0 and 4096 points.")
    if (!values.tab || values.follow != null) throw new Error("Scrolling needs a chat tab.")
    frame.above_bottom = Number(offset)
  }
  if (values.tools && !values.worked)
    throw new Error("Choose an activity with --worked before expanding its tools.")
  if (values.harnesses) {
    if (
      values.harnesses.length !== 1 ||
      values.models ||
      values.opening ||
      !values.worktree ||
      values.tab != null ||
      values.inspector ||
      values.preview ||
      values.follow != null ||
      values.worked != null
    )
      throw new Error("Use --harnesses once on worktree New Chat without other panels.")
    const reply = await open("@harnesses")
    if (!reply?.ok || reply.route !== "@harnesses" || !Array.isArray(reply.harnesses))
      throw new Error("The worktree harnesses are unavailable.")
    frame.harnesses = reply
  }
  await selectModel(values, frame, open)
  if (
    values.tab == null &&
    !values.inspector &&
    !values.preview &&
    values.follow == null &&
    values.worked == null
  )
    return frame
  if (values.worked != null && values.follow != null)
    throw new Error("Choose one activity or file link")
  const tab = selectedTab(values, navigation)
  if (offset != null && tab.kind === "file") throw new Error("Scrolling needs a chat tab.")
  if (values["draft-stdin"] && tab.kind === "file")
    throw new Error("Draft text needs a visible composer.")
  if (values.preview) {
    if (tab.kind !== "file" || !["md", "markdown", "mdx"].includes(tab.format))
      throw new Error("Preview needs an open Markdown file.")
    frame.preview = true
  }
  if (tab.kind === "file" && values.follow != null && !values.preview)
    throw new Error("Open the Markdown preview before following a file link.")
  if (values.inspector && !tab.folder) throw new Error("This tab has no local checkout")
  frame.page = await openTab(tab, open)
  if (values.worked != null) await frameActivity(values, frame, open)
  if (values.follow != null) {
    const links = frame.page.links?.filter((link) => link.href === values.follow)
    const dest = links?.[0]?.tab
    if (!tab.folder || links?.length !== 1 || dest?.kind !== "file" || dest.folder !== tab.folder)
      throw new Error("Choose one local link in this chat.")
    frame.follow = values.follow
    frame.file = await open(dest.id)
    if (!frame.file.ok || frame.file.route !== dest.id || typeof frame.file.document !== "string")
      throw new Error("The linked file is unavailable.")
  }
  if (values.info) await panelDetails(frame, open, tab.folder)
  if (values.inspector) frame.folder = await openFolder(tab.folder, open)
  return frame
}

export async function publishFrame(output, verify, render) {
  await publishFrames([{ output }], verify, (path) => render(path))
}

async function publishFrames(targets, verify, render) {
  const directory = dirname(resolve(targets[0].output))
  const scratch = mkdtempSync(join(directory, ".codevisor-blood-"))
  try {
    const staged = []
    for (const [index, { output, ...display }] of targets.entries()) {
      const path = join(scratch, `frame-${index}.png`)
      await render(path, display, index)
      if (!lstatSync(path).isFile()) throw new Error("Expected a regular PNG file.")
      chmodSync(path, 0o600)
      staged.push({ path, output })
    }
    await publishStaged(staged, verify)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

async function publishStaged(staged, verify) {
  for (const [index, { path, output }] of staged.entries()) {
    try {
      await verify()
      linkSync(path, output)
    } catch (cause) {
      if (!index) throw cause
      const images = index === 1 ? "image" : "images"
      const reason = `Could not save variant ${index}. ${index} ${images} already saved.`
      throw new Error(`${reason} ${cause.message}`, { cause })
    }
  }
}

function renderPlan(values, client) {
  validateFrameOptions(values)
  if (values.settings) return framePlan(values)
  if (values["find-stdin"] || values["go-to-line"]) validateEditorCommand(values)
  if (values.palette || values.rename || values.archive || values.updates) {
    const tabs = process.argv.slice(2).filter((arg) => /^--tab(?:=|$)/.test(arg))
    if (tabs.length > 1) throw new Error("Choose one --tab for this dialog.")
  }
  const unverified = values.worktree && typeof client?.verify !== "function"
  if (unverified) throw new Error("The worktree must be verified before saving.")
  return { ...framePlan(values), open: client.open, verify: client.verify }
}

export async function renderFrame(binary, cwd, values, navigation, client) {
  const { options, targets, open, verify } = renderPlan(values, client)
  const timing = frameTimer(options.timings)
  const { image, ...content } = await frameData(options, navigation, open)
  const mode = image ? "--frame-picture" : "--frame"
  const batch = targets.length > 1

  await publishFrames(targets, verify ?? (() => {}), async (path, display, index) => {
    const frame = { ...content, ...display }
    const label = batch ? `frame ${index + 1}/${targets.length}` : "frame"
    try {
      const input = await frameInput(frame, image, client.metal)
      timing(label + " prepare")
      renderNative(binary, cwd, mode, path, input, frame)
      if (batch) timing(label + " render")
    } catch (cause) {
      if (!index) throw cause
      throw new Error(`Could not render variant ${index}. ${cause.message}`, { cause })
    }
  })
  timing(batch ? "frame publish" : "frame render and save")
}

function frameTimer(enabled) {
  let start = performance.now()
  return (stage) => {
    if (!enabled) return
    const end = performance.now()
    console.error(stage + " %dms", Math.round(end - start))
    start = end
  }
}

async function frameInput(frame, image, metal) {
  const startup = launchPacket(frame, metal) + "\n"
  if (!image) return startup
  const layers = await imagePacket(image, frame.lightbox ? frame : undefined)
  return Buffer.concat([...layers, Buffer.from(startup)])
}

function renderNative(binary, cwd, mode, path, input, frame) {
  const diagnostics = frame.find === undefined ? "inherit" : "ignore"
  const options = {
    cwd,
    timeout: 90000,
    input,
    stdio: ["pipe", diagnostics, diagnostics]
  }
  if (frame.settings) options.env = frameEnvironment()
  const child = spawnSync(binary, [mode, path], options)
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error("Frame rendering failed with status " + child.status)
  const data = readFileSync(path)
  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  const matches = width === frame.width * frame.scale && height === frame.height * frame.scale
  if (!matches) throw new Error("The rendered frame has the wrong scale")
}
