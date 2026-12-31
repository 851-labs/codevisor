import { constants } from "node:fs"
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { runGit } from "./git.js"

export const scratchIndexConfig = ["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false"]

export const heavyGit = { priority: "utility", maxBuffer: 256 * 1024 * 1024 } as const

const codevisorIdentityName = "Codevisor"
const codevisorIdentityEmail = "noreply@codevisor.app"

export interface ScratchIndex {
  readonly indexFile: string
  readonly env: NodeJS.ProcessEnv
}

export const withScratchIndex = async <A>(
  env: NodeJS.ProcessEnv | undefined,
  work: (scratch: ScratchIndex) => Promise<A>
): Promise<A> => {
  const scratchDir = await mkdtemp(join(tmpdir(), "codevisor-index-"))
  const indexFile = join(scratchDir, "index")
  try {
    return await work({
      indexFile,
      env: {
        ...(env ?? process.env),
        GIT_INDEX_FILE: indexFile,
        GIT_AUTHOR_NAME: codevisorIdentityName,
        GIT_AUTHOR_EMAIL: codevisorIdentityEmail,
        GIT_COMMITTER_NAME: codevisorIdentityName,
        GIT_COMMITTER_EMAIL: codevisorIdentityEmail
      }
    })
  } finally {
    /* v8 ignore next */
    await rm(scratchDir, { force: true, recursive: true }).catch(() => undefined)
  }
}

export const copyRealIndex = async (
  dir: string,
  scratch: ScratchIndex,
  env?: NodeJS.ProcessEnv
): Promise<void> => {
  const gitPath = await runGit("index-path", ["rev-parse", "--git-path", "index"], dir, env)
  const realIndex = resolve(dir, gitPath)
  const { mtimeMs } = await stat(realIndex)
  await copyFile(realIndex, scratch.indexFile, constants.COPYFILE_FICLONE)
  await keepIndexAge(scratch.indexFile, mtimeMs)
}

const keepIndexAge = async (indexFile: string, mtimeMs: number): Promise<void> => {
  const wholeSeconds = Math.floor(mtimeMs / 1000)
  await utimes(indexFile, wholeSeconds, wholeSeconds)
}

export const writeWorkingTree = async (
  dir: string,
  scratch: ScratchIndex,
  signal?: AbortSignal
): Promise<string> => {
  const options = { ...heavyGit, signal }
  await runGit("add", [...scratchIndexConfig, "add", "-A"], dir, scratch.env, options)
  return runGit("write-tree", [...scratchIndexConfig, "write-tree"], dir, scratch.env, options)
}

export const seedFromRealIndex = (
  dir: string,
  scratch: ScratchIndex,
  env: NodeJS.ProcessEnv | undefined
): Promise<void> => copyRealIndex(dir, scratch, env).catch(() => undefined)

export const captureWorkingTree = async (
  dir: string,
  scratch: ScratchIndex,
  env: NodeJS.ProcessEnv | undefined,
  signal?: AbortSignal
): Promise<string> => {
  await seedFromRealIndex(dir, scratch, env)
  return writeWorkingTree(dir, scratch, signal)
}
