import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"

import { assignFileIcons } from "./mac/palette.mjs"

const emptyIcon = Buffer.alloc(0)

export async function harnessArt(repo) {
  const sharp = artworkSharp(repo)
  const folder = join(repo, "packages/swift/CodevisorUI/Symbols")
  const names = readdirSync(folder)
    .filter((name) => /^harness-[a-z0-9_-]+\.svg$/i.test(name))
    .toSorted()
    .slice(0, 64)
  const harnesses = names.map((name) => name.slice(8, -4))
  const masks = await Promise.all(names.map((name) => renderIcon(sharp, folder, name, true)))
  return { harnesses, artwork: masks.map((mask) => Array.from(mask)) }
}

export function fileIconCatalog(repo) {
  const sharp = artworkSharp(repo)
  const resources = join(repo, "packages/swift/CodevisorUI/Sources/CodevisorUI/Resources")
  const path = join(resources, "FileIcons/associations.json")
  const catalog = JSON.parse(readFileSync(path, "utf8"))
  const fileNames = iconAliases(catalog.fileNames)
  const fileExtensions = iconAliases(catalog.fileExtensions)
  const types = new Set([...Object.values(fileNames), ...Object.values(fileExtensions)])

  function variants(type) {
    if (!types.has(type)) throw new Error("Unknown file icon type")
    return fileVariants(sharp, resources, type)
  }
  return { aliases: { fileNames, fileExtensions }, types, variants }
}

export async function filePalette(repo, workspaces) {
  const { aliases, variants } = fileIconCatalog(repo)
  const { mapping, ...palette } = assignFileIcons(aliases, workspaces)
  const images = await Promise.all(Array.from(mapping.keys(), variants))
  return {
    files: images.map(([light]) => Array.from(light)),
    darkFiles: images.map(([, dark]) => Array.from(dark ?? emptyIcon)),
    ...palette
  }
}

function artworkSharp(repo) {
  return createRequire(resolve(repo, "apps/server/package.json"))("sharp")
}

function validAlias([, type]) {
  return typeof type === "string" && /^[a-z0-9_-]+$/i.test(type)
}

function iconAliases(entries) {
  return Object.fromEntries(Object.entries(entries).filter(validAlias))
}

async function renderIcon(sharp, folder, name, template) {
  if (!name || !/^[a-z0-9_-]+\.svg$/i.test(name)) return emptyIcon
  try {
    const image = sharp(join(folder, name), { density: 192 })
      .resize(32, 32, { fit: "contain", background: "#0000" })
      .ensureAlpha()
    if (template) image.extractChannel("alpha")
    return await image.raw().toBuffer()
  } catch {
    return emptyIcon
  }
}

async function fileVariants(sharp, resources, type) {
  const folder = join(resources, "FileIcons.xcassets", "file_type_" + type + ".imageset")
  try {
    const manifest = JSON.parse(readFileSync(join(folder, "Contents.json"), "utf8"))
    const primary = manifest.images.find((entry) => !entry.appearances?.length)
    const dark = manifest.images.find((entry) =>
      entry.appearances?.some((a) => a.appearance === "luminosity" && a.value === "dark")
    )
    const template = manifest.properties?.["template-rendering-intent"] === "template"
    const images = [primary]
    if (dark) images.push(dark)
    return await Promise.all(
      images.map((entry) => renderIcon(sharp, folder, entry?.filename, template))
    )
  } catch {
    return [emptyIcon]
  }
}

async function pageIcon(reference, fetchIcon) {
  try {
    const { favicon } = await fetchIcon(reference)
    if (typeof favicon !== "string" || favicon.length > 175000) return undefined
    const data = Buffer.from(favicon, "base64")
    if (
      data.length > 128 * 1024 ||
      data.toString("base64") !== favicon ||
      createHash("sha256").update(data).digest("hex") !== reference ||
      data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      data.readUInt32BE(16) > 256 ||
      data.readUInt32BE(20) > 256
    )
      return undefined
    const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
    const icon = sharp(data, { limitInputPixels: 256 * 256 })
      .resize(32, 32, { fit: "contain", background: "#0000" })
      .toColourspace("srgb")
      .ensureAlpha()
    return Array.from(await icon.raw().toBuffer())
  } catch {
    return undefined
  }
}

export async function pageArt(workspaces, fetchIcon) {
  const groups = new Map()
  for (const workspace of workspaces) {
    for (const tab of workspace.tabs) {
      if (tab.kind !== "browser" || !tab.favicon) continue
      const reference = tab.favicon
      delete tab.favicon
      if (!groups.has(reference) && groups.size < 8) groups.set(reference, [])
      groups.get(reference)?.push(tab)
    }
  }
  const images = await Promise.all(Array.from(groups.keys(), (ref) => pageIcon(ref, fetchIcon)))
  const artwork = []
  let index = 0
  for (const tabs of groups.values()) {
    const image = images[index++]
    if (!image) continue
    artwork.push(image)
    for (const tab of tabs) tab.art = artwork.length
  }
  return artwork
}
