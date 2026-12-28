import * as library from "../../packages/bot-mascot/dist/index.js"
import { drawing, renderMascot, renderSwatch } from "./mascots.mjs"

const portraitSide = 144
const previewSide = 256
const sampleSide = 48
const tileSide = 88
const compactSide = 72
const routeReserve = 40 * 1024
const metadataReserve = 4 * 1024
const pageLimit = 1024 * 1024 - routeReserve
const none = { id: "none", title: "None", swatches: [] }

export function botLooks(options) {
  const catalog = {
    color: choices(options?.colors, library.botMascotColors),
    hat: accessories(options?.hats, library.botMascotHats),
    eyewear: accessories(options?.eyewear, library.botMascotEyewear)
  }

  const validate = (look) => validatedLook(catalog, look)
  const initial = validate({
    color: options.nextBotMascot?.color,
    hat: "none",
    hatColor: "auto",
    eyewear: "none",
    eyewearColor: "auto"
  })

  return {
    initial,
    validate,
    async render(look, part) {
      const page = await renderPage(catalog, validate(look), part)
      if (Buffer.byteLength(JSON.stringify(page)) >= pageLimit) {
        throw new Error("Mascot preview too large")
      }
      return page
    }
  }
}

function choices(entries, local, select = (option) => option) {
  if (!Array.isArray(entries)) throw new Error("Invalid mascot options")
  const known = new Map(local.map((item) => [item.id, item]))
  const result = new Map()
  for (const entry of entries) {
    const item = known.get(entry?.id)
    if (!item || !enabled(entry)) continue
    if (result.has(item.id)) throw new Error("Duplicate mascot option")
    result.set(item.id, select(item, entry))
  }
  return result
}

function enabled(entry) {
  const available = entry.enabled === undefined || entry.enabled === true
  return available && !entry.disabled && !entry.blocked
}

function accessories(entries, local) {
  return choices(entries, [none, ...local], (item, entry) => {
    const allowed = library.botMascotSwatches.filter(({ id }) => item.swatches.includes(id))
    const swatches = choices(entry.swatches ?? [], allowed)
    const hasAuto = item.hasAuto && entry.hasAuto === true && swatches.size > 0
    return { id: item.id, title: item.title, swatches, hasAuto }
  })
}

function validatedLook(catalog, look) {
  const { color, hat, hatColor, eyewear, eyewearColor } = look ?? {}
  if (!catalog.color.has(color)) throw new Error("Invalid mascot color")
  validateItem(catalog.hat, hat, hatColor)
  validateItem(catalog.eyewear, eyewear, eyewearColor)
  return { color, hat, hatColor, eyewear, eyewearColor }
}

function validateItem(items, id, tint) {
  const item = items.get(id)
  if (!item) throw new Error("Invalid mascot accessory")
  if (tint === "auto" || item.swatches.has(tint)) return
  throw new Error("Invalid mascot accessory color")
}

async function renderPage(catalog, look, part) {
  if (part === "portrait") {
    const portrait = await artwork(look, portraitSide, true)
    return { look, portrait, figure: "", items: [], swatches: [] }
  }
  if (part === "color") {
    const samples = Array.from(catalog.color.values(), colorSample)
    return preview(look, samples, [])
  }
  if (part !== "hat" && part !== "eyewear") throw new Error("Invalid mascot part")

  const options = catalog[part]
  const side = accessorySide(options)
  const tiles = Array.from(options.values(), (item) => tile(look, part, item, side))
  return preview(
    look,
    tiles,
    tintSamples(options.get(look[part]), catalog.color.get(look.color).accent)
  )
}

function accessorySide(options) {
  const fixed = metadataReserve + imageBytes(previewSide)
  if (fixed + options.size * imageBytes(tileSide) < pageLimit) return tileSide
  return compactSide
}

function imageBytes(side) {
  const rgbaBytes = side * side * 4
  return Math.ceil(rgbaBytes / 3) * 4
}

function artwork(look, side, head = false) {
  return renderMascot(library, drawing(look, library), side, head)
}

async function preview(look, tiles, tints) {
  const [figure, items, swatches] = await Promise.all([
    artwork(look, previewSide),
    Promise.all(tiles),
    Promise.all(tints)
  ])
  return { look, portrait: "", figure, items, swatches }
}

async function tile(look, part, item, side) {
  const key = part + "Color"
  const tint = item.swatches.has(look[key]) ? look[key] : "auto"
  const image = await artwork({ ...look, [part]: item.id, [key]: tint }, side)
  return { id: item.id, title: item.title, image, tint }
}

async function colorSample({ id, title, gradient }) {
  const image = await renderSwatch(
    gradient.map(([, hex]) => hex),
    sampleSide
  )
  return { id, title, image }
}

function tintSamples(item, accent) {
  const samples = Array.from(item.swatches.values(), tintSample)
  if (item.hasAuto) samples.unshift(tintSample({ id: "auto", hex: accent ?? "#9198A6" }))
  return samples
}

function tintSample({ id, hex }) {
  const title = id.charAt(0).toUpperCase() + id.slice(1)
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error("Invalid mascot tint")
  return { id, title, image: "", rgb: Number.parseInt(hex.slice(1), 16) }
}
