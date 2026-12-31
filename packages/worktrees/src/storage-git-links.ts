import { readFile, readdir, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

export const pointGitLinksAt = async (from: string, root: string): Promise<void> => {
  const move = (path: string): string =>
    isInside(path, from) ? root + path.slice(from.length) : path

  for (const checkout of await worktreeFolders(from)) {
    const admin = await relinkFile(join(checkout, ".git"), "gitdir: ", move)
    if (admin === undefined) continue
    await relinkFile(join(admin, "gitdir"), "", move)
  }
}

const isInside = (path: string, folder: string): boolean => path.startsWith(`${folder}/`)

const worktreeFolders = async (root: string): Promise<ReadonlyArray<string>> => {
  const holders = [root, join(root, "worktrees.noindex")]
  const projects = (await Promise.all(holders.map(subfolders))).flat()
  return (await Promise.all(projects.map(subfolders))).flat()
}

const subfolders = async (folder: string): Promise<ReadonlyArray<string>> => {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name))
}

const relinkFile = async (
  file: string,
  prefix: string,
  move: (path: string) => string
): Promise<string | undefined> => {
  const content = await readFile(file, "utf8").catch(() => undefined)
  if (content === undefined || !content.startsWith(prefix)) return undefined

  const linked = resolve(dirname(file), content.slice(prefix.length).trim())
  const moved = move(linked)
  if (moved !== linked) await writeFile(file, `${prefix}${moved}\n`)
  return linked
}
