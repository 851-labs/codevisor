import { existsSync, realpathSync } from "node:fs"
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join, posix, relative, sep, win32 } from "node:path"

import type { ProjectEnvFile, ProjectEnvFileContent, ProjectSetupSource } from "@codevisor/api"

import { needsInitialCommit } from "./git-publish.js"
import { runGit } from "./git.js"

export const ENV_FILE_MAX_BYTES = 1024 * 1024

export class EnvFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "EnvFileError"
  }
}

export const isEnvFileName = (name: string): boolean => envFilePattern.test(name)

export const isSafeRelativePath = (path: string): boolean =>
  win32.parse(path).root === "" &&
  !path.includes("\\") &&
  posix.normalize(path) === path &&
  !path.split("/").includes("..")

export type FolderSetupSource = Omit<ProjectSetupSource, "projectId">

export const folderSetupSource = async (
  folderPath: string,
  env?: NodeJS.ProcessEnv
): Promise<FolderSetupSource> => {
  const [envFiles, initialCommit] = await Promise.all([
    listEnvFiles(folderPath, env),
    needsInitialCommit(folderPath, env)
  ])
  const homeRelativePath = relative(homedir(), folderPath).split(sep).join("/")
  return {
    folderPath,
    ...(isSafeRelativePath(homeRelativePath) ? { homeRelativePath } : {}),
    envFiles,
    needsInitialCommit: initialCommit
  }
}

export const listEnvFiles = async (
  folderPath: string,
  env?: NodeJS.ProcessEnv
): Promise<ReadonlyArray<ProjectEnvFile>> => {
  const candidates = envFileCandidates(await untrackedPaths(folderPath, env))
  const files = await Promise.all(candidates.map((path) => envFileAt(folderPath, path)))
  return files.filter((file) => file !== undefined)
}

export const readEnvFiles = async (
  folderPath: string,
  paths: ReadonlyArray<string>,
  env?: NodeJS.ProcessEnv
): Promise<ReadonlyArray<ProjectEnvFileContent>> => {
  const available = new Set((await listEnvFiles(folderPath, env)).map((file) => file.path))
  const unavailable = paths.find((path) => !available.has(path))
  if (unavailable !== undefined)
    throw new EnvFileError(`Not an env file in this project: ${unavailable}`)

  return Promise.all(
    paths.map(async (path) => ({ path, contents: await readFile(join(folderPath, path), "utf8") }))
  )
}

export const writeEnvFiles = async (
  root: string,
  files: ReadonlyArray<ProjectEnvFileContent>
): Promise<void> => {
  const realRoot = realpathSync(root)
  for (const file of files) {
    if (!isSafeRelativePath(file.path))
      throw new EnvFileError(`Env file escapes the project folder: ${file.path}`)
    const target = join(realRoot, file.path)
    await mkdir(dirname(target), { recursive: true })
    if (!insideFolder(realpathSync(dirname(target)), realRoot))
      throw new EnvFileError(`Env file escapes the project folder: ${file.path}`)
    if (!existsSync(target)) await writeFile(target, file.contents, { mode: 0o600 })
  }
}

const ENV_FILE_LIMIT = 200
const envFilePattern = /^(?:\.env(?:\..+)?|\.envrc|\.dev\.vars(?:\..+)?)$/

const untrackedPaths = (folderPath: string, env: NodeJS.ProcessEnv | undefined): Promise<string> =>
  runGit(
    "list-env-files",
    ["ls-files", "--others", "--directory", "--no-empty-directory", "-z"],
    folderPath,
    env,
    { maxBuffer: 4 * 1024 * 1024 }
  ).catch(() => "")

const envFileCandidates = (output: string): ReadonlyArray<string> =>
  output
    .split("\0")
    .filter((path) => path.length > 0 && !path.endsWith("/"))
    .filter((path) => isEnvFileName(basename(path)) && isSafeRelativePath(path))
    .toSorted((left, right) => left.localeCompare(right))
    .slice(0, ENV_FILE_LIMIT)

const envFileAt = async (folderPath: string, path: string): Promise<ProjectEnvFile | undefined> => {
  const stats = await lstat(join(folderPath, path))
  if (!stats.isFile() || stats.size > ENV_FILE_MAX_BYTES) return undefined

  return { path, size: stats.size }
}

const insideFolder = (path: string, folder: string): boolean =>
  `${path}${sep}`.startsWith(`${folder}${sep}`)
