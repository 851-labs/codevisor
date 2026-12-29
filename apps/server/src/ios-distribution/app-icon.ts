import { execFile } from "node:child_process"
import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { field, recordField, stringField } from "../unknown-values.js"

const execute = promisify(execFile)
const thumbnailPixels = 34 * 3
const maxIconBytes = 48 * 1024

export const appIconPNG = async (app: string, info: unknown, output: string) => {
  try {
    const source = await primaryIcon(app, info)
    if (!source) return undefined
    await execute(
      "/usr/bin/sips",
      ["-s", "format", "png", "-Z", String(thumbnailPixels), source, "--out", output],
      { timeout: 5_000 }
    )
    if ((await stat(output)).size > maxIconBytes) return undefined
    return await readFile(output, "base64")
  } catch {
    return undefined
  }
}

const primaryIcon = async (app: string, info: unknown) => {
  const icons = recordField(info, "CFBundleIcons")
  const primary = recordField(icons, "CFBundlePrimaryIcon")
  const declared = field(primary, "CFBundleIconFiles") ?? field(info, "CFBundleIconFiles")
  const names: unknown[] = Array.isArray(declared) ? declared.toReversed() : []
  const catalog = stringField(primary, "CFBundleIconName")
  if (catalog) names.push(catalog + "60x60", catalog)
  names.push(stringField(info, "CFBundleIconFile"))

  const files = await readdir(app, { withFileTypes: true })
  const images = new Set(files.filter((file) => file.isFile()).map((file) => file.name))
  for (const name of names) {
    if (typeof name !== "string" || !name) continue
    const base = name.replace(/\.png$/i, "")
    for (const suffix of ["@3x~iphone", "@3x", "@2x~iphone", "@2x", "~iphone", ""]) {
      const file = base + suffix + ".png"
      if (images.has(file)) return join(app, file)
    }
  }
  return undefined
}
