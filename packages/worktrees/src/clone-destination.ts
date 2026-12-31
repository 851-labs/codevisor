import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { repoIdentityKey } from "@codevisor/api"

import { gitRemoteUrl, isGitWorkTree } from "./git.js"
import { isSafeRelativePath } from "./project-env-files.js"

export const MAX_CLONE_FOLDER_SUFFIX = 50

export interface CloneDestinationRequest {
  readonly name: string
  readonly repoUrl: string
  readonly homeRelativePath: string | undefined
  readonly baseFolder: string
  readonly env: NodeJS.ProcessEnv
}

export interface CloneDestination {
  readonly path: string
  readonly adopt: boolean
}

export const chooseCloneDestination = async (
  request: CloneDestinationRequest
): Promise<CloneDestination | undefined> => {
  const mirrored = await mirroredClone(request)
  if (mirrored !== undefined) return { path: mirrored, adopt: true }

  for (const path of destinationCandidates(request)) {
    if (!existsSync(path)) return { path, adopt: false }
    if (await isCloneOf(path, request.repoUrl, request.env)) return { path, adopt: true }
  }
  return undefined
}

export const sameRepository = (left: string | undefined, right: string): boolean =>
  left !== undefined && (repoIdentityKey(left) ?? left) === (repoIdentityKey(right) ?? right)

const destinationCandidates = (request: CloneDestinationRequest): ReadonlyArray<string> => [
  join(request.baseFolder, request.name),
  ...Array.from({ length: MAX_CLONE_FOLDER_SUFFIX - 1 }, (_, index) =>
    join(request.baseFolder, `${request.name}-${String(index + 2)}`)
  )
]

const mirroredClone = async ({
  homeRelativePath,
  repoUrl,
  env
}: CloneDestinationRequest): Promise<string | undefined> => {
  if (homeRelativePath === undefined || !isSafeRelativePath(homeRelativePath)) return undefined

  const path = join(homedir(), homeRelativePath)
  return (await isCloneOf(path, repoUrl, env)) ? path : undefined
}

const isCloneOf = async (path: string, repoUrl: string, env: NodeJS.ProcessEnv): Promise<boolean> =>
  (await isGitWorkTree(path)) && sameRepository(await gitRemoteUrl(path, env), repoUrl)
