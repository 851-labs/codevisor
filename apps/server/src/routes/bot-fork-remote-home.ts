import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"

import { decode, type Bot, type BotHomeEntry } from "@codevisor/api"
import { Schema } from "effect"

import { IMPORT_CHUNK_BYTES } from "./bot-fork-remote-files.js"
import type { ImportSender } from "./bot-fork-remote.js"
import { botHomeEntries } from "./bot-home-files.js"

export const sendBotHome = async (source: Bot, send: ImportSender): Promise<string | undefined> => {
  let token: string | undefined
  for await (const entries of homeBatches(source)) {
    token = decode(Schema.String)(await send({ action: "home", token, entries }))
  }
  return token
}

const maxBatchEntries = 256

async function* homeBatches(source: Bot): AsyncGenerator<ReadonlyArray<BotHomeEntry>> {
  let batch: Array<BotHomeEntry> = []
  let size = 0
  for await (const entry of homeChunks(source)) {
    const bytes = entry.kind === "file" ? Buffer.byteLength(entry.data, "base64") : 0
    if (size + bytes > IMPORT_CHUNK_BYTES || batch.length >= maxBatchEntries) {
      yield batch
      batch = []
      size = 0
    }
    batch.push(entry)
    size += bytes
  }
  if (batch.length > 0) yield batch
}

async function* homeChunks(source: Bot): AsyncGenerator<BotHomeEntry> {
  const buffer = Buffer.allocUnsafe(IMPORT_CHUNK_BYTES)
  for await (const entry of botHomeEntries(source)) {
    if (entry.kind === "directory") yield { kind: "directory", path: entry.path }
    else yield* fileChunks(source.rootPath, entry.path, buffer)
  }
}

async function* fileChunks(
  root: string,
  path: string,
  buffer: Buffer
): AsyncGenerator<BotHomeEntry> {
  const file = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const { mode, size } = await file.stat()
    let offset = 0
    do {
      const length = Math.min(buffer.length, size - offset)
      const { bytesRead } = await file.read(buffer, 0, length, offset)
      if (bytesRead < length) throw new Error(`Could not read ${path} while forking the bot`)
      const data = buffer.toString("base64", 0, bytesRead)
      const last = offset + bytesRead === size
      yield { kind: "file", path, offset, data, mode: last ? mode & 0o777 : undefined }
      offset += bytesRead
    } while (offset < size)
  } finally {
    await file.close()
  }
}
