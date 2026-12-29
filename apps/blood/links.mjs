import { isAbsolute, join } from "node:path"

import { fileLinkTargets } from "./markdown-links.mjs"

export function fileLinks(root, lines, register) {
  if (!root || !isAbsolute(root)) return []
  const selected = new Map()
  for (const item of lines) {
    if (item.user) continue
    for (const href of fileLinkTargets(item.text)) {
      if (selected.size >= 64) break
      if (selected.has(href)) continue
      const file = /^([^?#]+)(?:#L([1-9][0-9]{0,5}))?$/.exec(href)
      if (!file || /%(?:2f|5c)/i.test(file[1])) continue
      let path
      try {
        path = decodeURIComponent(file[1])
      } catch {
        continue
      }
      if (path.startsWith("./")) path = path.slice(2)
      if (/[\\:%?#\p{Cc}\p{Cf}]/u.test(path)) continue
      const parts = path.split("/")
      if (parts.length > 32 || parts.some((p) => !p || p.startsWith(".") || p.length > 255))
        continue
      const tab = register(join(root, ...parts))
      if (tab) selected.set(href, { href, tab, line: Number(file[2] ?? 0) })
    }
  }
  return [...selected.values()]
}
