import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { spawnSync } from "node:child_process"
import { hash } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { verifyTransition } from "./transition.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const script = join(import.meta.dirname, "transition.mjs")
const fade = [0, 0, 40, 80, 80]

export async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "blood-transition-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, "manifest.json")
  const scale = options.scale ?? 2
  const width = 3 * scale
  const height = 2 * scale
  const canvas = { directory, width, height, scale }
  const reference = await sequence(canvas, "reference", options)
  const candidate = await sequence(canvas, "candidate", options)
  const manifest = {
    reviewed: true,
    event: "split.trailing",
    scale,
    maxGapMs: 20,
    maxSkewMs: 2,
    reference: {
      sourceId: "swift",
      buildId: "swift-build",
      width,
      height,
      requiredRegions: ["pane", "sidebar"],
      frames: reference
    },
    candidate: { sourceId: "blood", buildId: "blood-build", frames: candidate },
    regions: [region("pane", 2, 1, true), region("sidebar", 0, 0, false)]
  }
  await writeFile(path, JSON.stringify(manifest))

  return {
    directory,
    manifest,
    check: async (input = manifest) => {
      await writeFile(path, JSON.stringify(input))
      return verifyTransition(path)
    },
    run: async (...args) => {
      await writeFile(path, JSON.stringify(manifest))
      const child = spawnSync(process.execPath, [script, path, ...args], { encoding: "utf8" })
      if (child.error) throw child.error
      assert.ok(child.stdout, child.stderr)
      return { status: child.status, report: JSON.parse(child.stdout) }
    }
  }
}

function region(name, x, y, expected) {
  const raw = { mae: 0, max: 0, changedPercent: 0 }
  const motion = {
    expected,
    activeRate: 0,
    maxRateError: 0,
    maxRelativeError: 0,
    maxOnsetMs: 0,
    minOverlap: 1
  }
  return { name, x, y, width: 1, height: 1, raw, motion }
}

async function sequence(canvas, side, options) {
  const { directory, width, height } = canvas
  const frames = []
  const values = options[side] ?? fade
  const compression = side === "reference" ? 0 : 9
  for (const [index, value] of values.entries()) {
    const data = pixels(canvas, value)
    options.paint?.(data, side, value)
    if (side === "candidate") options.change?.(data, index)
    const bytes = await encode(data, width, height, compression)
    const path = `${side}-${index}.png`
    await writeFile(join(directory, path), bytes)
    const frame = { path, atMs: options.times?.[index] ?? index * 10 }
    if (side === "reference") frame.sha256 = hash("sha256", bytes)
    frames.push(frame)
  }
  return frames
}

function pixels({ width, height, scale }, value) {
  const data = Buffer.alloc(width * height * 4, 255)
  for (let y = scale; y < height; y++) {
    for (let x = 2 * scale; x < width; x++) {
      const offset = (y * width + x) * 4
      data.fill(value, offset, offset + 3)
    }
  }
  return data
}

export function encode(data, width, height, compressionLevel) {
  return sharp(data, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel })
    .toBuffer()
}
