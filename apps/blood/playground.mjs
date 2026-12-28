import childProcess from "node:child_process"
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync
} from "node:fs"
import { basename, dirname, extname, join, resolve } from "node:path"

import { frameEnvironment } from "../desktop/dev-settings.mjs"
import { launchPacket } from "./typography.mjs"

export const playgroundOptions = {
  dev: { type: "boolean" },
  "no-build": { type: "boolean" },
  dark: { type: "boolean" },
  light: { type: "boolean" },
  section: { type: "string" },
  size: { type: "string" },
  scale: { type: "string" },
  output: { type: "string" }
}

const sections = ["marks", "controls", "materials", "type", "composer", "motion"]
const pngHeader = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex")
const renderTimeout = 90000

export function playgroundPlan(values, args) {
  checkDuplicates(args)
  const section = values.section ?? "marks"
  if (!sections.includes(section)) throw new Error("Choose --section " + sections.join(", ") + ".")
  if (values.dark && values.light) throw new Error("Choose either --light or --dark.")
  if (values.scale !== undefined && values.output === undefined)
    throw new Error("Use --scale only with --output.")
  const scale = values.scale ?? "1"
  if (!["1", "2"].includes(scale)) throw new Error("Choose --scale 1 or 2.")

  const display = { section, ...windowSize(values.size), scale: Number(scale) }
  if (values.dark || values.light || values.output !== undefined) display.dark = !!values.dark
  if (values.output === undefined) return { display }
  return { display, ...destination(values.output) }
}

export async function runPlayground(binary, cwd, { display, output, verify }, metal) {
  const input = launchPacket(display, metal) + "\n"
  const options = { cwd, input, env: frameEnvironment(), stdio: ["pipe", "inherit", "inherit"] }
  if (!output) return launch(binary, ["--playground"], options)

  const { publishFrame } = await import("./frame.mjs")
  verify()
  await publishFrame(output, verify, (path) => {
    launch(binary, ["--playground", path], { ...options, timeout: renderTimeout })
    verifyImage(path, display)
  })
}

function checkDuplicates(args) {
  const seen = new Set()
  for (const arg of args) {
    if (!arg.startsWith("--")) continue
    const [flag] = arg.split("=", 1)
    if (seen.has(flag)) throw new Error(`Use ${flag} once.`)
    seen.add(flag)
  }
}

function windowSize(size = "1120x760") {
  const match = /^([1-9]\d{2,3})x([1-9]\d{2,3})$/.exec(size)
  const width = Number(match?.[1])
  const height = Number(match?.[2])
  const validWidth = width >= 480 && width <= 2560
  const validHeight = height >= 400 && height <= 1600
  if (!validWidth || !validHeight) throw new Error("Choose --size between 480x400 and 2560x1600.")
  return { width, height }
}

function destination(path) {
  if (!path.endsWith(".png") || extname(path) !== ".png" || /\p{Cc}/u.test(path))
    throw new Error("Choose a new --output PNG.")
  const parent = dirname(resolve(path))
  const original = lstatSync(parent, { bigint: true, throwIfNoEntry: false })
  if (!original?.isDirectory()) throw new Error("Choose an existing --output directory.")
  const directory = realpathSync.native(parent)
  const output = join(directory, basename(path))

  function verify() {
    const current = lstatSync(directory, { bigint: true })
    if (
      original.dev !== current.dev ||
      original.ino !== current.ino ||
      realpathSync.native(dirname(path)) !== directory
    )
      throw new Error("Playground output directory changed.")
    if (lstatSync(output, { throwIfNoEntry: false })) throw new Error("Choose a new --output PNG.")
  }
  verify()
  return { output, verify }
}

function launch(binary, args, options) {
  const child = childProcess.spawnSync(binary, args, options)
  if (child.error) throw child.error
  if (child.status !== 0)
    throw new Error("Playground failed with " + (child.signal ?? child.status))
}

function verifyImage(path, { width, height, scale }) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Expected a private playground PNG.")
    const header = Buffer.alloc(24)
    const count = readSync(file, header)
    if (count !== header.length || !header.subarray(0, 16).equals(pngHeader))
      throw new Error("Expected a playground PNG.")
    if (header.readUInt32BE(16) !== width * scale || header.readUInt32BE(20) !== height * scale)
      throw new Error("The playground PNG has the wrong dimensions.")
  } finally {
    closeSync(file)
  }
}
