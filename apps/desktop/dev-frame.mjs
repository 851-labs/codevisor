import { isUtf8 } from "node:buffer"
import { spawnSync } from "node:child_process"
import {
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync
} from "node:fs"
import { basename, dirname, extname, join, resolve } from "node:path"
import { isatty } from "node:tty"

import { frameTarget, validateFrameIds } from "./dev-frame-target.mjs"
import {
  frameEnvironment,
  parseFrameArgs,
  settingsOptions,
  settingsTargets,
  validateFlags
} from "./dev-settings.mjs"
import { sameExecutable } from "./dev-stage.mjs"
import { frameVariants } from "./dev-variants.mjs"

const maxChoiceLength = 512
const maxDraftBytes = 16 * 1024
const maxFindBytes = 512
const maxToolResult = 64
const sidebarDockWidth = 720

const frameFlags = {
  ...settingsOptions,
  worktree: { type: "boolean", multiple: true },
  bots: { type: "boolean", multiple: true },
  palette: { type: "boolean", multiple: true },
  rename: { type: "boolean" },
  thread: { type: "string", multiple: true },
  tab: { type: "string", multiple: true },
  "split-with": { type: "string" },
  "new-tab": { type: "string" },
  opening: { type: "boolean", multiple: true },
  attachment: { type: "string", multiple: true },
  lightbox: { type: "boolean", multiple: true },
  models: { type: "boolean", multiple: true },
  parameters: { type: "boolean" },
  projects: { type: "boolean" },
  project: { type: "string" },
  locations: { type: "boolean" },
  harness: { type: "string", multiple: true },
  model: { type: "string", multiple: true },
  effort: { type: "string", multiple: true },
  "draft-stdin": { type: "boolean", multiple: true },
  "find-stdin": { type: "boolean" },
  "go-to-line": { type: "boolean" },
  preview: { type: "boolean" },
  worked: { type: "string" },
  tools: { type: "boolean" },
  "tool-result": { type: "string" },
  "above-bottom": { type: "string" },
  "hide-sidebar": { type: "boolean" },
  "sidebar-drawer": { type: "boolean", multiple: true },
  inspector: { type: "boolean" },
  info: { type: "boolean", multiple: true },
  layout: { type: "string" }
}

export function frameOptions(args, server) {
  const { values, tokens } = parseFrameArgs({ args, options: frameFlags })
  if (values.settings) return settingsFrame(values)
  const placement = values["new-tab"]
  if (placement !== undefined) {
    validateSingleTab(values, tokens, "--new-tab", newTabFlags)
    if (!["tab", "right", "below"].includes(placement))
      throw new Error("Choose --new-tab tab, right or below.")
  }

  let record = server
  if (values.worktree && typeof server === "function") record = server()
  if (!values.worktree || !record) {
    throw new Error("Rendering needs --worktree and this checkout's running bun run dev.")
  }
  return worktreeFrame(values, tokens, record)
}

