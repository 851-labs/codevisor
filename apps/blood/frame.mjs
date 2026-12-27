import { spawnSync } from "node:child_process"
import { chmodSync, linkSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { openTab, selectedTab } from "./launch-tab.mjs"
import { imagePacket } from "./picture-wire.mjs"
import { validId } from "./records.mjs"
import { Selections } from "./staging.mjs"
import { launchPacket } from "./typography.mjs"

export const frameOptions = {
  worktree: { type: "boolean", multiple: true },
  dark: { type: "boolean" },
  tab: { type: "string" },
  timings: { type: "boolean" },
  harness: { type: "string" },
  model: { type: "string" },
  models: { type: "boolean" },
  palette: { type: "boolean", multiple: true },
  rename: { type: "boolean", multiple: true },
  archive: { type: "boolean", multiple: true },
  bots: { type: "boolean", multiple: true },
  thread: { type: "string", multiple: true },
  harnesses: { type: "boolean", multiple: true },
  opening: { type: "boolean", multiple: true },
  lightbox: { type: "boolean", multiple: true },
  attachment: { type: "string", multiple: true },
  effort: { type: "string" },
  "draft-stdin": { type: "boolean" },
  preview: { type: "boolean" },
  follow: { type: "string" },
  worked: { type: "string" },
  "above-bottom": { type: "string" },
  tools: { type: "boolean" },
  size: { type: "string", default: "1280x820" },
  scale: { type: "string", default: "1" },
  "hide-sidebar": { type: "boolean" },
  "sidebar-drawer": { type: "boolean", multiple: true },
  inspector: { type: "boolean" },
  info: { type: "boolean", multiple: true },
  output: { type: "string" }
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

export async function selectModel(values, frame, open) {
  const preset =
    values.harness !== undefined || values.model !== undefined || values.effort !== undefined
  if (preset || values.models) {
    if (
      !values.worktree ||
      values.tab != null ||
      values.inspector ||
      values.preview ||
      values.worked != null ||
      values.follow != null ||
      (preset &&
        (!validId(values.harness) ||
          !values.model?.trim() ||
          values.model.length > 256 ||
          /\p{Cc}/u.test(values.model)))
    )
      throw new Error("Choose a harness and model together on worktree New Chat.")
    const end = performance.now() + 48000
    let reply = await open("@models")
    while (reply?.waiting && performance.now() < end) {
      await delay(100)
      reply = await open("@models")
    }
    const catalog = reply?.catalog
    if (!reply?.ok || reply.waiting || reply.route !== "@models" || !Array.isArray(catalog))
      throw new Error("Model discovery failed.")
    if (values.models) {
      if (!catalog.some((provider) => provider.models?.length > 0))
        throw new Error("No worktree models available.")
      frame.models = true
    }
    frame.navigation = { ...frame.navigation, catalog }
    if (!preset) return
    const matches = catalog.filter((p) => p.id === values.harness)
    if (matches.length !== 1 || matches[0].models.filter((m) => m.id === values.model).length !== 1)
      throw new Error("Choose an available worktree model.")
    if (values.effort !== undefined) {
      if (
        !values.effort.trim() ||
        matches[0].efforts.filter((e) => e.id === values.effort).length !== 1
      )
        throw new Error("Choose an available reasoning level.")
      frame.effort = values.effort
    }
    frame.harness = values.harness
    frame.model = values.model
  }
}

const sharedFlags = ["worktree", "dark", "size", "scale", "hide-sidebar", "timings", "output"]
const paletteFlags = new Set([
  ...sharedFlags,
  "no-build",
  "palette",
  "bots",
  "tab",
  "harness",
  "model",
  "effort"
])

function singleFlag(value) {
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

async function botFrame(values, frame, open) {
  const allowed = new Set([
    ...sharedFlags,
    "bots",
    "palette",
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
  const { checkout, machine, symbol, harnesses, artwork, branch_art, workspaces } = frame.navigation
  frame.navigation = { checkout, machine, symbol, harnesses, artwork, branch_art, bot_access: true }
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

async function panelDetails(frame, open, root) {
  if (!root) throw new Error("This tab has no local checkout")
  const route = "info:" + root
  const reply = await open(route)
  if (!reply?.ok || reply.route !== route || !reply.details?.project)
    throw new Error("The workspace details are unavailable.")
  frame.info = reply
}

export async function frameData(values, navigation, open, input = process.stdin) {
  const [w, h] = values.size.split("x").map(Number)
  if (values.size !== w + "x" + h || !Number.isInteger(w) || !Number.isInteger(h))
    throw new Error("Use a window size such as 1280x820")
  if (w < 420 || w > 2560 || h < 320 || h > 1600 || !["1", "2"].includes(values.scale))
    throw new Error("Use 420x320 to 2560x1600 points at scale 1 or 2")
  const frame = {
    navigation,
    dark: !!values.dark,
    width: w,
    height: h,
    scale: Number(values.scale),
    sidebar: !values["hide-sidebar"]
  }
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
  }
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
      w >= 720 ||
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
    frame.draft = await readDraft(input)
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
  if (values.worked != null) {
    const hits = frame.page.lines?.filter(
      (line) => !line.user && line.detail?.split(":")[2] === values.worked
    )
    if (hits?.length !== 1) throw new Error("Choose an assistant turn in the selected chat.")
    frame.activity = await open(hits[0].detail)
    if (!frame.activity.ok || frame.activity.route !== hits[0].detail)
      throw new Error("The requested activity is unavailable.")
    if (values.tools) {
      if (!frame.activity.steps?.some((step) => step.labels?.length))
        throw new Error("This activity has no grouped tools.")
      frame.tools = true
    }
  }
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
  if (values.inspector) {
    frame.folder = await open(tab.folder)
    if (!frame.folder.ok || frame.folder.route !== tab.folder)
      throw new Error("The checkout is unavailable")
  }
  return frame
}

export async function publishFrame(output, verify, render) {
  const scratch = mkdtempSync(join(dirname(resolve(output)), ".codevisor-blood-"))
  try {
    const path = join(scratch, "frame.png")
    render(path)
    if (!lstatSync(path).isFile()) throw new Error("Expected a regular PNG file.")
    chmodSync(path, 0o600)
    await verify()
    linkSync(path, output)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export async function renderFrame(binary, cwd, values, navigation, { open, metal, verify }) {
  if (values.palette || values.rename || values.archive) {
    const tabs = process.argv.slice(2).filter((arg) => /^--tab(?:=|$)/.test(arg))
    if (tabs.length > 1) throw new Error("Choose one --tab for this dialog.")
  }
  if (values.worktree && !verify) throw new Error("The worktree must be verified before saving.")
  if (!values.output?.endsWith(".png") || lstatSync(values.output, { throwIfNoEntry: false }))
    throw new Error("Specify a new PNG file with --output")
  const start = performance.now()
  const { image, ...frame } = await frameData(values, navigation, open)
  const startup = launchPacket(frame, metal) + "\n"
  let input = startup
  if (image) input = Buffer.concat([...(await imagePacket(image, frame)), Buffer.from(startup)])
  const ready = performance.now()
  if (values.timings) console.error("frame prepare %dms", Math.round(ready - start))
  await publishFrame(values.output, verify ?? (() => {}), (path) => {
    const child = spawnSync(binary, [image ? "--frame-picture" : "--frame", path], {
      cwd,
      timeout: 90000,
      input,
      stdio: ["pipe", "inherit", "inherit"]
    })
    if (child.error) throw child.error
    if (child.status !== 0) throw new Error("Frame rendering failed with status " + child.status)
    const data = readFileSync(path)
    if (
      data.readUInt32BE(16) !== frame.width * frame.scale ||
      data.readUInt32BE(20) !== frame.height * frame.scale
    )
      throw new Error("The rendered frame has the wrong scale")
  })
  if (values.timings)
    console.error("frame render and save %dms", Math.round(performance.now() - ready))
}
