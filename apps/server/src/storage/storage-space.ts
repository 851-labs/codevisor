import type { StorageDisk } from "@codevisor/worktrees"

const headroom = 1.05
const gigabyte = 1_000_000_000

export const notEnoughSpace = (disk: StorageDisk, totalBytes: number): string | undefined => {
  if (disk.freeBytes === undefined || disk.freeBytes >= totalBytes * headroom) return undefined

  const needed = gigabytes(totalBytes * headroom)
  return `“${disk.name}” doesn’t have enough space. Your files need ${needed}, and ${gigabytes(disk.freeBytes)} is free.`
}

const gigabytes = (bytes: number): string => `${(bytes / gigabyte).toFixed(1)} GB`
