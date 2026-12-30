import { extname } from "node:path"

import { pictureKey } from "./picture-wire.mjs"
import { canMarkup, renderMarkup } from "./raster.mjs"
import { attachmentName, checkedRaster } from "./staging.mjs"

const maxBytes = 512 * 1024
const tools = new Set(["pen", "arrow", "rectangle", "ellipse"])
const colors = new Set(["red", "yellow", "green", "blue", "white", "black"])

function fraction(n) {
  return Number.isFinite(n) && n >= 0 && n <= 1
}

function fields(row, count) {
  return row && typeof row === "object" && !Array.isArray(row) && Object.keys(row).length === count
}

function validStrokes(strokes) {
  if (!Array.isArray(strokes) || strokes.length < 1 || strokes.length > 128) return false
  let total = 0
  for (const stroke of strokes) {
    if (!fields(stroke, 4)) return false
    const { tool, ink, width, points } = stroke
    if (!tools.has(tool) || !colors.has(ink) || !fraction(width) || !width) return false
    if (!Array.isArray(points) || !points.length || (tool !== "pen" && points.length !== 2))
      return false
    total += points.length
    if (total > 8192) return false
    for (const p of points) if (!fields(p, 2) || !fraction(p.x) || !fraction(p.y)) return false
    if (tool === "pen") continue
    const [start, end] = points
    if (start.x === end.x && start.y === end.y) return false
    if (tool !== "arrow" && (start.x === end.x || start.y === end.y)) return false
  }
  return true
}

function annotatedName(original) {
  const name = attachmentName(original)
  const suffix = " annotated.png"
  const stem = name.slice(0, name.length - extname(name).length).trim()
  let result = ""
  for (const { segment } of new Intl.Segmenter().segment(stem)) {
    if (Buffer.byteLength(result + segment + suffix) > 255) break
    result += segment
  }
  return attachmentName((result.trim() || "Image") + suffix)
}

export function markupWriter(read, verify, render = canMarkup ? renderMarkup : undefined) {
  if (!render) return undefined
  return async (raw, files) => {
    if (!files || typeof raw !== "string" || Buffer.byteLength(raw) > maxBytes) return undefined
    const input = JSON.parse(raw)
    if (!fields(input, 3)) return undefined
    const { key, delivered, strokes } = input
    if (
      typeof key !== "string" ||
      !pictureKey.test(key) ||
      typeof delivered !== "boolean" ||
      !validStrokes(strokes)
    )
      return undefined

    const instructions = Buffer.from(JSON.stringify({ strokes }))
    if (instructions.length > maxBytes || (await verify()) === false) return undefined
    let source
    if (delivered) source = await read(key)
    else source = { name: files.uploadNames([key])[0], bytes: await files.original(key) }
    const name = annotatedName(source.name)
    const { original } = checkedRaster(source.bytes)
    const png = await render(original, instructions)
    if ((await verify()) === false) return undefined
    return files.stagePng(png, name)
  }
}
