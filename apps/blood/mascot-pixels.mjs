import { createRequire } from "node:module"

const serverRequire = createRequire(new URL("../server/package.json", import.meta.url))
const badgeSide = 18
const badgeScale = 3
const portraitScale = 1.32
const portraitOffset = 0.12

export async function mascotPixels(svg, side, portrait) {
  const sharp = serverRequire("sharp")
  const image = sharp(svg).ensureAlpha()
  if (!portrait) return image.resize(side, side).raw().toBuffer()

  const crop = await croppedPortrait(sharp, image, side)
  return circularPortrait(sharp, crop, side)
}

async function croppedPortrait(sharp, image, side) {
  const size = Math.round(side * portraitScale)
  const left = Math.round((size - side) / 2)
  const top = left - Math.round(side * portraitOffset)
  const raster = await portraitRaster(sharp, image, size, side === badgeSide)
  return raster.extract({ left, top, width: side, height: side }).raw().toBuffer()
}

async function portraitRaster(sharp, image, size, badge) {
  if (!badge) return image.resize(size, size, { kernel: sharp.kernel.lanczos3 })

  const expanded = size * badgeScale
  const { data, info } = await image
    .resize(expanded, expanded)
    .raw()
    .toBuffer({ resolveWithObject: true })
  return sharp(data, { raw: info }).resize(size, size, { kernel: sharp.kernel.nearest })
}

function circularPortrait(sharp, crop, side) {
  const raw = { width: side, height: side, channels: 4 }
  const dimensions = `width="${side}" height="${side}"`
  const radius = side / 2
  const circle = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${dimensions}>
    <circle cx="${radius}" cy="${radius}" r="${radius}"/>
  </svg>`)
  const background = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${dimensions}>
    <linearGradient id="fill" x2="0" y2="1">
      <stop stop-color="#f7f7f7"/>
      <stop offset="1" stop-color="#e0e0e0"/>
    </linearGradient>
    <rect ${dimensions} fill="url(#fill)"/>
  </svg>`)

  return sharp(background)
    .composite([
      { input: crop, raw },
      { input: circle, blend: "dest-in" }
    ])
    .raw()
    .toBuffer()
}
