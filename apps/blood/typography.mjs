import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

import { glassPipeline } from "./material.mjs"

const run = promisify(execFile)

function source(root, file, expected) {
  const path = join(root, "mac", file)
  const info = lstatSync(path)
  if (!info.isFile() || info.size > 100000) return ""
  const text = readFileSync(path)
  if (createHash("sha256").update(text).digest("hex") !== expected) return ""
  return text.toString("utf8")
}

export function textPipeline(root) {
  const msl = source(
    root,
    "shaders.metal.inc",
    "7e9c9843e58689035cf940100d98faf65a87c2e249a71ebbe28284d0b62fd472"
  )
  const types = source(
    root,
    "ui_types.metal.inc",
    "93149c92eacef8db3c6a3d49e2b0280407e2be532f9662ac72b737b9fff2909d"
  )
  if (!msl || !types) return ""
  return glassPipeline(msl)
    .replace('#include "ui_types.metal.inc"', () => types)
    .replace(
      "txb_text_coverage(cov, luminance, pol)",
      "txb_text_coverage(pow(saturate(cov), pol == 2u ? mix(0.43f, 0.74f, saturate(u.scale - 1.0f)) : 0.74f), luminance, pol)"
    )
}

export async function macTypography(compiler, cwd) {
  if (process.platform !== "darwin") return ""
  try {
    const info = await run(compiler, ["--frozen", "--json", "pkg", "info", "ui"], {
      cwd,
      encoding: "utf8",
      timeout: 3000
    })
    const pkg = JSON.parse(info.stdout)
    if (pkg.name === "ui" && pkg.cached && pkg.cache_path) return textPipeline(pkg.cache_path)
  } catch {
    return ""
  }
  return ""
}

export function launchPacket(settings, metal) {
  const assets = settings.assets ?? []
  if (!Array.isArray(assets) || assets.length > 10) throw new Error("Too many attachments")
  const allowance = assets.reduce((size, asset) => {
    const { width, height, rgba } = asset
    if (!rgba) return size
    if (
      !Number.isInteger(width) ||
      width < 1 ||
      width > 320 ||
      !Number.isInteger(height) ||
      height < 1 ||
      height > 280 ||
      typeof rgba !== "string" ||
      rgba.length !== Math.ceil((width * height * 4) / 3) * 4
    )
      throw new Error("Invalid thumbnail")
    return size + rgba.length
  }, 0)
  const crew = settings.bots?.crew
  const extra =
    typeof crew === "string" && crew.length === Math.ceil((608 * 304 * 4) / 3) * 4 && !assets.length
      ? crew.length
      : 0
  const limit = 2 ** 20 + allowance + extra
  const packet = JSON.stringify({ ...settings, metal })
  if (Buffer.byteLength(packet) + 1 < limit) return packet
  if (settings.navigation?.dark_files?.length) {
    const navigation = { ...settings.navigation, dark_files: undefined }
    return launchPacket({ ...settings, navigation }, metal)
  }
  const fallback = JSON.stringify({ ...settings, metal: "" })
  if (Buffer.byteLength(fallback) + 1 >= limit) throw new Error("Worktree snapshot too large")
  return fallback
}
