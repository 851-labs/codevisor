import { EventEnvelope, TranscriptPage } from "@codevisor/api"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import {
  cloudChat,
  cloudChatItem,
  runnerWorkspace,
  sandboxRecord
} from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Schema } from "effect"
import { it, expect, onTestFinished } from "vitest"

import { finishTurn, nextCommand, sessionClient, rawKey } from "./chat-command-test-support.js"
import { devLogin, connectApp, connectMachine } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"

const attachWorkspace = async (id: string, deviceId: string) => {
  const [chat] = await testDb().select().from(cloudChat).where(eq(cloudChat.chatId, id))
  const userId = chat!.userId
  const sandboxId = crypto.randomUUID()
  const workspaceId = crypto.randomUUID()
  await testDb()
    .insert(sandboxRecord)
    .values({
      userId,
      id: sandboxId,
      updatedAt: Date.now(),
      record: JSON.stringify({ deviceId })
    })
  await testDb().insert(runnerWorkspace).values({
    userId,
    id: workspaceId,
    sandboxId,
    keyVersion: 1,
    sealed: "unused"
  })
  await testDb().update(cloudChat).set({ workspaceId }).where(eq(cloudChat.chatId, id))
  return workspaceId
}

it("lists only chats attached to the current runner workspace with its durable identity", async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "managed")
  const other = await connectMachine(token, "other")
  const { id, call, project, session } = sessionClient(machine)
  const navigation = sessionClient(machine, project.id)
  await call("open", { session, project })
  expect(await navigation.call("navigation")).toEqual([])
  const workspaceId = await attachWorkspace(id, machine.deviceId)
  expect(await navigation.call("navigation")).toMatchObject([
    {
      id,
      workspaceId,
      projectId: project.id,
      serverId: machine.deviceId,
      title: "Private chat",
      harnessId: "codex"
    }
  ])
  await call("prompt", { text: "Hello" })
  await nextCommand(machine)
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  const start = page.items.at(-1)?.startedAt
  expect(start).toEqual(expect.any(String))
  expect(await navigation.call("navigation")).toMatchObject([{ id, workingStartedAt: start }])
  await finishTurn(machine, id)
  const finished = await navigation.call("navigation")
  expect(finished).toMatchObject([{ id, agentSessionId: id }])
  expect(finished).not.toHaveProperty("0.workingStartedAt")
  expect(await sessionClient(other, project.id).call("navigation")).toEqual([])
  expect(await sessionClient(machine).call("navigation")).toEqual([])
  expect(
    (await navigation.request("navigation", undefined, toBase64Url(new Uint8Array(32)))).status
  ).toBe(403)
})

it("renames only the assigned workspace's main chat and announces the committed chat revision", async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "rename")
  onTestFinished(() => machine.socket.close())
  const { id, call, project, session } = sessionClient(machine)
  await call("open", { session: { ...session, createdAt: "2026-01-01T00:00:00Z" }, project })
  const workspaceId = await attachWorkspace(id, machine.deviceId)

  const navigation = sessionClient(machine, project.id)
  const rename = { workspaceId: workspaceId.toUpperCase(), name: " New Chat ", hasCustomName: true }
  const app = await connectApp(token)
  onTestFinished(() => app.socket.close())
  const workspace = { name: "New Chat", hasCustomName: true }
  expect(await navigation.call("rename-workspace", rename)).toMatchObject({ id, workspace })
  expect(await app.reader.nextFrame("chat-changed")).toMatchObject({ chatId: id, revision: 1 })

  const other = sessionClient(machine)
  await other.call("open", {
    project,
    session: { ...session, id: other.id, title: "Another chat", createdAt: "2025-01-01T00:00:00Z" }
  })
  await call("update", { title: "Stale title", titleIntent: "fallback" })
  expect(await call("open", { session })).toMatchObject({ session: { title: "New Chat" } })
  expect(await navigation.call("navigation")).toMatchObject([
    { id: other.id, title: "Another chat" },
    { id, title: "New Chat", workspace }
  ])
  expect(await call("events?since=0")).toMatchObject({
    revision: 1,
    events: [{ subjectId: id, id: 1, kind: "session.updated", payload: { title: "New Chat" } }]
  })
  await navigation.call("rename-workspace", { ...rename, name: "Revised" })
  expect(await call("detail")).toMatchObject({ session: { title: "Revised" }, eventCursor: 2 })
  expect(await other.call("events?since=0")).toEqual({ revision: 0, events: [] })
})

