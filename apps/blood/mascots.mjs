import { createRequire } from "node:module"

const pixelBudget = 110000
const badgeSide = 18
const choiceSide = 2 * badgeSide
const makeup = { blush: false, freckles: false, lashes: false }
const source = new URL("../../packages/bot-mascot/dist/index.js", import.meta.url)
const serverRequire = createRequire(new URL("../server/package.json", import.meta.url))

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

export async function botArtwork(rows, bots, designs) {
  if (rows.length === 0) {
    const { botCrew } = await import("./crew.mjs")
    return { crew: (await botCrew()).toString("base64") }
  }
  await renderRows(rows, bots, false, designs)
  return {}
}

export async function choicePortraits(rows, bots) {
  await renderRows(rows, bots, true)
}

export async function portrait(look) {
  if (!look) return undefined
  const library = await import(source.href)
  const config = drawing(look, library)
  if (!config) return undefined
  return renderMascot(library, config, 88, true)
}

async function renderRows(rows, bots, head, designs) {
  const looks = new Map(bots.filter((b) => b?.mascot).map((b) => [b.id, b.mascot]))
  const selected = rows.filter((row) => looks.has(row.id))
  if (!selected.length) return

  const library = await import(source.href)
  const bound = figureSize(selected.length)
  const side = head ? Math.min(bound, choiceSide) : bound
  const badges = head && selected.length * (side ** 2 + badgeSide ** 2) <= pixelBudget
  const frames = new Map()
  for (const row of selected) {
    const config = drawing(looks.get(row.id), library)
    if (!config) continue
    const key = JSON.stringify(config)
    if (!frames.has(key)) {
      const figure = await renderMascot(library, config, side, head)
      const frame = { side, figure }
      if (badges) frame.badge = await renderMascot(library, config, badgeSide, true)
      frames.set(key, frame)
    }
    Object.assign(row, frames.get(key))
    if (designs && !row.archived) designs.set(row.id, config)
  }
}

export async function renderMascot(library, config, side, head) {
  const sharp = serverRequire("sharp")
  const viewBox = head ? library.portraitViewBox(config.hat) : library.FIGURE_VIEW_BOX
  const svg = library.renderBotMascotSvg({ ...config, viewBox, size: 384 })
  const image = sharp(Buffer.from(svg)).ensureAlpha()
  if (!head) return (await image.resize(side, side).raw().toBuffer()).toString("base64")
  return croppedPortrait(sharp, image, side)
}

export async function renderSwatch(colors, side) {
  const sharp = serverRequire("sharp")
  const radius = side / 2
  const valid = colors.length > 0 && colors.every((hex) => /^#[0-9a-f]{6}$/i.test(hex))
  if (!valid) throw new Error("Invalid mascot swatch")

  const { paint, gradient } = swatchFill(colors)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}">
    ${gradient}
    <circle cx="${radius}" cy="${radius}" r="${radius}" fill="${paint}"/>
  </svg>`
  const pixels = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer()
  return pixels.toString("base64")
}

function swatchFill(colors) {
  if (colors.length === 1) return { paint: colors[0], gradient: "" }

  const stops = colors.map((hex, index) => {
    const offset = index / (colors.length - 1)
    return `<stop offset="${offset}" stop-color="${hex}"/>`
  })
  const gradient = `<linearGradient id="fill" x2="0" y2="1">${stops.join("")}</linearGradient>`
  return { paint: "url(#fill)", gradient }
}

async function centeredSamples(sharp, image, size) {
  const { data, info } = await image
    .resize(size * 3, size * 3)
    .raw()
    .toBuffer({ resolveWithObject: true })
  return sharp(data, { raw: info })
}

async function croppedPortrait(sharp, image, side) {
  const size = Math.round(side * 1.32)
  const left = Math.round((size - side) / 2)
  const top = left - Math.round(side * 0.12)
  const badge = side === badgeSide
  let raster = image
  if (badge) raster = await centeredSamples(sharp, image, size)
  const crop = await raster
    .resize(size, size, { kernel: badge ? sharp.kernel.nearest : sharp.kernel.lanczos3 })
    .extract({ left, top, width: side, height: side })
    .raw()
    .toBuffer()
  const raw = { width: side, height: side, channels: 4 }
  const dimensions = `width="${side}" height="${side}"`
  const radius = side / 2
  const circle = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" ${dimensions}><circle cx="${radius}" cy="${radius}" r="${radius}"/></svg>`
  )
  const background = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" ${dimensions}><linearGradient id="fill" x2="0" y2="1"><stop stop-color="#f7f7f7"/><stop offset="1" stop-color="#e0e0e0"/></linearGradient><rect ${dimensions} fill="url(#fill)"/></svg>`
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
