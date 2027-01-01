import { execFile } from "node:child_process"
import { opendir, stat } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import { promisify } from "node:util"

import { gitExecutable } from "@codevisor/worktrees"

async function ignoredPaths(root: string, signal?: AbortSignal) {
  try {
    const { stdout } = await promisify(execFile)(
      gitExecutable(),
      ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", "."],
      { cwd: root, signal, maxBuffer: 16 * 1024 * 1024, windowsHide: true }
    )
    return new Set(
      stdout
        .split("\0")
        .filter(Boolean)
        .map((path) => resolve(root, path))
    )
  } catch (error) {
    signal?.throwIfAborted()
    const code =
      typeof error === "object" && error !== null && "code" in error ? error.code : undefined
    if (code === "ENOENT" || code === 128) {
      return new Set<string>()
    }
    throw error
  }
}

export interface FileSearchEntry {
  name: string
  path: string
  isDirectory: boolean
  isSymbolicLink: boolean
}

export async function searchFileEntries(
  root: string,
  query: string,
  options: { signal?: AbortSignal; maxResults?: number; maxEntries?: number } = {}
) {
  const needle = query.trim().toLowerCase()
  const entries: FileSearchEntry[] = []
  let truncated = false
  let skippedDirectories = 0
  if (!needle) return { path: root, entries, truncated, skippedDirectories }
  const ignored = await ignoredPaths(root, options.signal)
  const pending = [root]
  const maxResults = options.maxResults ?? 500
  const maxEntries = options.maxEntries ?? 100_000
  let visited = 0
  search: while (pending.length > 0) {
    options.signal?.throwIfAborted()
    const directory = pending.shift()!
    try {
      const handle = await opendir(directory)
      for await (const entry of handle) {
        options.signal?.throwIfAborted()
        if (entry.name.toLowerCase() === ".git" || ignored.has(resolve(directory, entry.name)))
          continue
        if (++visited > maxEntries) {
          truncated = true
          break search
        }
        const path = join(directory, entry.name)
        if (entry.isDirectory()) {
          pending.push(path)
          continue
        }
        if (!relative(root, path).toLowerCase().includes(needle)) continue
        let isFile = entry.isFile()
        if (entry.isSymbolicLink()) {
          try {
            isFile = (await stat(path)).isFile()
          } catch {
            continue
          }
        }
        if (!isFile) continue
        if (entries.length === maxResults) {
          truncated = true
          break search
        }
        entries.push({
          name: entry.name,
          path,
          isDirectory: false,
          isSymbolicLink: entry.isSymbolicLink()
        })
      }
    } catch (error) {
      options.signal?.throwIfAborted()
      if (directory === root) throw error
      skippedDirectories++
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path, "en", { numeric: true }))
  return { path: root, entries, truncated, skippedDirectories }
}
