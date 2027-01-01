import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { SessionGoal } from "@codevisor/api"
import { Schema } from "effect"

const ControlResult = Schema.Union([
  Schema.Struct({ clientActionId: Schema.String, modeId: Schema.String }),
  Schema.Struct({ clientActionId: Schema.String, goal: SessionGoal })
])

const ChatBinding = Schema.Struct({
  assignmentId: Schema.optionalKey(Schema.String),
  harnessId: Schema.String,
  cwd: Schema.String,
  configSelections: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  modeId: Schema.optionalKey(Schema.String),
  goal: Schema.optionalKey(Schema.NullOr(SessionGoal)),
  controlResults: Schema.optionalKey(Schema.Array(ControlResult)),
  needsRecap: Schema.optionalKey(Schema.Boolean),
  agentSessionId: Schema.optionalKey(Schema.String),
  resumeForUpdate: Schema.optionalKey(Schema.Boolean),
  promptId: Schema.optionalKey(Schema.String)
})
export type ChatBinding = typeof ChatBinding.Type

const BindingsFile = Schema.Struct({
  sealedKeys: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  chats: Schema.Record(Schema.String, ChatBinding),
  handled: Schema.Array(Schema.String)
})
type BindingsFile = typeof BindingsFile.Type

export interface ChatBindings {
  readonly sealedKey: (chatId: string) => string | undefined
  readonly rememberKey: (chatId: string, sealed: string) => void
  readonly get: (chatId: string) => ChatBinding | undefined
  readonly remove: (chatId: string) => void
  readonly set: (chatId: string, binding: ChatBinding) => void
  readonly all: () => ReadonlyArray<readonly [string, ChatBinding]>
  readonly chatOf: (sessionId: string) => ChatBinding | undefined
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
  const keys = new Map(Object.entries(stored.sealedKeys ?? {}))

  const save = (): void => {
    const body: BindingsFile = {
      chats: Object.fromEntries(chats),
      handled: [...handled],
      sealedKeys: Object.fromEntries(keys)
    }
    const temporary = `${path}.${String(process.pid)}.tmp`
    writeFileSync(temporary, JSON.stringify(body), { mode: 0o600 })
    renameSync(temporary, path)
  }

  const chatOf = (sessionId: string): ChatBinding | undefined => {
    const key = sessionId.toLowerCase()
    for (const [chatId, binding] of chats) {
      if (chatId.toLowerCase() === key || binding.agentSessionId?.toLowerCase() === key) {
        return binding
      }
    }
    return undefined
  }

  return {
    sealedKey: (chatId) => keys.get(chatId),
    rememberKey: (chatId, sealed) => {
      keys.set(chatId, sealed)
      save()
    },
    get: (chatId) => chats.get(chatId),
    remove: (chatId) => {
      if (chats.delete(chatId)) save()
    },
    set: (chatId, binding) => {
      chats.set(chatId, binding)
      save()
    },
    all: () => [...chats],
    chatOf,
    cwdOf: (sessionId) => chatOf(sessionId)?.cwd,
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
