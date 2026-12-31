import { readFile, rename, stat, writeFile } from "node:fs/promises"

export interface SavedCopy {
  readonly bytes: number
  readonly savedAt: number
}

export const savedCopyAt = async (path: string): Promise<SavedCopy> => {
  const { size, mtimeMs } = await stat(path)
  return { bytes: size, savedAt: Math.floor(mtimeMs / 1000) }
}

export const isSameCopy = (left: SavedCopy, right: SavedCopy): boolean =>
  left.bytes === right.bytes && left.savedAt === right.savedAt

export const rememberedCopies = async (database: string): Promise<ReadonlyArray<SavedCopy>> => {
  try {
    const saved: unknown = JSON.parse(await readFile(recordPath(database), "utf8"))
    return Array.isArray(saved) ? saved.filter(isSavedCopy) : []
  } catch {
    return []
  }
}

export const rememberCopies = async (
  database: string,
  copies: ReadonlyArray<SavedCopy>
): Promise<void> => {
  const path = recordPath(database)
  await writeFile(`${path}.next`, JSON.stringify(copies))
  await rename(`${path}.next`, path)
}

const recordPath = (database: string): string => `${database}.copies.json`

const isSavedCopy = (value: unknown): value is SavedCopy =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "bytes") === "number" &&
  typeof Reflect.get(value, "savedAt") === "number"