function worktreeFrame(flags, tokens, record) {
  const { tab: tabs, models, "find-stdin": find, "new-tab": newTab } = flags
  const values = { ...flags, tab: tabs?.at(-1) }
  const split = flags["split-with"]
  if (split !== undefined) validateSingleTab(flags, tokens, "--split-with", splitFlags)
  if (find) validateSingleTab(flags, tokens, "--find-stdin", findFlags)
  const line = flags["go-to-line"]
  if (line) validateSingleTab(flags, tokens, "--go-to-line", lineFlags)
  validateNewChatFlags(flags, tokens)
  if (tabs?.some((tab) => tab.startsWith("archive:"))) {
    validateSingleTab(flags, tokens, "--tab archive:<pane UUID>", archiveFlags)
  }
  if (flags.rename) validateSingleTab(flags, tokens, "--rename", renameFlags)
  const toolResult = toolResultPosition(flags, tokens)
  const palette = paletteRequested(flags)
  const bots = botsRequested(flags)
  const thread = botThread(flags)
  const port = worktreePort(record.origin)
  const sidebarDrawer = sidebarDrawerRequested(values)
  const info = infoRequested(flags)
  if (models && models.length !== 1) throw new Error("Use --models once.")
  if (models && tabs) throw new Error("--models requires New Chat and cannot be used with --tab.")
  const launch = newChatChoice(values)
  const target = frameTarget(values.tab, split)
  const { file } = target
  const draft = values["draft-stdin"]
  const attachment = draftImage(values, tabs)
  if (
    values.opening &&
    (values.opening.length !== 1 || models || (!draft && !attachment) || !launch || tabs)
  )
    throw new Error(
      "Use --opening once with --harness, --model and a draft or attachment in New Chat."
    )
  if (draft && draft.length !== 1) throw new Error("Use --draft-stdin once.")
  if (draft && tabs?.length > 1) throw new Error("Choose one --tab for --draft-stdin.")
  if (draft && (file !== undefined || values.preview)) {
    throw new Error("--draft-stdin requires New Chat or a chat tab.")
  }
  validateFrameIds(target, thread, values.project, values.worked)
  if (values.inspector && !values.tab) throw new Error("--inspector needs --tab.")
  if (values.preview && !file) throw new Error("Preview needs a Markdown file tab.")
  if (line && !file) throw new Error("--go-to-line requires a file tab.")
  if ((!values.tab || file) && (values.worked || values["above-bottom"] !== undefined)) {
    throw new Error("Chat reading controls need a chat tab.")
  }
  if (values.tools && !values.worked) throw new Error("--tools needs --worked.")
  const offset = values["above-bottom"] ?? "0"
  if (!/^\d{1,4}$/.test(offset) || Number(offset) > 4096) {
    throw new Error("Choose --above-bottom between 0 and 4096 points.")
  }
  const size = /^(\d{3,4})x(\d{3,4})$/.exec(values.size ?? "1280x820")
  const width = Number(size?.[1])
  const height = Number(size?.[2])
  if (!size || width < 420 || height < 320 || width > 2560 || height > 1600) {
    throw new Error("Choose --size between 420x320 and 2560x1600.")
  }
  if (sidebarDrawer && width >= sidebarDockWidth) {
    throw new Error(`--sidebar-drawer requires a width below ${sidebarDockWidth} logical points.`)
  }
  if (!/^[12]$/.test(values.scale)) throw new Error("Choose --scale 1 or 2.")
  const output = resolve(values.output ?? "")
  if (extname(output) !== ".png" || existsSync(output))
    throw new Error("Choose a new --output PNG.")
  if (!lstatSync(dirname(output)).isDirectory())
    throw new Error("Choose an existing output directory.")

  const { pid, bootId } = record
  const options = {
    build: !values["no-build"],
    ...(draft ? { draftStdin: true } : {}),
    ...(find ? { findStdin: true } : {}),
    layout: values.layout == null ? undefined : resolve(values.layout),
    spec: {
      port,
      pid,
      bootId,
      ...(bots ? { bots } : {}),
      ...(palette ? { palette } : {}),
      ...(values.rename ? { rename: true } : {}),
      ...(line ? { goToLine: true } : {}),
      ...(thread ? { thread } : {}),
      ...target,
      ...(newTab ? { newTab } : {}),
      ...(values.opening ? { opening: true } : {}),
      ...(attachment ? { attachment } : {}),
      ...(values.lightbox ? { lightbox: true } : {}),
      ...(models ? { models: true } : {}),
      ...(values.parameters ? { parameters: true } : {}),
      ...(values.projects ? { projects: true } : {}),
      ...(values.project ? { project: values.project } : {}),
      ...(values.locations ? { locations: true } : {}),
      ...(launch ? { launch } : {}),
      ...(values.preview ? { preview: true } : {}),
      worked: values.worked,
      tools: !!values.tools,
      ...(toolResult === undefined ? {} : { toolResult }),
      aboveBottom: Number(offset),
      sidebar: !values["hide-sidebar"],
      ...(sidebarDrawer ? { sidebarDrawer } : {}),
      inspector: !!values.inspector,
      ...(info ? { info } : {}),
      dark: !!values.dark,
      ...(values.timings ? { timings: true } : {}),
      width,
      height,
      scale: Number(values.scale),
      output
    }
  }

  const variants = frameVariants(values.variant, options.spec)
  if (variants.length) options.spec.variants = variants
  return options
}

