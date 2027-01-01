import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"

export interface InstallFsOperations {
  readonly exists: (path: string) => boolean
  readonly makeDirectory: (path: string) => void
  readonly rename: (from: string, to: string) => void
  readonly removeRecursive: (path: string) => void
}

export const defaultInstallFsOperations: InstallFsOperations = {
  exists: existsSync,
  makeDirectory: (path) => mkdirSync(path, { recursive: true }),
  rename: renameSync,
  removeRecursive: (path) => rmSync(path, { recursive: true, force: true })
}

export const resolveInstallRoot = (entrypoint: string | undefined): string | undefined => {
  if (entrypoint === undefined || entrypoint.length === 0) {
    return undefined
  }
  const root = dirname(entrypoint)
  const marks = [join(root, "VERSION"), join(root, "main.js"), join(root, "bin", "node")]
  return marks.every((mark) => existsSync(mark)) ? root : undefined
}

export type RestartPlan =
  | { readonly kind: "systemd"; readonly unit: string; readonly userManager: boolean }
  | { readonly kind: "handoff" }

export const planRestart = (env: NodeJS.ProcessEnv, effectiveUid: number): RestartPlan => {
  const invocationId = env.INVOCATION_ID ?? ""
  if (invocationId.length === 0) {
    return { kind: "handoff" }
  }
  return {
    kind: "systemd",
    unit: "codevisor-server.service",
    userManager: effectiveUid !== 0
  }
}

export const stagedRuntime = (installRoot: string): string => `${installRoot}.next`

export const stageRuntime = async (options: {
  readonly installRoot: string
  readonly extract: (destination: string) => Promise<void>
  readonly fs?: InstallFsOperations
}): Promise<string> => {
  const fs = options.fs ?? defaultInstallFsOperations
  const next = stagedRuntime(options.installRoot)

  fs.removeRecursive(next)
  fs.makeDirectory(next)
  try {
    await extractComplete(fs, next, options.extract)
  } catch (error) {
    fs.removeRecursive(next)
    throw error
  }
  return next
}

export const replaceRuntime = (
  installRoot: string,
  fs: InstallFsOperations = defaultInstallFsOperations
): void => {
  const previous = `${installRoot}.previous`

  fs.removeRecursive(previous)
  fs.rename(installRoot, previous)
  try {
    fs.rename(stagedRuntime(installRoot), installRoot)
  } catch (error) {
    fs.rename(previous, installRoot)
    throw error
  }
  fs.removeRecursive(previous)
}

const extractComplete = async (
  fs: InstallFsOperations,
  destination: string,
  extract: (destination: string) => Promise<void>
): Promise<void> => {
  await extract(destination)
  if (!fs.exists(join(destination, "main.js")) || !fs.exists(join(destination, "bin", "node"))) {
    throw new Error(`Extracted runtime at ${destination} is incomplete`)
  }
}
