import { lstat, readdir } from "node:fs/promises"
import { join } from "node:path"

const concurrentDirectories = 16

export type VisitDirectory = (relative: string) => Promise<ReadonlyArray<string>>

export const drainDirectories = async (
  first: string,
  visit: VisitDirectory,
  signal?: AbortSignal
): Promise<void> => {
  const waiting = [first]
  const running = new Set<Promise<void>>()

  const start = (relative: string): void => {
    const visiting = visit(relative).then((children) => {
      for (const child of children) waiting.push(child)
      running.delete(visiting)
    })
    running.add(visiting)
  }

  try {
    while (waiting.length > 0 || running.size > 0) {
      signal?.throwIfAborted()
      while (waiting.length > 0 && running.size < concurrentDirectories) start(waiting.pop()!)
      await Promise.race(running)
    }
  } finally {
    await Promise.allSettled(running)
  }
}

export const treeBytes = async (root: string, signal?: AbortSignal): Promise<number> => {
  const counted = new Set<string>()
  let total = 0

  const count = async (path: string): Promise<boolean> => {
    const stats = await lstat(path).catch(() => undefined)
    if (stats === undefined) return false
    if (stats.isDirectory()) return true
    if (stats.nlink > 1) {
      const inode = `${String(stats.dev)}:${String(stats.ino)}`
      if (counted.has(inode)) return false
      counted.add(inode)
    }
    total += stats.size
    return false
  }

  await drainDirectories(
    "",
    async (relative) => {
      const children: string[] = []
      const names = await readdir(join(root, relative)).catch(() => [])
      for (const name of names) {
        if (await count(join(root, relative, name))) children.push(join(relative, name))
      }
      return children
    },
    signal
  )
  return total
}