function settingsFrame(values) {
  const [base, ...variants] = settingsTargets(values)
  return {
    build: !values["no-build"],
    spec: {
      settings: true,
      port: 0,
      pid: 0,
      bootId: "",
      sidebar: false,
      inspector: false,
      tools: false,
      aboveBottom: 0,
      ...base,
      ...(values.timings ? { timings: true } : {}),
      ...(variants.length ? { variants } : {})
    }
  }
}

function worktreePort(origin) {
  if (typeof origin !== "string") throw new Error("Invalid worktree origin.")
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(origin)
  if (!match || Number(match[1]) > 65535 || new URL(origin).origin !== origin)
    throw new Error("Invalid worktree origin.")
  return Number(match[1])
}

const displayFlags = [
  "worktree",
  "size",
  "hide-sidebar",
  "scale",
  "variant",
  "dark",
  "timings",
  "output",
  "no-build"
]

const overlayFlags = [...displayFlags, "tab"]
const choiceFlags = ["harness", "model", "effort"]
const newChatFlags = [...displayFlags, "project", "draft-stdin", ...choiceFlags]
const selectedProjectFlags = new Set([...newChatFlags, "models"])
const parameterPickerFlags = new Set([...newChatFlags, "parameters"])
const projectPickerFlags = new Set([...newChatFlags, "projects"])
const locationPickerFlags = new Set([...newChatFlags, "locations"])
const archiveFlags = new Set(overlayFlags)
const layoutFlags = [...overlayFlags, "inspector"]
const splitFlags = new Set([...layoutFlags, "split-with"])
const newTabFlags = new Set([...layoutFlags, "new-tab"])
const findFlags = new Set([...overlayFlags, "find-stdin"])
const lineFlags = new Set([...overlayFlags, "go-to-line"])
const renameFlags = new Set([...overlayFlags, "rename"])
const paletteFlags = new Set([...overlayFlags, "palette", "bots", ...choiceFlags])
const toolResultFlags = new Set([
  ...overlayFlags,
  "worked",
  "tools",
  "tool-result",
  "above-bottom",
  "draft-stdin",
  "inspector",
  "info",
  "sidebar-drawer",
  "layout"
])

function toolResultPosition(flags, tokens) {
  const position = flags["tool-result"]
  if (position === undefined) return undefined
  validateSingleTab(flags, tokens, "--tool-result", toolResultFlags)

  const grouped = flags.worked && flags.tools
  if (!grouped) throw new Error("--tool-result requires --worked and --tools.")
  if (!/^[1-9]\d?$/.test(position) || Number(position) > maxToolResult) {
    throw new Error(`Choose --tool-result between 1 and ${maxToolResult}.`)
  }
  return Number(position)
}

function validateNewChatFlags(flags, tokens) {
  if (flags.parameters) {
    validateFlags(tokens, "--parameters", parameterPickerFlags)
  } else if (flags.locations) {
    if (flags.project === undefined) throw new Error("--locations requires --project.")
    validateFlags(tokens, "--locations", locationPickerFlags)
  } else if (flags.projects) {
    validateFlags(tokens, "--projects", projectPickerFlags)
  } else if (flags.project !== undefined) {
    validateFlags(tokens, "--project", selectedProjectFlags)
  }
}

function validateSingleTab(flags, tokens, mode, allowed) {
  if (flags.tab?.length !== 1) throw new Error(`${mode} requires one --tab.`)
  validateFlags(tokens, mode, allowed)
}

