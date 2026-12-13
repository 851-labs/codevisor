import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { Schema } from "effect"

const ChatBinding = Schema.Struct({
  harnessId: Schema.String,
  cwd: Schema.String,
  configSelections: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  agentSessionId: Schema.optionalKey(Schema.String),
  promptId: Schema.optionalKey(Schema.String)
})
export type ChatBinding = typeof ChatBinding.Type

const BindingsFile = Schema.Struct({
  chats: Schema.Record(Schema.String, ChatBinding),
  handled: Schema.Array(Schema.String)
})
type BindingsFile = typeof BindingsFile.Type

export interface ChatBindings {
  readonly get: (chatId: string) => ChatBinding | undefined
  readonly set: (chatId: string, binding: ChatBinding) => void
  readonly all: () => ReadonlyArray<readonly [string, ChatBinding]>
  readonly cwdOf: (sessionId: string) => string | undefined
  readonly handled: (commandKey: string) => boolean
  readonly markHandled: (commandKey: string) => void
}

const HANDLED_LIMIT = 2_000

const decodeFile = Schema.decodeUnknownOption(BindingsFile)

const readFile = (path: string): BindingsFile => {
  try {
    const decoded = decodeFile(JSON.parse(readFileSync(path, "utf8")))
    if (decoded._tag === "Some") return decoded.value
  } catch {
    return { chats: {}, handled: [] }
  }
  return { chats: {}, handled: [] }
}

export const openChatBindings = (dataDir: string): ChatBindings => {
  const path = join(dataDir, "chats.json")
  mkdirSync(dirname(path), { recursive: true })
  const stored = readFile(path)
  const chats = new Map(Object.entries(stored.chats))
  const handled = new Set(stored.handled)

  const save = (): void => {
    const body: BindingsFile = { chats: Object.fromEntries(chats), handled: [...handled] }
    const temporary = `${path}.${String(process.pid)}.tmp`
    writeFileSync(temporary, JSON.stringify(body))
    renameSync(temporary, path)
  }

  return {
    get: (chatId) => chats.get(chatId),
    set: (chatId, binding) => {
      chats.set(chatId, binding)
      save()
    },
    all: () => [...chats],
    cwdOf: (sessionId) => {
      const key = sessionId.toLowerCase()
      for (const [chatId, binding] of chats) {
        if (chatId.toLowerCase() === key || binding.agentSessionId?.toLowerCase() === key) {
          return binding.cwd
        }
      }
      return undefined
    },
    handled: (commandKey) => handled.has(commandKey),
    markHandled: (commandKey) => {
      handled.add(commandKey)
      for (const oldest of handled) {
        if (handled.size <= HANDLED_LIMIT) break
        handled.delete(oldest)
      }
      save()
    }
  }
}
