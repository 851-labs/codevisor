import { Option, Schema } from "effect"

import { readJsonStateFile, removeJsonStateFile, writeJsonStateFile } from "../json-state-file.js"

const StorageMoveRecord = Schema.Struct({
  diskId: Schema.String,
  diskName: Schema.String,
  destination: Schema.String,
  previous: Schema.String,
  trustBefore: Schema.optional(Schema.Number)
})
export type StorageMoveRecord = typeof StorageMoveRecord.Type

export interface StorageJournal {
  readonly read: () => StorageMoveRecord | undefined
  readonly write: (record: StorageMoveRecord) => void
  readonly clear: () => void
}

export const makeFileStorageJournal = (path: string): StorageJournal => ({
  read: () => Option.getOrUndefined(decodeRecord(readJsonStateFile(path))),
  write: (record) => writeJsonStateFile(path, record),
  clear: () => removeJsonStateFile(path)
})

export const makeMemoryStorageJournal = (): StorageJournal => {
  let record: StorageMoveRecord | undefined
  return {
    read: () => record,
    write: (next) => {
      record = next
    },
    clear: () => {
      record = undefined
    }
  }
}

const decodeRecord = Schema.decodeUnknownOption(StorageMoveRecord)
