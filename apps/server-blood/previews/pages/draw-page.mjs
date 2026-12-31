import { writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { createCanvas } from "@napi-rs/canvas"
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs"

const RANGE_BYTES = 65_536
const MOST_IMAGE_PIXELS = 16_000_000
const MOST_CANVAS_BYTES = 16 * 1024 * 1024

const [path, output, edge] = process.argv.slice(2)
if (edge === undefined) throw new Error("usage: draw-page <document> <picture> <edge>")

const library = dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")))
const loading = getDocument({
  url: path,
  disableStream: true,
  disableAutoFetch: true,
  rangeChunkSize: RANGE_BYTES,
  maxImageSize: MOST_IMAGE_PIXELS,
  canvasMaxAreaInBytes: MOST_CANVAS_BYTES,
  useSystemFonts: false,
  standardFontDataUrl: `${join(library, "standard_fonts")}/`,
  wasmUrl: `${join(library, "wasm")}/`
})

try {
  const document = await loading.promise
  const page = await document.getPage(1)
  await writeFile(output, await pictureOf(page))
} finally {
  await loading.destroy()
}

async function pictureOf(page) {
  const natural = page.getViewport({ scale: 1 })
  const scale = Math.min(1, Number(edge) / Math.max(natural.width, natural.height))
  const viewport = page.getViewport({ scale })
  const canvas = createCanvas(wholePixels(viewport.width), wholePixels(viewport.height))
  await page.render({ canvas, viewport }).promise
  return canvas.encode("png")
}

function wholePixels(side) {
  return Math.max(1, Math.ceil(side))
}
