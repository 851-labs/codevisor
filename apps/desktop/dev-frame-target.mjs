import { validateFlags } from "./dev-settings.mjs"

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const tabModes = { "new-tab": "newTab", "side-chat": "sideChat" }
const layoutModes = ["open-image", ...Object.keys(tabModes), "split-with", "float-with"]
const maxBasenameBytes = 255
const forbiddenImageCharacters =
  /[/\\:\p{Cc}\p{Cs}\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u

export function frameTarget(flags, tokens, layoutFlags) {
  const primary = parseTab(flags.tab?.at(-1))
  const mode = layoutModes.find((name) => flags[name] !== undefined)
  if (!mode) return primary

  validateSingleTab(flags, tokens, `--${mode}`, new Set([...layoutFlags, mode]))
  if (primary.archive !== undefined)
    throw new Error(`--tab archive:<pane UUID> cannot be used with --${mode}.`)

  const value = flags[mode]
  if (mode === "open-image") return imageTarget(flags, primary, value)
  const field = tabModes[mode]
  if (field) {
    if (!["tab", "right", "below"].includes(value))
      throw new Error(`Choose --${mode} tab, right or below.`)
    validateFrameIds(primary)
    return { ...primary, [field]: value }
  }

  const file = secondaryFile(mode, value, primary.file ?? primary.tab)
  if (mode === "float-with") return { ...primary, floatWith: file }
  return { ...primary, splitWith: file }
}

export function validateFrameIds(target, thread, project, worked) {
  const tab = target.archive ?? target.file ?? target.tab
  const ids = { tab, thread, project, worked }
  for (const [option, id] of Object.entries(ids)) {
    if (id !== undefined && !uuid.test(id)) throw new Error(`Expected a UUID for --${option}.`)
  }
}

export function validateSingleTab(flags, tokens, mode, allowed) {
  if (flags.tab?.length !== 1) throw new Error(`${mode} requires one --tab.`)
  validateFlags(tokens, mode, allowed)
}

function parseTab(tab) {
  if (tab?.startsWith("archive:")) return { archive: tab.slice("archive:".length) }
  if (tab?.startsWith("file:")) return { file: tab.slice("file:".length) }
  return { tab }
}

function imageTarget(flags, primary, name) {
  if (!flags.worktree || primary.file === undefined)
    throw new Error("--open-image requires --worktree and --tab file:<pane UUID>.")
  validateFrameIds(primary)

  const visible = !name.startsWith(".") && name.trim() === name
  const basename =
    !forbiddenImageCharacters.test(name) && Buffer.byteLength(name) <= maxBasenameBytes
  if (!visible || !basename || !/\.(png|jpe?g|webp)$/i.test(name))
    throw new Error(
      "--open-image needs one visible PNG, JPG, JPEG or WebP basename up to 255 bytes."
    )
  return { ...primary, openImage: name }
}

function secondaryFile(mode, value, primary) {
  const { file } = parseTab(value)
  if (file === undefined) throw new Error(`Use --${mode} file:<pane UUID>.`)
  if (!uuid.test(file)) throw new Error(`Expected a UUID for --${mode}.`)
  if (primary.toLowerCase() === file.toLowerCase())
    throw new Error(`Choose distinct IDs for --tab and --${mode}.`)
  return file
}
