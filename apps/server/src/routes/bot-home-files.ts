import { constants } from "node:fs"
import { copyFile, mkdir, readdir } from "node:fs/promises"
import { join, posix } from "node:path"

import type { Bot } from "@codevisor/api"

export type BotHome = Pick<Bot, "rootPath" | "projects">

interface HomeEntry {
  readonly path: string
  readonly kind: "file" | "directory"
}

export const copyBotHome = async (
  source: BotHome | undefined,
  root: string
): Promise<Set<string>> => {
  const taken = new Set<string>()
  if (source === undefined) return taken

  for await (const entry of botHomeEntries(source)) {
    const target = join(root, entry.path)
    if (entry.kind === "directory") await mkdir(target)
    else await copyFile(join(source.rootPath, entry.path), target, constants.COPYFILE_EXCL)
    if (!entry.path.includes("/")) taken.add(entry.path.toLowerCase())
  }
  return taken
}

export const botHomeEntries = (source: BotHome): AsyncGenerator<HomeEntry> => {
  const managed = new Set(["AGENTS.md", ...source.projects.map((project) => project.folderName)])
  return entriesUnder(source.rootPath, "", managed)
}

async function* entriesUnder(
  root: string,
  folder: string,
  managed: ReadonlySet<string>
): AsyncGenerator<HomeEntry> {
  for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
    const path = posix.join(folder, entry.name)
    if (managed.has(path)) continue
    if (entry.isFile()) yield { path, kind: "file" }
    if (!entry.isDirectory()) continue

    yield { path, kind: "directory" }
    yield* entriesUnder(root, path, managed)
  }
}
