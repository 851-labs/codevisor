import { execFile } from "node:child_process"
import { mkdir, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import {
  incomingFolder,
  leaveReturnLink,
  pointGitLinksAt,
  prepareIncoming,
  recoverStorage,
  removeTree,
  storagePlace,
  switchStorage,
  type RunCopyJob
} from "@codevisor/worktrees"

export interface StorageFiles {
  readonly measure: (signal: AbortSignal) => Promise<number>
  readonly mark: () => Promise<number>
  readonly copy: (pass: CopyPass) => Promise<void>
  readonly switchTo: (
    destination: string,
    trustBefore: number,
    beforeSwitch: () => Promise<void>
  ) => Promise<void>
  readonly removePrevious: (previous: string) => Promise<void>
  readonly discard: (destination: string) => Promise<void>
}

export interface CopyPass {
  readonly destination: string
  readonly trustBefore: number
  readonly signal?: AbortSignal
  readonly onBytes?: (bytes: number) => void
}

export const makeStorageFiles = (root: string, runCopyJob: RunCopyJob): StorageFiles => {
  const source = (): string => storagePlace(root).folder

  const copy = async ({ destination, trustBefore, signal, onBytes }: CopyPass): Promise<void> => {
    const incoming = await prepareIncoming(destination)
    const job = { kind: "copy", source: source(), destination: incoming, trustBefore } as const
    await runCopyJob(job, { signal, onBytes })
  }

  return {
    measure: (signal) => runCopyJob({ kind: "measure", source: source() }, { signal }),
    mark: async () => {
      await mkdir(source(), { recursive: true })
      return changeTimeNow(source())
    },
    copy,
    switchTo: async (destination, trustBefore, beforeSwitch) => {
      const place = storagePlace(root)
      if (place.linked) await pointGitLinksAt(place.folder, root)
      await copy({ destination, trustBefore })
      await flushDisks()
      await beforeSwitch()
      await switchOrGoBack(root, destination)
    },
    removePrevious: (previous) => leaveReturnLink(previous, root),
    discard: (destination) => removeTree(incomingFolder(destination))
  }
}

const switchOrGoBack = async (root: string, destination: string): Promise<void> => {
  try {
    await switchStorage({ root, destination })
  } catch (cause) {
    await recoverStorage(root, destination)
    throw cause
  }
}

const markerName = ".storage-marker"

const changeTimeNow = async (folder: string): Promise<number> => {
  const marker = join(folder, markerName)
  await writeFile(marker, "")
  const { ctimeMs } = await stat(marker)
  await rm(marker, { force: true })
  return ctimeMs
}

const flushDisks = async (): Promise<void> => {
  if (process.platform !== "win32") await promisify(execFile)("sync")
}
