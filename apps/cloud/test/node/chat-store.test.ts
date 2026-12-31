import { EventKind } from "@codevisor/api"
import { applyChatBatch, noPlatformWork } from "@codevisor/chat-core"
import {
  agentStatus,
  messageAgent,
  conformanceScript,
  emptyMemoryChat,
  memoryChatRows,
  normalizedChatDump,
  projectChatEvent,
  renderChatItem,
  type ChatEventRow,
  type ChatRows,
  type MemoryChat,
  type SessionValue
} from "@codevisor/chat-store"
import {
  chatAddress,
  chatCipher,
  ChatKeyRejected,
  type ChatCipher
} from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudDatabase } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, eq } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"

import { settleCloudChats } from "../../src/chats/chat-settle.ts"
import { cloudAgentHost } from "../../src/chats/cloud-agent-host.ts"
import { cloudChatStore } from "../../src/chats/cloud-chat-store.ts"
import {
  decodeChatValues,
  isItemRow,
  postgresChatRows
} from "../../src/chats/postgres-chat-rows.ts"
import { freshDatabase } from "./node-database.ts"

const createdAt = "2026-01-01T00:00:00.000Z"

const isEventKind = Schema.is(EventKind)

const sessionValues: ReadonlySet<string> = new Set([
  "sessionPlan",
  "pendingQuestion",
  "backgroundTasks",
  "goalState",
  "lastEventAt"
])

const isSessionValue = (name: string): name is SessionValue => sessionValues.has(name)

const play = (rows: ChatRows, events: typeof conformanceScript) =>
  Effect.gen(function* () {
    for (const { kind, payload } of events) {
      const revision = yield* rows.nextRevision
      const event: ChatEventRow = {
        session_id: rows.chatId,
        revision,
        global_event_id: null,
        server_id: "sandbox",
        kind,
        created_at: createdAt,
        payload: JSON.stringify(payload),
        chat_item_id: null
      }
      yield* rows.insertEvent(event)
      yield* projectChatEvent(rows, event)
    }
  })

const setUp = async () => {
  const { connection } = await freshDatabase()
  const db = connection.db
  const userId = `user-${crypto.randomUUID()}`
  await db.insert(schema.user).values({ id: userId, name: "Chat", email: `${userId}@example.test` })
  const chatId = crypto.randomUUID()
  await db.insert(schema.cloudChat).values({ chatId, userId, deviceId: "sandbox-1", updatedAt: 0 })
  const cipher = await chatCipher(crypto.getRandomValues(new Uint8Array(32)))
  return { db, chatId, cipher }
}

const applyBatch = (
  db: CloudDatabase,
  cipher: ChatCipher,
  chatId: string,
  events: typeof conformanceScript
) =>
  db.transaction(async (tx) => {
    const [record] = await tx
      .select()
      .from(schema.cloudChat)
      .where(eq(schema.cloudChat.chatId, chatId))
      .for("update")
    const rows = postgresChatRows(tx, cipher, record!)
    await Effect.runPromise(Effect.andThen(play(rows, events), rows.flush))
  })

