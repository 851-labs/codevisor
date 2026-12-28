import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

const models = /\.(?:glb|gltf|obj|stl|ply|fbx|usd|usda|usdc|usdz|3mf)$/i

function iconKey(aliases, title) {
  const name = title.toLowerCase()
  if (Object.hasOwn(aliases.fileNames, name)) return aliases.fileNames[name]
  const parts = name.split(".")
  for (let i = 1; i < parts.length; i++) {
    const suffix = parts.slice(i).join(".")
    if (Object.hasOwn(aliases.fileExtensions, suffix)) return aliases.fileExtensions[suffix]
  }
  return ""
}

export async function newBotMask(sharp, repo) {
  const name = "mascot.badge.plus"
  const folder = join(
    repo,
    "packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/MascotSymbols.xcassets"
  )
  const symbol = readFileSync(join(folder, name + ".symbolset", name + ".svg"), "utf8")
  const regular = symbol.split('<g id="Regular-S"')[1]?.split("</g>")[0] ?? ""
  const paths = new Map()
  for (const [, layer, d] of regular.matchAll(
    /<path class="monochrome-([0-3]) [^>]*? d="([^"]+)"/g
  )) {
    paths.set(Number(layer), d)
  }
  if (paths.size !== 4) throw new Error("Missing New Bot artwork.")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="5.36 -85.57 90 90">
    <defs><clipPath id="outside"><path clip-rule="evenodd" d="M0 -100H100V10H0Z${paths.get(1)}"/></clipPath></defs>
    <path clip-path="url(#outside)" d="${paths.get(0)}"/>
    <path fill-rule="evenodd" d="${paths.get(2)}${paths.get(3)}"/>
  </svg>`
  const mask = await sharp(Buffer.from(svg), { density: 192 })
    .resize(36, 36)
    .ensureAlpha()
    .extractChannel("alpha")
    .raw()
    .toBuffer()
  return Array.from(mask)
}

async function renderIcon(sharp, folder, name, template) {
  if (!name || !/^[a-z0-9_-]+\.svg$/i.test(name)) return []
  try {
    const image = sharp(join(folder, name), { density: 192 })
      .resize(32, 32, { fit: "contain", background: "#0000" })
      .ensureAlpha()
    if (template) image.extractChannel("alpha")
    return Array.from(await image.raw().toBuffer())
  } catch {
    return []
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
    return await Promise.all([
      renderIcon(sharp, folder, primary?.filename, template),
      renderIcon(sharp, folder, dark?.filename, template)
    ])
  } catch {
    return [[], []]
  }
}

export async function filePalette(repo, workspaces) {
  const tabs = workspaces.flatMap((workspace) => workspace.tabs.filter((t) => t.kind === "file"))
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const resources = join(repo, "packages/swift/CodevisorUI/Sources/CodevisorUI/Resources")
  const aliases = JSON.parse(readFileSync(join(resources, "FileIcons/associations.json"), "utf8"))
  const icons = new Map()
  function include(title) {
    if (models.test(title)) return
    const type = iconKey(aliases, title)
    if (!type || !/^[a-z0-9_-]+$/i.test(type) || icons.has(type)) return
    icons.set(type, icons.size + 1)
  }
  for (const tab of tabs) {
    if (icons.size >= 16) break
    include(tab.title)
  }
  for (const ext of [
    "md",
    "txt",
    "rs",
    "swift",
    "ts",
    "tsx",
    "js",
    "json",
    "py",
    "html",
    "css",
    "png",
    "mp4",
    "pdf",
    "toml",
    "yaml"
  ]) {
    include("file." + ext)
  }
  function decorate(entries) {
    for (const tab of entries) {
      if (tab.kind !== "file") continue
      tab.model_file = models.test(tab.title)
      tab.art = tab.model_file ? undefined : icons.get(iconKey(aliases, tab.title))
    }
  }
  decorate(tabs)
  const variants = await Promise.all(
    Array.from(icons.keys(), (type) => fileVariants(sharp, resources, type))
  )
  return {
    files: variants.map(([light]) => light),
    darkFiles: variants.map(([, dark]) => dark),
    imageArt: icons.get(iconKey(aliases, "image.png")),
    decorate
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
