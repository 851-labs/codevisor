import { lstatSync } from "node:fs"
import { dirname, extname, resolve } from "node:path"
import { parseArgs } from "node:util"

import { hoverHelp } from "./dev-frame-hover.mjs"
import { frameVariants } from "./dev-variants.mjs"

export const settingsOptions = {
  settings: { type: "boolean", multiple: true },
  section: { type: "string" },
  "no-build": { type: "boolean" },
  size: { type: "string" },
  dark: { type: "boolean" },
  variant: { type: "string", multiple: true },
  hover: { type: "string", multiple: true },
  scale: { type: "string", default: "1" },
  timings: { type: "boolean" },
  output: { type: "string" }
}

const defaultSize = "900x612"
const minWidth = 780
const minHeight = 560
const maxWidth = 2560
const maxHeight = 1600
const settingsFlags = new Set(Object.keys(settingsOptions))

export function parseFrameArgs({ args, options }) {
  const parsed = frameFlags(args, options)
  if (parsed.values.dev) {
    const capture = parsed.tokens.filter(({ name }) => name !== "dev")
    if (parsed.tokens.length - capture.length > 1) throw new Error("Use --dev once.")
    parsed.tokens = capture
  }
  if (parsed.values.settings) validateFlags(parsed.tokens, "--settings", settingsFlags)
  if (parsed.values.section !== undefined && !parsed.values.settings)
    throw new Error("Use --section with --settings.")
  return parsed
}

export function validateFlags(tokens, mode, allowed) {
  const seen = new Set()
  for (const { kind, name } of tokens) {
    if (kind !== "option") continue
    if (!allowed.has(name)) throw new Error(`${mode} cannot be used with --${name}.`)
    if (name === "variant") continue
    if (seen.has(name)) throw new Error(`Use --${name} once.`)
    seen.add(name)
  }
}

export function frameEnvironment() {
  const { PATH, HOME, TMPDIR, LANG } = process.env
  return { PATH, HOME, TMPDIR, LANG }
}

export function settingsDisplay(values) {
  validateSettings(values)
  const size = /^([1-9]\d{2,3})x([1-9]\d{2,3})$/.exec(values.size ?? defaultSize)
  const width = Number(size?.[1])
  const height = Number(size?.[2])
  validateSize({ width, height }, "--size")

  const scale = values.scale ?? "1"
  if (!["1", "2"].includes(scale)) throw new Error("Choose --scale 1 or 2.")
  const display = { width, height, scale: Number(scale), dark: !!values.dark }
  if (values.section === undefined) return display
  if (!["general", "shortcuts"].includes(values.section))
    throw new Error("Choose --section general or shortcuts.")
  return { ...display, section: values.section }
}

export function settingsTargets(values) {
  const display = settingsDisplay(values)
  const base = { ...display, output: freshOutput(values.output) }
  const variants = frameVariants(values.variant, base)
  for (const variant of variants) validateSize(variant, "--variant")
  return [base, ...variants]
}

export function settingsFrame(values) {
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

function frameFlags(args, options) {
  const config = { args, options, tokens: true }
  const find = args.some((arg) => arg.startsWith("--find"))
  const draft = args.some((arg) => arg.startsWith("--draft"))
  const settings = args.some((arg) => /^--settings(?:=|$)/.test(arg))
  const privateInput = find || draft || settings
  let hover = false
  try {
    return parseArgs(config)
  } catch (error) {
    hover =
      error.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" &&
      error.message.startsWith("Option '--hover")
    if (!hover && !privateInput) throw error
  }
  if (hover) throw new Error(hoverHelp)
  if (find) throw new Error("Invalid frame arguments. Pass the query only through --find-stdin.")
  if (draft) throw new Error("Invalid frame arguments. Pass draft text only through --draft-stdin.")
  if (args.some((arg) => /^--layout(?:=|$)/.test(arg)))
    throw new Error("--settings cannot be used with --layout.")
  throw new Error("Invalid --settings frame arguments. Use --section, display flags and --output.")
}

function validateSettings(values) {
  const { settings } = values
  const single = Array.isArray(settings) && settings.length === 1 && settings[0] === true
  if (settings !== true && !single) throw new Error("Use --settings once.")
  const conflict = Object.keys(values).find(
    (name) => !settingsFlags.has(name) && values[name] != null
  )
  if (conflict) throw new Error(`--settings cannot be used with --${conflict}.`)
}

function validateSize({ width, height }, flag) {
  const validWidth = width >= minWidth && width <= maxWidth
  const validHeight = height >= minHeight && height <= maxHeight
  if (validWidth && validHeight) return
  throw new Error(
    `Choose ${flag} between ${minWidth}x${minHeight} and ${maxWidth}x${maxHeight} for --settings.`
  )
}

function freshOutput(path) {
  const output = resolve(path ?? "")
  if (extname(output) !== ".png" || lstatSync(output, { throwIfNoEntry: false }))
    throw new Error("Choose a new --output PNG.")
  if (!lstatSync(dirname(output), { throwIfNoEntry: false })?.isDirectory())
    throw new Error("Choose an existing output directory.")
  return output
}