const load = async (db: CloudDatabase, cipher: ChatCipher, chatId: string): Promise<MemoryChat> => {
  const chat = emptyMemoryChat()
  const open = (address: ReadonlyArray<string | number>, sealed: string) =>
    cipher.open(chatAddress(chatId, ...address), sealed)
  const where = (table: { readonly chatId: PgColumn }) => eq(table.chatId, chatId)
  const [record] = await db.select().from(schema.cloudChat).where(where(schema.cloudChat))
  chat.state = { nextPosition: record!.nextPosition, currentItemId: record!.currentItemId }
  chat.revision = record!.revision
  if (record!.sealedValues !== null) {
    const stored = decodeChatValues(await open(["values"], record!.sealedValues))
    for (const [name, value] of Object.entries(stored.values)) {
      if (isSessionValue(name)) chat.values.set(name, value ?? null)
    }
    chat.usage = stored.usage
  }
  for (const row of await db
    .select()
    .from(schema.cloudChatItem)
    .where(where(schema.cloudChatItem))) {
    const item: unknown = JSON.parse(await open(["item", row.itemId], row.sealed))
    if (isItemRow(item)) chat.items.set(row.itemId, item)
  }
  for (const row of await db
    .select()
    .from(schema.cloudChatPart)
    .where(where(schema.cloudChatPart))) {
    chat.parts.set(`${row.itemId}\u0000${row.kind}`, {
      text: await open(["part", row.itemId, row.kind], row.sealed),
      revision: row.revision
    })
  }
  for (const row of await db
    .select()
    .from(schema.cloudChatRoute)
    .where(where(schema.cloudChatRoute))) {
    chat.routes.set(row.routeKey, row.itemId)
  }
  for (const row of await db
    .select()
    .from(schema.cloudChatEntry)
    .where(where(schema.cloudChatEntry))) {
    chat.entries.set(`${row.itemId}\u0000${row.entryKey}`, {
      itemId: row.itemId,
      key: row.entryKey,
      position: row.position,
      revision: row.revision,
      parentId: row.parentId,
      category: row.category,
      phase: row.phase,
      textLength: row.textLength,
      payload: await open(["entry", row.itemId, row.entryKey], row.sealed)
    })
  }
  for (const row of await db
    .select()
    .from(schema.cloudChatHead)
    .where(where(schema.cloudChatHead))) {
    chat.heads.set(`${row.itemId}\u0000${row.parentId}`, row.entryKey)
  }
  const chunks = await db
    .select()
    .from(schema.cloudChatTextChunk)
    .where(where(schema.cloudChatTextChunk))
    .orderBy(asc(schema.cloudChatTextChunk.position))
  for (const row of chunks) {
    const key = `${row.itemId}\u0000${row.entryKey}`
    chat.chunks.set(key, [
      ...(chat.chunks.get(key) ?? []),
      {
        position: row.position,
        charOffset: row.charOffset,
        text: await open(["chunk", row.itemId, row.entryKey, row.position], row.sealed)
      }
    ])
  }
  for (const row of await db
    .select()
    .from(schema.cloudChatBodyField)
    .where(where(schema.cloudChatBodyField))) {
    const bodyChunks = await db
      .select()
      .from(schema.cloudChatBodyChunk)
      .where(where(schema.cloudChatBodyChunk))
      .orderBy(asc(schema.cloudChatBodyChunk.position))
    const mine = bodyChunks.filter(
      (chunk) =>
        chunk.itemId === row.itemId && chunk.entryKey === row.entryKey && chunk.field === row.field
    )
    chat.bodies.set(`${row.itemId}\u0000${row.entryKey}\u0000${row.field}`, {
      field: {
        field: row.field,
        revision: row.revision,
        encoding: row.encoding === "json" ? "json" : "text",
        sizeBytes: row.sizeBytes
      },
      chunks: await Promise.all(
        mine.map((chunk) =>
          open(["body", row.itemId, row.entryKey, row.field, chunk.position], chunk.sealed)
        )
      )
    })
  }
  for (const row of await db
    .select()
    .from(schema.cloudChatSessionState)
    .where(where(schema.cloudChatSessionState))) {
    chat.sessionState.set(row.stateKey, {
      revision: row.revision,
      payload: await open(["state", row.stateKey], row.sealed)
    })
  }
  const events = await db
    .select()
    .from(schema.cloudChatEvent)
    .where(where(schema.cloudChatEvent))
    .orderBy(asc(schema.cloudChatEvent.revision))
  for (const row of events) {
    const sealed = JSON.parse(await open(["event", row.revision], row.sealed))
    chat.events.push({
      session_id: chatId,
      revision: row.revision,
      global_event_id: null,
      server_id: sealed.serverId,
      kind: isEventKind(row.kind) ? row.kind : "session.output",
      created_at: row.createdAt,
      payload: sealed.payload,
      chat_item_id: row.chatItemId
    })
  }
  return chat
}

