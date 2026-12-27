import { createRequire } from "node:module"

const pixelBudget = 110000
const makeup = { blush: false, freckles: false, lashes: false }
const source = new URL("../../packages/bot-mascot/dist/index.js", import.meta.url)

export function drawing(look, library) {
  if (!look || typeof look.color !== "string") return undefined
  const result = { color: library.defaultBotMascotConfig.color, makeup }
  const primary = library.botMascotColors.find((option) => option.id === look.color)
  if (primary) result.color = primary.id
  for (const [key, options] of [
    ["hat", library.botMascotHats],
    ["eyewear", library.botMascotEyewear]
  ]) {
    const item = options.find((candidate) => candidate.id === look[key])
    const color = key + "Color"
    result[key] = item?.id ?? "none"
    result[color] = item?.swatches.find((value) => value === look[color]) ?? "auto"
  }
  return result
}

export function figureSize(count) {
  return Math.min(96, Math.floor(Math.sqrt(pixelBudget / Math.max(1, count))))
}

export async function botArtwork(rows, bots) {
  if (rows.length === 0) {
    const { botCrew } = await import("./crew.mjs")
    return { crew: (await botCrew()).toString("base64") }
  }
  const looks = new Map(bots.filter((b) => b?.mascot).map((b) => [b.id, b.mascot]))
  const selected = rows.filter((row) => looks.has(row.id))
  if (!selected.length) return {}
  const library = await import(source.href)
  const side = figureSize(selected.length)
  const frames = new Map()
  for (const row of selected) {
    const config = drawing(looks.get(row.id), library)
    if (!config) continue
    const key = JSON.stringify(config)
    if (!frames.has(key)) frames.set(key, await renderMascot(library, config, side, false))
    row.side = side
    row.figure = frames.get(key)
  }
  return {}
}

export async function portrait(look) {
  if (!look) return undefined
  const library = await import(source.href)
  const config = drawing(look, library)
  if (!config) return undefined
  return renderMascot(library, config, 88, true)
}

async function renderMascot(library, config, side, head) {
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const viewBox = head ? library.portraitViewBox(config.hat) : library.FIGURE_VIEW_BOX
  const svg = library.renderBotMascotSvg({ ...config, viewBox, size: 384 })
  const image = sharp(Buffer.from(svg)).ensureAlpha()
  if (!head) return (await image.resize(side, side).raw().toBuffer()).toString("base64")
  const size = Math.round(side * 1.32)
  const left = Math.round((size - side) / 2)
  const top = left - Math.round(side * 0.12)
  const crop = await image
    .resize(size, size)
    .extract({ left, top, width: side, height: side })
    .raw()
    .toBuffer()
  const raw = { width: side, height: side, channels: 4 }
  const circle = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88"><circle cx="44" cy="44" r="44"/></svg>'
  )
  const background = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88"><linearGradient id="fill" x2="0" y2="1"><stop stop-color="#f7f7f7"/><stop offset="1" stop-color="#e0e0e0"/></linearGradient><rect width="88" height="88" fill="url(#fill)"/></svg>'
  )
  const pixels = await sharp(background)
    .composite([
      { input: crop, raw },
      { input: circle, blend: "dest-in" }
    ])
    .raw()
    .toBuffer()
  return pixels.toString("base64")
}
