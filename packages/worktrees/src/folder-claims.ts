import { mkdir, readdir, rmdir } from "node:fs/promises"
import { join } from "node:path"

import { availableDevelopmentWorktreeName } from "./food-worktree-names.js"
import { availableProductionWorktreeName, availableWorktreeName } from "./worktree-names.js"

export type FolderNaming =
  | { readonly style: "production" | "development" }
  | { readonly base: string }

export interface FolderClaim {
  readonly root: string
  readonly alsoTakenIn: ReadonlyArray<string>
  readonly takenNames?: ReadonlyArray<string>
  readonly naming: FolderNaming
}

const claimAttempts = 100

export const availableFolderName = (naming: FolderNaming, taken: ReadonlySet<string>): string => {
  if ("base" in naming) return availableWorktreeName(naming.base, taken)
  if (naming.style === "development") return availableDevelopmentWorktreeName(taken)
  return availableProductionWorktreeName(taken)
}

export const claimNamedFolder = async (claim: FolderClaim): Promise<string | undefined> => {
  await mkdir(claim.root, { recursive: true })
  const listed = await Promise.all([claim.root, ...claim.alsoTakenIn].map(namesIn))
  const taken = new Set([...listed.flat(), ...(claim.takenNames ?? [])])
  for (let attempt = 0; attempt < claimAttempts; attempt += 1) {
    const candidate = availableFolderName(claim.naming, taken)
    if (await claimed(join(claim.root, candidate))) return candidate
    taken.add(candidate)
  }
  return undefined
}

export const removeEmptyDirectory = async (path: string): Promise<void> => {
  await rmdir(path)
}

const namesIn = (directory: string): Promise<ReadonlyArray<string>> =>
  readdir(directory).catch(() => [])

const claimed = (path: string): Promise<boolean> =>
  mkdir(path).then(
    () => true,
    () => false
  )