describe("the cloud's encrypted chat rows", () => {
  it("store a scripted chat exactly as the reference backend does, batch by batch", async () => {
    const { db, chatId, cipher } = await setUp()
    for (let start = 0; start < conformanceScript.length; start += 5) {
      await applyBatch(db, cipher, chatId, conformanceScript.slice(start, start + 5))
    }
    const reference = emptyMemoryChat()
    Effect.runSync(play(memoryChatRows(reference, chatId), conformanceScript))

    const stored = await load(db, cipher, chatId)
    expect(stored.items.size).toBe(7)
    expect(stored.events).toHaveLength(conformanceScript.length)
    expect(normalizedChatDump(stored)).toEqual(normalizedChatDump(reference))
  })

  it("keeps content unreadable without the chat key, and bound to the row it was written for", async () => {
    const { db, chatId, cipher } = await setUp()
    await applyBatch(db, cipher, chatId, conformanceScript.slice(0, 8))
    const stored = JSON.stringify(
      await db
        .select()
        .from(schema.cloudChatTextChunk)
        .where(eq(schema.cloudChatTextChunk.chatId, chatId))
    )
    expect(stored).not.toContain("words")

    const [entry] = await db
      .select()
      .from(schema.cloudChatEntry)
      .where(eq(schema.cloudChatEntry.chatId, chatId))
    const stranger = await chatCipher(crypto.getRandomValues(new Uint8Array(32)))
    await expect(
      stranger.open(chatAddress(chatId, "entry", entry!.itemId, entry!.entryKey), entry!.sealed)
    ).rejects.toThrow(ChatKeyRejected)
    await expect(
      cipher.open(chatAddress(chatId, "entry", entry!.itemId, "other"), entry!.sealed)
    ).rejects.toThrow(ChatKeyRejected)
    await expect(chatCipher(new Uint8Array(16))).rejects.toThrow(ChatKeyRejected)
  })

  it("serializes two machines' overlapping batches for one chat on its row lock", async () => {
    const { db, chatId, cipher } = await setUp()
    const send = (seqs: ReadonlyArray<number>) =>
      db.transaction(async (tx) => {
        const [record] = await tx
          .select()
          .from(schema.cloudChat)
          .where(eq(schema.cloudChat.chatId, chatId))
          .for("update")
        const rows = postgresChatRows(tx, cipher, record!)
        const events = seqs.map((seq, index) => ({ seq, ...conformanceScript[index]! }))
        const state = { turnLive: false, livePromptId: null }
        const context = {
          store: cloudChatStore(tx, rows, state, "sandbox", cipher),
          serverId: "sandbox",
          sessionId: chatId,
          platform: noPlatformWork
        }
        const outcome = await applyChatBatch(
          context,
          { stored: rows.receipt, record: rows.setReceipt },
          { journal: "j", after: 0, events }
        )
        await Effect.runPromise(rows.flush)
        return outcome
      })

    const outcomes = await Promise.all([send([1, 2, 3, 4, 5]), send([1, 2, 3, 4, 5, 6, 7])])
    const stored = await load(db, cipher, chatId)

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["applied", "applied"])
    expect(stored.events.map((event) => event.revision)).toEqual([1, 2, 3, 4, 5, 6])
    expect(stored.events.some((event) => event.payload.includes("Plan the change"))).toBe(false)
    expect(stored.revision).toBe(6)
  })

  it("answers the shared agent commands for a sandbox chat from its encrypted rows", async () => {
    const { db, chatId, cipher } = await setUp()
    await applyBatch(db, cipher, chatId, [
      ...conformanceScript.slice(0, 29),
      {
        kind: "session.updated",
        payload: { sessionUpdate: "session_info_update", title: "Ship it" }
      }
    ])
    const withHost = <A>(work: (host: ReturnType<typeof cloudAgentHost>) => Effect.Effect<A>) =>
      db.transaction(async (tx) => {
        const [chat] = await tx
          .select()
          .from(schema.cloudChat)
          .where(eq(schema.cloudChat.chatId, chatId))
          .for("update")
        const host = cloudAgentHost(tx, cipher, chat!)
        return { result: await Effect.runPromise(work(host)), sent: host.sent() }
      })

    const status = await withHost((host) => agentStatus(host, chatId))
    expect(status.result).toEqual({
      agentId: chatId,
      title: "Ship it",
      state: "idle",
      lastReply: "Checked the **tests**."
    })
    const first = await withHost((host) => messageAgent(host, chatId, { text: "Next step" }))
    const second = await withHost((host) => messageAgent(host, chatId, { text: "After that" }))
    expect([first.result.delivered, second.result.delivered]).toEqual(["sent", "queued"])
    expect(first.sent[0]?.command).toMatchObject({ type: "prompt", text: "Next step" })
    expect((await withHost((host) => agentStatus(host, chatId))).result.state).toBe("working")
    await expect(withHost((host) => agentStatus(host, crypto.randomUUID()))).rejects.toThrow(
      "Agent not found"
    )
  })

  it("settles a finish held for its grace period once it's due, and leaves one still waiting", async () => {
    const { db, chatId } = await setUp()
    const waiting = {
      revision: 3,
      turnActive: false,
      runtimeState: "idle",
      hasRuntimeState: false,
      currentModeId: null,
      pendingPlanApproval: false,
      errored: false,
      pendingFinish: true,
      settleDueAt: "2026-01-01T00:00:10.000Z",
      lastTurnFailure: null,
      held: false
    }
    await db
      .update(schema.cloudChat)
      .set({ attention: JSON.stringify(waiting), attentionSettleAt: waiting.settleDueAt })
      .where(eq(schema.cloudChat.chatId, chatId))
    const pushed: Array<number> = []
    const chatChanged = async (_userId: string, _chatId: string, revision: number) =>
      pushed.push(revision)
    const stored = async () =>
      (await db.select().from(schema.cloudChat).where(eq(schema.cloudChat.chatId, chatId)))[0]!

    await settleCloudChats(db, chatChanged, "2026-01-01T00:00:05.000Z")
    expect((await stored()).attentionSettleAt).toBe(waiting.settleDueAt)
    await settleCloudChats(db, chatChanged, "2026-01-01T00:00:20.000Z")
    const after = await stored()
    expect(after.attentionSettleAt).toBeNull()
    expect(JSON.parse(after.attention!)).toMatchObject({ revision: 4, pendingFinish: false })
    expect(pushed).toHaveLength(1)
  })

  it("shows a tool's apps after an older server rewrote a step known to have none", async () => {
    const { db, chatId, cipher } = await setUp()
    const entry = schema.cloudChatEntry
    const steps = () =>
      db.select().from(entry).where(eq(entry.chatId, chatId)).orderBy(asc(entry.position))
    await applyBatch(db, cipher, chatId, [turnStarted, toolStep("plain"), toolStep("later")])
    expect((await steps()).map((row) => row.appFreeRevision === row.revision)).toEqual([true, true])

    const [plain, later] = await steps()
    await db
      .update(entry)
      .set({ appFreeRevision: null })
      .where(and(eq(entry.chatId, chatId), eq(entry.entryKey, plain!.entryKey)))
    const payload = JSON.stringify(toolStep("later", appResult).payload)
    await db
      .update(entry)
      .set({
        revision: later!.revision + 5,
        sealed: await cipher.seal(
          chatAddress(chatId, "entry", later!.itemId, later!.entryKey),
          payload
        )
      })
      .where(and(eq(entry.chatId, chatId), eq(entry.entryKey, later!.entryKey)))

    expect(await renderedApps(db, cipher, chatId, later!.itemId)).toEqual(["Zillow"])
    expect((await steps()).map((row) => row.appFreeRevision === row.revision)).toEqual([
      true,
      false
    ])
    expect(await renderedApps(db, cipher, chatId, later!.itemId)).toEqual(["Zillow"])
  })

  it("replaces the stored output of only the steps a batch updates", async () => {
    const { db, chatId, cipher } = await setUp()
    const long = { rawOutput: "output ".repeat(10_000) }
    const names = ["one", "two", "three"]
    await applyBatch(db, cipher, chatId, [
      turnStarted,
      ...names.map((name) => toolStep(name, long))
    ])
    expect([...(await load(db, cipher, chatId)).bodies.keys()]).toHaveLength(3)

    await applyBatch(db, cipher, chatId, [
      toolStep("one", { rawOutput: "short" }),
      toolStep("three", { rawOutput: "new ".repeat(20_000) })
    ])

    const { bodies } = await load(db, cipher, chatId)
    expect([...bodies.values()].map((body) => body.chunks.join("").slice(0, 7)).toSorted()).toEqual(
      ["new new", "output "]
    )
  })
})

const turnStarted = {
  kind: "session.updated",
  payload: { turnId: "t", turnState: "started" }
} as const

const toolStep = (toolCallId: string, extra: Readonly<Record<string, unknown>> = {}) => ({
  kind: "session.output" as const,
  payload: { sessionUpdate: "tool_call", toolCallId, title: "Step", status: "completed", ...extra }
})

const appResult = {
  _meta: {
    codevisorExecution: {
      state: "completed",
      apps: [
        {
          viewId: "v",
          machineId: "m",
          serverId: "s",
          serverName: "Zillow",
          toolName: "search",
          resourceUri: "ui://zillow/search"
        }
      ]
    }
  }
}

const renderedApps = (db: CloudDatabase, cipher: ChatCipher, chatId: string, itemId: string) =>
  db.transaction(async (tx) => {
    const [record] = await tx
      .select()
      .from(schema.cloudChat)
      .where(eq(schema.cloudChat.chatId, chatId))
      .for("update")
    const rows = postgresChatRows(tx, cipher, record!)
    const rendered = await Effect.runPromise(renderChatItem(rows, itemId, undefined))
    return rendered?.item.apps?.map((app) => app.serverName)
  })
