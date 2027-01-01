import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { stagePageTool } from "../../server-blood/release/pages.mjs"
import { startBloodRunner, startNodeRunner } from "./blood-runner.mjs"

const requireFromFiles = createRequire(
  new URL("../../../packages/files/package.json", import.meta.url)
)
const sharp = requireFromFiles("sharp")
const ffmpeg = requireFromFiles("ffmpeg-static")

const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "previews-")))
function windowsPageTool() {
  if (process.platform !== "win32" || process.env.CODEVISOR_PAGE_TOOL) return undefined
  const repo = fileURLToPath(new URL("../../../", import.meta.url))
  fs.mkdirSync(join(root, "runtime/node"), { recursive: true })
  fs.copyFileSync(process.execPath, join(root, "runtime/node/node.exe"))
  stagePageTool(repo, join(repo, "apps/server-blood"), root)
  return join(root, "runtime/draw-page/draw-page.mjs")
}

const node = startNodeRunner(join(root, "node"))
const blood = startBloodRunner(join(root, "blood"), { pageTool: windowsPageTool() })
after(async () => {
  node.close()
  blood.close()
  await Promise.all([node.process.exited, blood.process.exited])
  fs.rmSync(root, { recursive: true, force: true })
})

const closeEnough = 6
const sampleSide = 24

const quarters = (width, height) =>
  sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } })
    .composite([
      {
        input: {
          create: {
            width: Math.ceil(width / 2),
            height: Math.ceil(height / 2),
            channels: 4,
            background: { r: 255, g: 0, b: 0, alpha: 1 }
          }
        },
        left: 0,
        top: 0
      }
    ])
    .png()
    .toBuffer()
    .then((picture) => sharp(picture))

const samples = async (picture) => {
  const { width, height } = await sharp(picture).metadata()
  const pixels = await sharp(picture)
    .flatten({ background: "white" })
    .resize(sampleSide, sampleSide, { fit: "fill" })
    .raw()
    .toBuffer()
  return { width, height, pixels }
}

const averageDistance = (left, right) => {
  let total = 0
  for (const [at, value] of left.entries()) total += Math.abs(value - right[at])
  return total / left.length
}

const alike = async (path, type, version = path) => {
  const [expected, actual] = await Promise.all(
    [node, blood].map((runner) => runner.files.preview(path, type, version).then(samples))
  )
  for (const side of ["width", "height"]) {
    assert.ok(Math.abs(actual[side] - expected[side]) <= 1, `${side}: ${actual[side]}`)
  }
  const distance = averageDistance(actual.pixels, expected.pixels)
  assert.ok(distance < closeEnough, `The pictures differ by ${distance}`)
}

const refused = async (path, type) => {
  const outcomes = await Promise.all(
    [node, blood].map((runner) =>
      runner.files.preview(path, type, path).then(
        () => "drawn",
        (error) => error.name
      )
    )
  )
  assert.deepEqual(outcomes, ["Error", "Error"])
}

const pdf = (path, page, content) => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R ${page} /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
  ]
  let source = "%PDF-1.4\n"
  const offsets = objects.map((body, index) => {
    const offset = source.length
    source += `${index + 1} 0 obj\n${body}\nendobj\n`
    return offset
  })
  const table = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")
  const end = source.length
  source += `xref\n0 5\n0000000000 65535 f \n${table}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${end}\n%%EOF\n`
  fs.writeFileSync(path, source)
}

const pictures = {
  "large.png": { width: 2400, height: 1600 },
  "small.png": { width: 30, height: 20 },
  "photo.jpg": { width: 3000, height: 2000 },
  "tall.webp": { width: 300, height: 1900 },
  "moving.gif": { width: 640, height: 480 },
  "scan.tiff": { width: 900, height: 700 },
  "modern.avif": { width: 900, height: 700 }
}

describe("previews", { concurrency: 2 }, () => {
  for (const [name, { width, height }] of Object.entries(pictures)) {
    it(`draw ${name} alike`, async () => {
      const path = join(root, name)
      await (await quarters(width, height)).toFile(path)
      await alike(path, `image/${name.split(".")[1]}`)
    })
  }

  it("turn photos the right way up", async () => {
    for (let orientation = 1; orientation <= 8; orientation += 1) {
      const path = join(root, `turned-${orientation}.jpg`)
      await (await quarters(900, 600)).withMetadata({ orientation }).toFile(path)
      await alike(path, "image/jpeg")
    }
  })

  it("draw vector pictures alike", async () => {
    const path = join(root, "logo.svg")
    fs.writeFileSync(
      path,
      '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="450" height="300" fill="red"/><circle cx="600" cy="400" r="120" fill="green"/></svg>'
    )
    await alike(path, "image/svg+xml")
  })

  it("draw the first page of documents alike", async () => {
    const red = "1 0 0 rg 0 0 300 400 re f"
    pdf(join(root, "letter.pdf"), "/MediaBox [0 0 612 792]", red)
    pdf(join(root, "turned.pdf"), "/MediaBox [0 0 612 792] /Rotate 90", red)
    pdf(
      join(root, "cropped.pdf"),
      "/MediaBox [0 0 612 792] /CropBox [100 100 500 300] /Rotate 180",
      red
    )
    for (const name of ["letter.pdf", "turned.pdf", "cropped.pdf"]) {
      await alike(join(root, name), "application/pdf")
    }
  })

  it("draw the first frame of videos alike", async () => {
    const path = join(root, "clip.mp4")
    const source = "testsrc=s=640x360:r=5"
    const args = ["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", source]
    await promisify(execFile)(ffmpeg, [...args, "-frames:v", "3", "-y", path])
    await alike(path, "video/mp4")
  })

  it("are kept until the file changes", async () => {
    const path = join(root, "changing.png")
    await (await quarters(100, 100)).toFile(path)
    await alike(path, "image/png", "first")
    await (await quarters(200, 100)).toFile(path)
    await alike(path, "image/png", "first")
    await alike(path, "image/png", "second")
  })

  it("are refused for damaged and missing files", async () => {
    const path = join(root, "damaged.png")
    fs.writeFileSync(path, "not a picture")
    for (const type of ["image/png", "application/pdf", "video/mp4", "image/svg+xml"]) {
      await refused(path, type)
    }
    await refused(join(root, "missing.png"), "image/png")
  })
})
