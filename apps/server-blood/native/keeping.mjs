import { readdirSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"

export function dropOthers(...kept) {
  const names = new Set(kept.map((path) => basename(path)))
  const folder = dirname(kept[0])
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const isOld = /^[0-9a-f]{16}$/.test(entry.name) && !names.has(entry.name)
    if (entry.isDirectory() && isOld) rmSync(join(folder, entry.name), { recursive: true })
  }
}