it("rejects workspace renames outside the signed-in machine's assignment", async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "owner")
  onTestFinished(() => machine.socket.close())
  const { id, call, project, session } = sessionClient(machine)
  await call("open", { session, project })
  const workspaceId = await attachWorkspace(id, machine.deviceId)
  const other = await connectMachine(token, "other")
  onTestFinished(() => other.socket.close())

  const rename = { name: "Wrong target", workspaceId }
  const path = "rename-workspace"
  const { request } = sessionClient(machine, project.id)
  expect((await request(path, { ...rename, name: "  " })).status).toBe(400)
  expect((await request(path, { ...rename, workspaceId: crypto.randomUUID() })).status).toBe(404)
  expect((await sessionClient(other, project.id).request(path, rename)).status).toBe(404)
  expect((await sessionClient(machine).request(path, rename)).status).toBe(404)
  expect((await request(path, rename, toBase64Url(new Uint8Array(32)))).status).toBe(403)
  expect(await call("detail")).toMatchObject({ session: { title: session.title }, eventCursor: 0 })
})

it("keeps an automatic workspace name until the main chat gets a title", async () => {
  const machine = await connectMachine(await devLogin(), "automatic")
  onTestFinished(() => machine.socket.close())
  const { id, call, project, session } = sessionClient(machine)
  await call("open", { session: { ...session, title: "New Chat" }, project })
  const workspaceId = await attachWorkspace(id, machine.deviceId)
  const navigation = sessionClient(machine, project.id)
  const automatic = { name: "From the branch", hasCustomName: false }
  await navigation.call("rename-workspace", { workspaceId, ...automatic })
  expect(await navigation.call("navigation")).toMatchObject([
    { id, title: "New Chat", workspace: automatic }
  ])

  const title = "First prompt"
  await call("update", { title, titleIntent: "fallback" })
  expect(await navigation.call("navigation")).toMatchObject([
    { id, title, workspace: { name: title, hasCustomName: false } }
  ])
})

it("accepts a first title and keeps explicit renames through stale native sync", async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "sync")
  const { id, call, request, project, session } = sessionClient(machine)
  await call("open", { session: { ...session, title: "New Chat" }, project })
  const fallback = {
    title: "First prompt",
    titleIntent: "fallback",
    workspaceId: session.workspaceId
  }
  expect(await call("update", fallback)).toMatchObject({ id, title: fallback.title })
  const rename = { title: "New Chat", titleIntent: "rename" }
  const other = sessionClient(await connectMachine(token, "other"), id)
  expect((await other.request("update", rename)).status).toBe(404)
  expect((await request("update", { ...rename, workspaceId: crypto.randomUUID() })).status).toBe(
    409
  )
  await call("update", rename)
  expect(await call("update", fallback)).toMatchObject({ id, title: rename.title })
  expect(await call("open", { session })).toMatchObject({ session: { title: rename.title } })
})

it("keeps queue edits, delivery and event replay consistent while a turn runs", async () => {
  const machine = await connectMachine(await devLogin(), "queue")
  const { id, call, request, session, project } = sessionClient(machine)
  await call("open", { session, project })
  expect(await call("queue")).toEqual([])
  const stranger = sessionClient(await connectMachine(await devLogin(), "unassigned"), id)
  expect((await stranger.request("queue")).status).toBe(404)
  expect((await request("queue", undefined, toBase64Url(new Uint8Array(32)))).status).toBe(403)
  const send = (messageId: string) => call("prompt", { messageId, text: messageId })
  await send("running")
  expect((await nextCommand(machine)).command).toMatchObject({ text: "running" })
  await send("a")
  expect((await stranger.request("queue", { action: "delete", id: "a" })).status).toBe(404)
  expect((await request("queue", { action: "edit", id: "a", text: " " })).status).toBe(400)
  expect(
    (await request("queue", { action: "edit", id: "a", text: "invalid", attachments: [{}] })).status
  ).toBe(400)
  await send("b")
  await send("c")
  expect(await call("queue")).toMatchObject([{ id: "a", sessionId: id }, { id: "b" }, { id: "c" }])
  expect((await request("queue", { action: "delete", id: "running" })).status).toBe(409)
  expect(
    (await request("queue", { action: "reorder", queueItemIds: ["a", "a", "b"] })).status
  ).toBe(409)
  expect(await call("queue", { action: "edit", id: "a", text: "edited" })).toMatchObject({
    id: "a",
    text: "edited"
  })
  await call("queue", { action: "delete", id: "b" })
  expect(await call("queue", { action: "reorder", queueItemIds: ["c", "a"] })).toMatchObject([
    { id: "c" },
    { id: "a" }
  ])
  expect(await call("queue", { action: "send-now", id: "a" })).toMatchObject({
    delivered: "queued",
    steerDeclined: true,
    queueItemId: "a"
  })
  expect((await finishTurn(machine, id)).status).toBe(200)
  expect((await nextCommand(machine)).command).toMatchObject({ text: "edited", promptId: "a" })
  const queue = await call("queue")
  expect(queue).toMatchObject([{ id: "c" }])
  const page = Schema.decodeUnknownSync(Schema.Struct({ events: Schema.Array(EventEnvelope) }))(
    await call("events")
  )
  const changes = page.events.filter((event) => event.kind === "session.queue.updated")
  expect(changes[0]?.payload).toMatchObject({ queue: [{ id: "a" }] })
  expect(changes.at(-1)?.payload).toEqual({ queue })
})

