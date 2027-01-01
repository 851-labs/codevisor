import { readdir, readFile, realpath, stat } from "node:fs/promises"
import { join } from "node:path"

const defaultEveryMs = 4_000
const sourceFile = /(?<!\.test)\.(?:ts|tsx|mjs|css|json)$/

export interface SourceRebuilds {
  readonly stop: () => void
}

export async function rebuildOnChange(options: {
  readonly folders: ReadonlyArray<string>
  readonly build: () => Promise<unknown>
  readonly failed: (error: unknown) => void
  readonly everyMs?: number
}): Promise<SourceRebuilds> {
  let isStopped = false
  let timer: NodeJS.Timeout | undefined
  let built = await stateOf(options.folders)

  const look = async () => {
    const found = await stateOf(options.folders)
    if (found !== built && !isStopped) {
      built = found
      await options.build().catch(options.failed)
    }
    if (!isStopped) schedule()
  }
  const schedule = () => {
    timer = setTimeout(() => void look(), options.everyMs ?? defaultEveryMs)
    timer.unref()
  }
  schedule()
  return {
    stop: () => {
      isStopped = true
      clearTimeout(timer)
    }
  }
}

export async function workspaceSources(
  repoRoot: string,
  apps: ReadonlyArray<string>
): Promise<Array<string>> {
  const folders = new Set<string>()
  const visit = async (folder: string): Promise<void> => {
    if (folders.has(folder)) return

    folders.add(folder)
    for (const name of await workspaceDependencies(folder)) {
      const found = await realpath(join(folder, "node_modules", name)).catch(() => undefined)
      if (found !== undefined) await visit(found)
    }
  }
  for (const app of apps) await visit(await realpath(join(repoRoot, app)))
  return [...folders].map((folder) => join(folder, "src"))
}

async function workspaceDependencies(folder: string): Promise<Array<string>> {
  const text = await readFile(join(folder, "package.json"), "utf8").catch(() => "{}")
  const manifest: unknown = JSON.parse(text)
  if (typeof manifest !== "object" || manifest === null || !("dependencies" in manifest)) return []

  return Object.entries(manifest.dependencies ?? {})
    .filter(([, version]) => String(version).startsWith("workspace:"))
    .map(([name]) => name)
}

async function stateOf(folders: ReadonlyArray<string>): Promise<string> {
  const states = await Promise.all(folders.map(folderState))
  return states.join("\n")
}

async function folderState(folder: string): Promise<string> {
  const names = await readdir(folder, { recursive: true }).catch(() => [])
  const sources = names.filter((name) => sourceFile.test(name)).toSorted()
  const times = await Promise.all(
    sources.map(async (name) => {
      const info = await stat(join(folder, name)).catch(() => undefined)
      return `${name} ${info?.mtimeMs} ${info?.size}`
    })
  )
  return times.join("\n")
}
