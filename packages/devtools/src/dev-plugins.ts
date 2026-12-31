import { readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"

import { runHeavyCommand } from "./commands.ts"
import { pathExists } from "./files.ts"

type Environment = Readonly<Record<string, string | undefined>>

const pluginsRoot = "plugins"
const serverFile = "server.json"
const pluginMetaKey = "dev.codevisor/plugin"
const outputDirectory = "dist"
const buildInfoFile = "tsconfig.tsbuildinfo"

export async function buildBundledPlugins(
  repoRoot: string,
  environment: Environment
): Promise<void> {
  const plugins = await bundledPlugins(repoRoot)
  if (plugins.length === 0) return

  console.log(`\nBuilding the bundled plugins the dev server launches: ${plugins.join(", ")}`)
  const started = Date.now()
  const repaired = await discardOrphanedBuildInfo(repoRoot)
  await runHeavyCommand(
    join(repoRoot, "node_modules", ".bin", "turbo"),
    turboBuildArguments(plugins, repaired.length > 0),
    { cwd: repoRoot, env: environment }
  )
  console.log(`Bundled plugins are built (${secondsSince(started)}).`)
}

export async function bundledPlugins(repoRoot: string): Promise<ReadonlyArray<string>> {
  const root = join(repoRoot, pluginsRoot)
  const declared = await Promise.all(
    (await pluginDirectories(root)).map((directory) => bundledBy(root, directory))
  )
  const plugins = declared.filter((plugin) => plugin !== undefined).toSorted()
  await Promise.all(plugins.map((plugin) => requirePackage(root, plugin)))
  return plugins
}

export async function discardOrphanedBuildInfo(repoRoot: string): Promise<ReadonlyArray<string>> {
  const root = join(repoRoot, pluginsRoot)
  const directories = await pluginDirectories(root)
  const orphaned = await Promise.all(
    directories.map(async (directory) => hasOrphanedBuildInfo(join(root, directory)))
  )
  const stale = directories.filter((_, index) => orphaned[index])
  await Promise.all(stale.map((directory) => rm(join(root, directory, buildInfoFile))))
  if (stale.length > 0) console.log(`Rebuilding ${stale.join(", ")}: dist was deleted.`)
  return stale
}

function turboBuildArguments(
  plugins: ReadonlyArray<string>,
  force: boolean
): ReadonlyArray<string> {
  return [
    "run",
    "build",
    ...plugins.map((plugin) => `--filter=./${pluginsRoot}/${plugin}`),
    "--output-logs=errors-only",
    ...(force ? ["--force"] : [])
  ]
}

async function hasOrphanedBuildInfo(directory: string): Promise<boolean> {
  const [buildInfo, output] = await Promise.all([
    pathExists(join(directory, buildInfoFile)),
    pathExists(join(directory, outputDirectory))
  ])
  return buildInfo && !output
}

async function pluginDirectories(root: string): Promise<ReadonlyArray<string>> {
  if (!(await pathExists(root))) return []

  const entries = await readdir(root, { withFileTypes: true })
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

async function bundledBy(root: string, directory: string): Promise<string | undefined> {
  const path = join(root, directory, serverFile)
  if (!(await pathExists(path))) return undefined

  const bundled = pluginMeta(JSON.parse(await readFile(path, "utf8")))?.bundled
  return typeof bundled === "string" ? bundled : undefined
}

async function requirePackage(root: string, plugin: string): Promise<void> {
  if (await pathExists(join(root, plugin, "package.json"))) return

  throw new Error(`The bundled plugin ${plugin} has no ${pluginsRoot}/${plugin}/package.json`)
}

function pluginMeta(server: unknown): Record<string, unknown> | undefined {
  if (!isRecord(server) || !isRecord(server._meta)) return undefined

  const meta = server._meta[pluginMetaKey]
  return isRecord(meta) ? meta : undefined
}

function secondsSince(started: number): string {
  return `${((Date.now() - started) / 1000).toFixed(1)}s`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object"
}
