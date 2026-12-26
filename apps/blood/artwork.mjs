import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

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

export async function fileArt(repo, workspaces) {
  const tabs = workspaces.flatMap((workspace) => workspace.tabs.filter((t) => t.file))
  if (!tabs.length) return []
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const resources = join(repo, "packages/swift/CodevisorUI/Sources/CodevisorUI/Resources")
  const aliases = JSON.parse(readFileSync(join(resources, "FileIcons/associations.json"), "utf8"))
  const icons = new Map()
  for (const tab of tabs) {
    const type = iconKey(aliases, tab.title)
    if (!type || !/^[a-z0-9_-]+$/i.test(type)) continue
    if (!icons.has(type) && icons.size < 16) icons.set(type, icons.size + 1)
    tab.art = icons.get(type)
  }
  return Promise.all(
    Array.from(icons.keys(), async (type) => {
      try {
        const folder = join(resources, "FileIcons.xcassets", "file_type_" + type + ".imageset")
        const manifest = JSON.parse(readFileSync(join(folder, "Contents.json"), "utf8"))
        const name = manifest.images[0].filename
        if (!/^[a-z0-9_-]+\.svg$/i.test(name)) return []
        const image = sharp(join(folder, name), { density: 192 })
          .resize(32, 32, { fit: "contain", background: "#0000" })
          .ensureAlpha()
        if (manifest.properties?.["template-rendering-intent"] === "template")
          image.extractChannel("alpha")
        return Array.from(await image.raw().toBuffer())
      } catch {
        return []
      }
    })
  )
}
