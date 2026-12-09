import {
  access,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile
} from "node:fs/promises"
import { dirname } from "node:path"

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function directoryIsEmpty(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length === 0
  } catch (error) {
    if (isMissing(error)) return true
    throw error
  }
}

export function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

export async function pointLinkAt(link: string, target: string): Promise<void> {
  if ((await readlink(link).catch(() => undefined)) === target) return

  await mkdir(dirname(link), { recursive: true })
  await rm(link, { recursive: true, force: true })
  await symlink(target, link)
}

export async function writeIfChanged(path: string, contents: string): Promise<void> {
  if ((await readFile(path, "utf8").catch(() => undefined)) === contents) return

  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents)
}