function paletteRequested(flags) {
  if (!flags.palette) return false
  if (flags.palette.length !== 1) throw new Error("Use --palette once.")
  if (flags.worktree.length !== 1) throw new Error("Use --worktree once with --palette.")
  if (flags.tab?.length > 1) throw new Error("Choose one --tab for --palette.")
  for (const flag of Object.keys(flags)) {
    if (!paletteFlags.has(flag)) throw new Error(`--palette cannot be used with --${flag}.`)
  }
  return true
}

function botsRequested(flags) {
  if (!flags.bots) return false
  if (flags.bots.length !== 1) throw new Error("Use --bots once.")
  for (const flag of [
    "tab",
    "opening",
    "lightbox",
    "models",
    "harness",
    "model",
    "effort",
    "preview",
    "worked",
    "tools",
    "above-bottom",
    "inspector"
  ]) {
    if (flags[flag] !== undefined) throw new Error(`--bots cannot be used with --${flag}.`)
  }
  for (const flag of ["draft-stdin", "attachment"]) {
    if (!flags[flag]) continue
    if (flags.thread) throw new Error(`--thread cannot be used with --${flag}.`)
    if (flags.worktree.length !== 1) throw new Error(`Use --worktree once with --bots --${flag}.`)
  }
  return true
}

function botThread({ thread, worktree, bots }) {
  if (!thread) return undefined
  if (thread.length !== 1) throw new Error("Use --thread once.")
  if (!bots) throw new Error("--thread requires --worktree --bots.")
  if (worktree.length !== 1) throw new Error("Use --worktree once with --thread.")
  return thread[0]
}

function infoRequested({ info, worktree, tab, bots, inspector }) {
  if (!info) return false
  if (info.length !== 1) throw new Error("Use --info once.")
  if (worktree.length !== 1) throw new Error("Use --worktree once with --info.")
  if (inspector) throw new Error("--info cannot be used with --inspector.")
  const hasTarget = bots !== undefined || tab?.length === 1
  if (!hasTarget) throw new Error("--info requires one --tab or --bots.")
  return true
}

function sidebarDrawerRequested(values) {
  const drawer = values["sidebar-drawer"]
  if (!drawer) return false
  if (drawer.length !== 1) throw new Error("Use --sidebar-drawer once.")
  for (const flag of ["hide-sidebar", "inspector", "info", "models", "lightbox"]) {
    if (values[flag]) throw new Error(`--sidebar-drawer cannot be used with --${flag}.`)
  }
  return true
}

function draftImage(values, tabs) {
  if (values.lightbox && (values.lightbox.length !== 1 || !values.opening || !values.attachment))
    throw new Error("Use --lightbox once with --opening and --attachment.")
  if (!values.attachment) return undefined
  if (values.attachment.length !== 1 || tabs)
    throw new Error("Use --attachment once in New Chat or Bots.")
  const path = resolve(values.attachment[0])
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!/\.(png|jpe?g)$/i.test(path) || !stat?.isFile() || !stat.size || stat.size > 8 * 1024 * 1024)
    throw new Error("Choose a local PNG or JPEG up to 8 MiB.")
  return path
}

export function frameInput({ spec, draftStdin, findStdin }, dimensions, stdin) {
  const request = { ...spec, dimensions }
  if (draftStdin) request.draft = readText(stdin, "--draft-stdin", maxDraftBytes)
  if (findStdin) request.find = readFind(stdin)
  return JSON.stringify(request)
}

