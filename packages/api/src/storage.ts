import { Schema } from "effect"

export const StorageDiskInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["internal", "external", "network"]),
  folder: Schema.String,
  freeBytes: Schema.optional(Schema.Number)
})
export type StorageDiskInfo = typeof StorageDiskInfo.Type

export const StorageMove = Schema.Struct({
  state: Schema.Literals(["copying", "switching", "cleaning"]),
  diskId: Schema.String,
  copiedBytes: Schema.Number,
  totalBytes: Schema.Number
})
export type StorageMove = typeof StorageMove.Type

export const MachineStorage = Schema.Struct({
  diskId: Schema.String,
  connected: Schema.Boolean,
  disks: Schema.Array(StorageDiskInfo),
  move: Schema.optional(StorageMove),
  failure: Schema.optional(Schema.String)
})
export type MachineStorage = typeof MachineStorage.Type

export const MoveStorageRequest = Schema.Struct({ diskId: Schema.String })
export type MoveStorageRequest = typeof MoveStorageRequest.Type
