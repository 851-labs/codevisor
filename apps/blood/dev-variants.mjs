import { lstatSync } from "node:fs"
import { join, parse, resolve } from "node:path"

const maxVariants = 7
const maxPixels = 64 * 1024 * 1024
const minWidth = 420
const minHeight = 320
const maxWidth = 2560
const maxHeight = 1600
const sidebarDockWidth = 720
const variantPattern = /^([1-9]\d{2,3})x([1-9]\d{2,3})(?:@([12])x)?(?::(light|dark))?$/

export function frameVariants(values, base) {
  if (values === undefined) return []
  const validCount = Array.isArray(values) && values.length > 0 && values.length <= maxVariants
  if (!validCount) throw new Error(`Use --variant between 1 and ${maxVariants} times.`)

  const variants = Array.from(values, (value) => parseVariant(value, base))
  validateFrames([base, ...variants], base.sidebarDrawer)

  const { dir, name } = baseOutput(base.output)
  return variants.map((frame) => ({
    ...frame,
    output: availableOutput(join(dir, `${name}-${frameKey(frame)}.png`))
  }))
}

function parseVariant(value, base) {
  const match = typeof value === "string" && variantPattern.exec(value)
  if (!match) throw new Error("Use --variant WIDTHxHEIGHT[@1x|@2x][:light|:dark].")

  const [, width, height, scale, theme] = match
  return {
    width: Number(width),
    height: Number(height),
    scale: Number(scale ?? base.scale),
    dark: theme === undefined ? base.dark : theme === "dark"
  }
}

function validateFrames(frames, sidebarDrawer) {
  const seen = new Set()
  let pixels = 0
  for (const frame of frames) {
    validateFrame(frame, sidebarDrawer)
    const key = frameKey(frame)
    if (seen.has(key)) throw new Error(`Duplicate --variant for ${key}.`)
    seen.add(key)
    pixels += frame.width * frame.height * frame.scale ** 2
  }

  if (pixels > maxPixels)
    throw new Error(`The base frame and --variant images exceed ${maxPixels} physical pixels.`)
}

function validateFrame({ width, height, scale, dark }, sidebarDrawer) {
  const validWidth = Number.isInteger(width) && width >= minWidth && width <= maxWidth
  const validHeight = Number.isInteger(height) && height >= minHeight && height <= maxHeight
  const validSize = validWidth && validHeight
  if (!validSize)
    throw new Error(
      `Choose --variant sizes between ${minWidth}x${minHeight} and ${maxWidth}x${maxHeight}.`
    )
  if (![1, 2].includes(scale)) throw new Error("Choose --scale 1 or 2.")
  if (typeof dark !== "boolean") throw new Error("Expected a boolean for --dark.")

  const drawerTooWide = sidebarDrawer && width >= sidebarDockWidth
  if (drawerTooWide)
    throw new Error(`--sidebar-drawer requires every width below ${sidebarDockWidth}.`)
}

function frameKey({ width, height, scale, dark }) {
  return `${width}x${height}-${scale}x-${dark ? "dark" : "light"}`
}

function baseOutput(path) {
  const output = resolve(path)
  const { dir, name, ext } = parse(output)
  if (ext !== ".png") throw new Error("Choose a new --output PNG.")
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
    throw new Error("Choose an existing output directory.")
  availableOutput(output)
  return { dir, name }
}

function availableOutput(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) throw new Error(`Output ${path} already exists.`)
  return path
}
