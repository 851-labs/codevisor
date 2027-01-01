import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

export function dropTestPrograms(cache, workspace, slot) {
  for (const store of storesOf(join(cache, "v1/ws"), workspace, slot)) {
    for (const layout of foldersIn(store)) {
      const programs = join(layout, "k2-tests/cohort")
      for (const set of foldersIn(programs, "cb-")) rmSync(set, { recursive: true, force: true })
    }
  }
}

function storesOf(stores, workspace, slot) {
  return foldersIn(stores).filter((store) => {
    const origin = originOf(store)
    return origin?.physical_path === workspace && (origin.slot ?? "main") === slot
  })
}

function originOf(store) {
  try {
    return JSON.parse(readFileSync(join(store, "origin"), "utf8"))
  } catch {
    return undefined
  }
}

function foldersIn(folder, start = "") {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(start))
    .map((entry) => join(folder, entry.name))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) dropTestPrograms(...process.argv.slice(2))