export function renderFrame(args, server, cwd, binary, compile) {
  if (!["darwin", "linux"].includes(process.platform))
    throw new Error("Frames need macOS or Linux.")
  const options = frameOptions(args, server)
  const { build, spec, layout = join(cwd, "dimensions.json") } = options
  const info = lstatSync(layout)
  if (!info.isFile() || info.size > 4096) throw new Error("Expected a small layout JSON file.")
  const dimensions = JSON.parse(readFileSync(layout, "utf8"))
  const input = frameInput(options, dimensions, 0)
  const renderer = frameBinary(binary, build ? compile : undefined)
  const env = frameEnvironment()
  if (!spec.settings)
    env.CODEVISOR_DESKTOP_WORKTREE = basename(resolve(cwd, "../..")) || "Development"
  const result = spawnSync(renderer, ["--render-frame"], {
    cwd,
    env,
    input,
    stdio: ["pipe", spec.variants ? "ignore" : "inherit", "inherit"],
    timeout: 90000
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const view = spec.settings ? "settings" : "worktree"
    throw new Error(`Could not render the ${view} frame.`)
  }
  console.log(spec.output)
  for (const { output } of spec.variants ?? []) console.log(output)
}

export function frameBinary(binary, compile) {
  if (!["darwin", "linux"].includes(process.platform))
    throw new Error("The shared frame build needs macOS or Linux.")
  const renderer = binary + "-frame"
  if (compile) {
    compile()
    const current = lstatSync(binary, { bigint: true })
    if (!current.isFile()) throw new Error("Expected a regular desktop executable.")
    const previous = lstatSync(renderer, { bigint: true, throwIfNoEntry: false })
    if (previous?.isFile()) {
      if (current.dev === previous.dev && current.ino === previous.ino) return renderer
      if (process.platform === "darwin" && sameExecutable(binary, renderer)) return renderer
    }
    const pending = renderer + "-" + process.pid
    if (process.platform === "darwin") {
      copyFileSync(binary, pending, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
    } else linkSync(binary, pending)
    try {
      renameSync(pending, renderer)
    } finally {
      rmSync(pending, { force: true })
    }
  }
  if (!lstatSync(renderer, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Run frame or run-ui without --no-build to prepare the renderer.")
  }
  return renderer
}

function readFind(stdin) {
  const query = readText(stdin, "--find-stdin", maxFindBytes)
  const invalid = !query.trim() || /[\p{Cc}\u2028\u2029]/u.test(query)
  if (invalid) throw new Error("--find-stdin requires a nonblank single line without controls.")
  return query
}

function readText(stdin, flag, maxBytes) {
  if (isatty(stdin)) throw new Error(`Pipe or redirect UTF-8 text into ${flag}.`)

  const buffer = Buffer.alloc(maxBytes + 1)
  let size = 0
  while (size < buffer.length) {
    const count = readSync(stdin, buffer, size, buffer.length - size, null)
    if (count === 0) break
    size += count
  }

  const invalidSize = size === 0 || size > maxBytes
  if (invalidSize) throw new Error(`Expected 1 to ${maxBytes} bytes on ${flag}.`)

  const bytes = buffer.subarray(0, size)
  const invalidText = !isUtf8(bytes) || bytes.includes(0)
  if (invalidText) throw new Error(`${flag} requires valid UTF-8 text without NUL.`)
  return bytes.toString("utf8")
}

function newChatChoice({ tab, harness, model, effort, parameters }) {
  const requested = harness || model || effort || parameters
  if (!requested) return undefined
  if (tab !== undefined) throw new Error("New Chat model options cannot be used with --tab.")
  const paired = harness && model
  if (!paired) {
    const target = parameters ? "--parameters" : "New Chat"
    throw new Error(`For ${target}, use --harness <id> --model <id> [--effort <id>].`)
  }
  const choice = { harness: choiceId("harness", harness), model: choiceId("model", model) }
  if (effort) choice.effort = choiceId("effort", effort)
  return choice
}

function choiceId(option, ids) {
  const [id] = ids
  const valid = ids.length === 1 && id.length > 0 && id.length <= maxChoiceLength
  if (!valid || /[\p{White_Space}\p{Cc}]/u.test(id)) {
    throw new Error(
      `Expected one nonempty ID of up to ${maxChoiceLength} characters without whitespace for --${option}.`
    )
  }
  return id
}