it("persists Codex settings for the same session and rejects other devices", async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "configured")
  const { id, call, request, session, project } = sessionClient(machine)
  await call("open", { session, project })
  const model = { configId: "model", value: "gpt-test" }
  const other = sessionClient(await connectMachine(token, "other"), id)
  expect((await other.request("config", model)).status).toBe(404)
  expect((await request("config", { ...model, configId: "unknown" })).status).toBe(400)
  expect(await call("config", model)).toMatchObject({ configId: "model" })
  await call("config", { configId: "effort", value: "high" })
  expect(await call("open", { session })).toMatchObject({
    session: { configSelections: { model: "gpt-test", effort: "high" } }
  })
})

it("delivers attachment-only turns and queue edits without embedding image data", async () => {
  const machine = await connectMachine(await devLogin(), "images")
  const { id, call, project, session } = sessionClient(machine)
  await call("open", { session, project })
  const image = {
    fileId: crypto.randomUUID(),
    name: "picture.png",
    kind: "image",
    mimeType: "image/png",
    sizeBytes: 1000
  }
  await call("prompt", { text: "", attachments: [{ ...image, data: "should be discarded" }] })
  expect((await nextCommand(machine)).command).toMatchObject({ text: "", attachments: [image] })
  const transcript = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  expect(JSON.stringify(transcript)).toContain(image.fileId)
  expect(JSON.stringify(transcript)).not.toContain("should be discarded")
  await call("prompt", { messageId: "later", text: "queued" })
  await call("queue", { action: "edit", id: "later", text: "", attachments: [image] })
  await finishTurn(machine, id)
  expect((await nextCommand(machine)).command).toMatchObject({
    promptId: "later",
    text: "",
    attachments: [image]
  })
})

it("pages through a thousand image references with no object store configured", async () => {
  const machine = await connectMachine(await devLogin(), "image page")
  const { id, call, session, project } = sessionClient(machine)
  await call("open", { session, project })
  const cipher = await chatCipher(rawKey)
  const updatedAt = new Date().toISOString()
  const rows = await Promise.all(
    Array.from({ length: 32 }, async (_, position) => {
      const itemId = crypto.randomUUID()
      const attachments = Array.from({ length: 32 }, () => ({
        fileId: crypto.randomUUID(),
        name: "item.png",
        mimeType: "image/png",
        kind: "image",
        sizeBytes: 5000000
      }))
      const item = {
        id: itemId,
        sessionId: id,
        sequence: position,
        role: "user",
        text: "",
        createdAt: updatedAt,
        updatedAt,
        isGenerating: false,
        hasDetails: false,
        attachments,
        revision: 1
      }
      const rendered = await cipher.seal(chatAddress(id, "rendered", itemId), JSON.stringify(item))
      return {
        chatId: id,
        itemId,
        position,
        role: "user",
        status: "done",
        revision: 1,
        renderable: true,
        updatedAt,
        rendered,
        sealed: rendered
      }
    })
  )
  await testDb().insert(cloudChatItem).values(rows)
  const result = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  expect(result.items.flatMap((item) => item.attachments ?? [])).toHaveLength(1024)
})
