import { writeSync } from "node:fs"
import { crc32 } from "node:zlib"

import { Option, Schema } from "effect"

import { JournaledEvent } from "./journal-records.js"
import { decodeMessage } from "./wire-frames.js"

export const recordFrame = (payload: Buffer): Buffer => {
  const head = Buffer.allocUnsafe(RECORD_HEAD_BYTES)
  head.writeUInt32BE(payload.length, 0)
  head.writeUInt32BE(crc32(payload), 4)
  return Buffer.concat([head, payload])
}

const decodeRecord = Schema.decodeUnknownOption(JournaledEvent)

export interface ParsedRecords {
  readonly records: ReadonlyArray<JournaledEvent>
  readonly validBytes: number
}

export const parseRecords = (bytes: Buffer, before = Number.POSITIVE_INFINITY): ParsedRecords => {
  const records: Array<JournaledEvent> = []
  let offset = 0
  let previous = 0
  while (offset + RECORD_HEAD_BYTES <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + RECORD_HEAD_BYTES + length
    if (end > bytes.length) break
    const payload = bytes.subarray(offset + RECORD_HEAD_BYTES, end)
    if (crc32(payload) !== bytes.readUInt32BE(offset + 4)) break
    const record = decodedRecord(payload)
    if (record === undefined || record.seq <= previous || record.seq >= before) break
    previous = record.seq
    records.push(record)
    offset = end
  }
  return { records, validBytes: offset }
}

const decodedRecord = (payload: Buffer): JournaledEvent | undefined => {
  try {
    return Option.getOrUndefined(decodeRecord(decodeMessage(payload)))
  } catch {
    return undefined
  }
}

export const writeFully = (fd: number, bytes: Buffer): void => {
  let offset = 0
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset)
    if (written === 0) throw new Error("The disk accepted no data")
    offset += written
  }
}

export const RECORD_HEAD_BYTES = 8
