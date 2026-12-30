import { mascotPixels } from "./mascot-pixels.mjs"

const pixelBudget = 110000
const badgeSide = 18
const choiceSide = 2 * badgeSide
const sourceSide = 384
const makeup = { blush: false, freckles: false, lashes: false }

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

export function conversationArtwork() {
  let cached
  return async (look, working) => {
    if (!look) return {}
    const library = await import("../../packages/bot-mascot/dist/index.js")
    const config = drawing(look, library)
    if (!config) return {}
    const key = JSON.stringify(config)
    if (cached?.key !== key) cached = { key }
    const entry = cached
    entry.portrait ??= await renderMascot(library, config, 88, true)
    const reply = { portrait: entry.portrait }
    if (working) {
      entry.figure ??= await renderMascot(library, { ...config, mood: "working" }, 52, false).catch(
        () => undefined
      )
      if (entry.figure) reply.working_figure = entry.figure
    }
    return reply
  }
}

export async function portrait(look) {
  if (!look) return undefined
  const library = await import("../../packages/bot-mascot/dist/index.js")
  const config = drawing(look, library)
  if (!config) return undefined
  return renderMascot(library, config, 88, true)
}

export async function renderMascot(library, config, side, head) {
  const viewBox = head ? library.portraitViewBox(config.hat) : library.FIGURE_VIEW_BOX
  const svg = library.renderBotMascotSvg({ ...config, viewBox, size: sourceSide })
  return encodedPixels(svg, side, Boolean(head))
}

export async function renderSwatch(colors, side) {
  const validSide = Number.isSafeInteger(side) && side > 0
  if (!validSide || !validSwatchColors(colors)) throw new Error("Invalid mascot swatch")

  const radius = side / 2
  const { paint, gradient } = swatchFill(colors)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}">
    ${gradient}
    <circle cx="${radius}" cy="${radius}" r="${radius}" fill="${paint}"/>
  </svg>`
  return encodedPixels(svg, side, false)
}

async function renderRows(rows, bots, head, designs) {
  const looks = new Map(bots.filter((b) => b?.mascot).map((b) => [b.id, b.mascot]))
  const selected = rows.filter((row) => looks.has(row.id))
  if (!selected.length) return

  const library = await import("../../packages/bot-mascot/dist/index.js")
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

async function encodedPixels(svg, side, head) {
  const pixels = await mascotPixels(Buffer.from(svg), side, head)
  return pixels.toString("base64")
}

function validSwatchColors(colors) {
  if (!Array.isArray(colors) || colors.length === 0) return false
  for (const hex of colors) {
    if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return false
  }
  return true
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
