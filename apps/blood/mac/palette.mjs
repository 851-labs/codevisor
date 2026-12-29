const models = /\.(?:glb|gltf|obj|stl|ply|fbx|usd|usda|usdc|usdz|3mf)$/i
const tabLimit = 16
const inspectorExtensions = [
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
]

export function installedPalette({ aliases, icons }, workspaces) {
  const { mapping, ...palette } = assignFileIcons(aliases, workspaces, tabLimit)
  const files = []
  const darkFiles = []
  for (const type of mapping.keys()) {
    const [light, dark = ""] = icons[type]
    files.push(decode(light))
    darkFiles.push(decode(dark))
  }
  return { files, darkFiles, ...palette, mapping: Object.fromEntries(mapping) }
}

export function assignFileIcons(aliases, workspaces, limit = Infinity) {
  const mapping = new Map()
  function include(title) {
    if (models.test(title)) return
    const type = iconKey(aliases, title)
    if (!type || mapping.has(type)) return
    mapping.set(type, mapping.size + 1)
  }

  for (const { tabs } of workspaces) {
    for (const tab of tabs) {
      if (mapping.size >= tabLimit) break
      if (tab.kind === "file") include(tab.title)
    }
  }
  for (const ext of inspectorExtensions) {
    if (mapping.size >= limit) break
    include("file." + ext)
  }

  const decorate = fileDecorator(aliases, mapping)
  for (const { tabs } of workspaces) decorate(tabs)
  return { mapping, imageArt: mapping.get(iconKey(aliases, "image.png")), decorate }
}

function fileDecorator(aliases, mapping) {
  return function decorate(entries) {
    for (const tab of entries) {
      if (tab.kind !== "file") continue
      tab.model_file = models.test(tab.title)
      tab.art = tab.model_file ? undefined : mapping.get(iconKey(aliases, tab.title))
    }
  }
}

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

function decode(encoded) {
  return Array.from(atob(encoded), (byte) => byte.charCodeAt(0))
}
