import {
  closeSync,
  fdatasyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync
} from "node:fs"
import { join } from "node:path"

import type { JournaledEvent } from "./journal-records.js"
import { parseRecords, recordFrame, writeFully } from "./record-frames.js"
import { encodeMessage } from "./wire-frames.js"

export interface LateChat {
  readonly journal: string
  readonly route: string
}

export interface LateEventFiles {
  readonly chats: () => ReadonlyArray<LateChat>
  readonly append: (chat: LateChat, record: JournaledEvent) => "kept" | "full"
  readonly read: (chat: LateChat) => ReadonlyArray<JournaledEvent>
  readonly remove: (chat: LateChat) => void
}

export const openLateEventFiles = (
  directory: string,
  limitBytes = USUAL_LIMIT_BYTES
): LateEventFiles => {
  const pathOf = ({ journal, route }: LateChat): string =>
    join(directory, `${journal}.${encodeURIComponent(route)}${SUFFIX}`)

  return {
    chats: () => {
      const chats = fileNames(directory).flatMap(chatOf)
      for (const chat of chats) dropTornEnd(pathOf(chat))
      return chats
    },
    append: (chat, record) => {
      const path = pathOf(chat)
      const frame = recordFrame(encodeMessage(record))
      const before = sizeOf(path)
      if (before + frame.length > limitBytes) return "full"
      mkdirSync(directory, { recursive: true })
      try {
        appendDurably(path, frame)
      } catch (cause) {
        if (before > 0) truncateSync(path, before)
        else rmSync(path, { force: true })
        throw cause
      }
      return "kept"
    },
    read: (chat) => parseRecords(readFileSync(pathOf(chat))).records,
    remove: (chat) => rmSync(pathOf(chat), { force: true })
  }
}

const USUAL_LIMIT_BYTES = 32 * 1024 * 1024
const SUFFIX = ".events"

const fileNames = (directory: string): ReadonlyArray<string> => {
  try {
    return readdirSync(directory).filter((name) => name.endsWith(SUFFIX))
  } catch {
    return []
  }
}

const chatOf = (name: string): ReadonlyArray<LateChat> => {
  const end = name.indexOf(".")
  const route = decodeURIComponent(name.slice(end + 1, -SUFFIX.length))
  return route === "" ? [] : [{ journal: name.slice(0, end), route }]
}

const sizeOf = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0

const dropTornEnd = (path: string): void => {
  const bytes = readFileSync(path)
  const { validBytes } = parseRecords(bytes)
  if (validBytes < bytes.length) truncateSync(path, validBytes)
}

const appendDurably = (path: string, frame: Buffer): void => {
  const fd = openSync(path, "a", 0o600)
  try {
    writeFully(fd, frame)
    fdatasyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
