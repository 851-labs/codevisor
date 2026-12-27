import { connectPool } from "@codevisor/cloud-db"
import {
  cloudChat,
  cloudChatItem,
  cloudChatBodyChunk,
  runnerWorkspace,
  user
} from "@codevisor/cloud-db/schema"
import { eq, gt } from "drizzle-orm"
import { expect, it, onTestFinished } from "vitest"

import { transcriptBackups } from "../../src/chats/transcript-backups.ts"
import { collectArchiveParts, type ArchiveObjects } from "../../src/sandboxes/archive-parts.ts"
import { retainInlineChats, restoreInlineBody } from "../../src/sandboxes/inline-archive.ts"
import { parseMasterKeys, secretBox } from "../../src/sandboxes/secret-box.ts"
import { freshDatabase } from "./node-database.ts"
import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

const storage = () => {
  const data = new Map<string, Uint8Array>()
  const objects: ArchiveObjects = {
    put: async (key, bytes) => {
      data.set(key, bytes)
    },
    get: async (key) => {
      const bytes = data.get(key)
      if (!bytes) throw new Error("missing object")
      return bytes
    },
    remove: async (key) => {
      data.delete(key)
    }
  }
  return { objects, data }
}

it("retains completed backups for other devices until explicitly forgotten", async () => {
  const { db, deps } = await fakeSandboxWorld()
  const {
    userId,
    services: { store }
  } = deps
  const { objects, data } = storage()
  const id = "sandbox"
  const bytes = Uint8Array.of(51, 70)
  await store.parts.upload(userId, id, "a", bytes, objects)
  await store.putArchive(userId, id, "first", ["a"])
  expect(await store.claimArchive(userId, id, "older-mac", 0, false)).toBeUndefined()
  await expect(store.putArchive(userId, id, "legacy")).rejects.toMatchObject({ status: 409 })
  const first = await store.claimArchive(userId, id, "mac", 0, true)
  await expect(store.parts.read(userId, id, "other", "a", objects)).rejects.toMatchObject({
    status: 404
  })
  await store.parts.upload(userId, "other", "b", bytes, objects)
  await expect(store.putArchive(userId, id, "second", ["a", "b"])).rejects.toMatchObject({
    status: 409
  })
  expect((await store.archive(userId, id))?.sealed).toBe("first")
  expect(await store.parts.read(userId, id, "mac", "a", objects)).toEqual(bytes)
  await store.parts.upload(userId, id, "b", Uint8Array.of(4), objects)
  await store.putArchive(userId, id, "second", ["b"])
  const second = await store.claimArchive(userId, id, "mac", 0, true)
  await expect(store.parts.received(userId, id, "mac", first!.createdAt)).rejects.toMatchObject({
    status: 409
  })
  await store.parts.finishLegacyImport(userId, id)
  await collectArchiveParts(db, objects, Number.MAX_SAFE_INTEGER)
  expect([...data.values()]).toEqual([Uint8Array.of(4)])
  expect(await store.parts.read(userId, id, "mac", "b", objects)).toEqual(Uint8Array.of(4))
  await expect(
    store.parts.finishImport(userId, id, "mac", second!.createdAt)
  ).rejects.toMatchObject({ status: 409 })
  await store.parts.received(userId, id, "mac", second!.createdAt)
  await collectArchiveParts(db, objects, Number.MAX_SAFE_INTEGER)
  expect(await store.claimArchive(userId, id, "mac", 0, true, true)).toBeUndefined()
  expect(await store.claimArchive(userId, id, "second-mac", 0, true, true)).toMatchObject({
    sealed: "second"
  })
  expect(await store.parts.read(userId, id, "second-mac", "b", objects)).toEqual(Uint8Array.of(4))
  await store.parts.received(userId, id, "second-mac", second!.createdAt)
  await store.parts.forget(userId, id)
  await collectArchiveParts(db, objects, Number.MAX_SAFE_INTEGER)
  expect(data.size).toBe(0)
})

it("reports failed automatic backups on a live sandbox until the next successful checkpoint", async () => {
  const world = await fakeSandboxWorld()
  const box = await readySandbox(world)
  world.archiveStores = false
  await expect(world.manager.checkpoint("sandbox-device")).rejects.toThrow("disk full")
  expect((await world.deps.records.existing(box.id)).backupError).toContain("backup failed")
  world.archiveStores = true
  await world.manager.checkpoint("sandbox-device")
  expect((await world.deps.records.existing(box.id)).backupError).toBeUndefined()
})

it("backs up existing managed transcripts, retries a failed write and restores missing tool bodies", async () => {
  const {
    db,
    deps: { userId }
  } = await fakeSandboxWorld()
  const { objects, data } = storage()
  const box = secretBox(parseMasterKeys("1:" + "A".repeat(43)))
  const backups = transcriptBackups(db, objects, box)
  const chatId = "chat"
  const workspaceId = "workspace"
  const deviceId = "runner"
  await db
    .insert(runnerWorkspace)
    .values({ userId, id: workspaceId, sandboxId: "runner", keyVersion: 1, sealed: "key" })
  await db
    .insert(cloudChat)
    .values({ userId, chatId, workspaceId, deviceId, updatedAt: 1, sealedValues: "chat settings" })
  const item = {
    chatId,
    itemId: "message",
    role: "assistant",
    position: 1,
    revision: 1,
    status: "done",
    updatedAt: "2026",
    sealed: "first message",
    renderable: true,
    rendered: "response"
  }
  await db.insert(cloudChatItem).values(item)
  const body = {
    chatId,
    itemId: item.itemId,
    entryKey: "entry",
    field: "output",
    position: 0,
    sealed: "tool payload".repeat(150_000)
  }
  await db.insert(cloudChatBodyChunk).values(body)
  await backups.savePending()
  const current = async () =>
    (await db.select().from(cloudChat).where(eq(cloudChat.chatId, chatId)))[0]!
  const original = await current()
  expect(original.backupKey).toBeTruthy()
  expect(data.size).toBeGreaterThan(1)
  for (const bytes of data.values()) {
    expect(bytes.byteLength).toBeLessThan(1.5 * 1024 * 1024)
    expect(new TextDecoder().decode(bytes)).not.toContain("tool payload")
  }
  const count = data.size
  await backups.saveWorkspace(userId, workspaceId, deviceId)
  expect(data.size).toBe(count)
  await db.update(cloudChat).set({ revision: 2 }).where(eq(cloudChat.chatId, chatId))
  const offline = transcriptBackups(
    db,
    {
      ...objects,
      put: async () => {
        throw new Error("offline")
      }
    },
    box
  )
  await expect(offline.saveWorkspace(userId, workspaceId, deviceId)).rejects.toThrow("offline")
  expect((await current()).backupKey).toBe(original.backupKey)
  expect(await backups.failures(userId)).toHaveLength(1)
  await backups.saveWorkspace(userId, workspaceId, deviceId)
  expect(await backups.failures(userId)).toHaveLength(0)
  expect(data.size).toBe(count + 2)
  await collectArchiveParts(db, objects, Number.MAX_SAFE_INTEGER)
  expect(data.size).toBe(count)
  await db.delete(cloudChatBodyChunk).where(eq(cloudChatBodyChunk.chatId, chatId))
  await db.delete(cloudChatItem).where(eq(cloudChatItem.chatId, chatId))
  const damaged = transcriptBackups(db, { ...objects, get: async () => Uint8Array.of(0) }, box)
  await expect(damaged.restoreWorkspace(userId, workspaceId)).rejects.toThrow()
  expect(await db.select().from(cloudChatItem)).toEqual([])
  await backups.restoreWorkspace(userId, workspaceId)
  expect(await db.select().from(cloudChatItem)).toMatchObject([item])
  expect(await db.select().from(cloudChatBodyChunk)).toEqual([body])
  await db.delete(cloudChat).where(eq(cloudChat.chatId, chatId))
  await collectArchiveParts(db, objects, Number.MAX_SAFE_INTEGER)
  expect(data.size).toBe(0)
})

it("gives new chats priority and lets a second cloud instance back up a different chat", async () => {
  const { connection, url } = await freshDatabase()
  const { db } = connection
  const peer = connectPool(url, { max: 2 })
  onTestFinished(() => peer.close())
  const { objects } = storage()
  const box = secretBox(parseMasterKeys("1:" + "A".repeat(43)))
  const { savePending } = transcriptBackups(peer.db, objects, box)
  const owner = { userId: "owner", deviceId: "device", workspaceId: "workspace" }
  await db.insert(user).values({ id: owner.userId, name: "Owner", email: "owner@example.test" })
  await db.insert(runnerWorkspace).values({
    userId: owner.userId,
    id: owner.workspaceId,
    sandboxId: "runner",
    keyVersion: 1,
    sealed: "key"
  })
  await db.insert(cloudChat).values({ ...owner, chatId: "active", updatedAt: 1 })
  await savePending()
  await db.update(cloudChat).set({ revision: 2 }).where(eq(cloudChat.chatId, "active"))
  await db.insert(cloudChat).values({ ...owner, chatId: "new", updatedAt: 2, backupRetryAt: 1 })
  const pending = () =>
    db
      .select({ id: cloudChat.chatId })
      .from(cloudChat)
      .where(gt(cloudChat.backupVersion, cloudChat.savedVersion))
  let duringUpload: { id: string }[] | undefined
  const primary = transcriptBackups(
    db,
    {
      ...objects,
      put: async (key, bytes) => {
        if (!duringUpload) {
          await savePending()
          duringUpload = await pending()
        }
        await objects.put(key, bytes)
      }
    },
    box
  )
  await primary.savePending()
  expect(duringUpload).toEqual([{ id: "new" }])
  expect(await pending()).toEqual([])
})

it("keeps the managed runner until its last messages have reached storage", async () => {
  const world = await fakeSandboxWorld()
  const { db, deps, manager } = world
  const { userId, services } = deps
  const ready = await readySandbox(world)
  const deviceId = ready.deviceId!
  const workspaceId = ready.workspaceId!
  const runner = { projectId: "project", accountId: "account", archiveBase: "https://example.test" }
  await deps.records.put({ ...ready, runner })
  await services.store.putSecret(userId, "runner-key", ready.id, "key")
  await db.insert(cloudChat).values({ userId, deviceId, chatId: "unassigned", updatedAt: 1 })
  const { objects, data } = storage()
  let online = false
  const box = secretBox(parseMasterKeys("1:" + "A".repeat(43)))
  const transcripts = transcriptBackups(
    db,
    {
      ...objects,
      put: async (key, bytes) => {
        if (!online) throw new Error("offline")
        await objects.put(key, bytes)
      }
    },
    box
  )
  Object.assign(services, { transcripts })
  const archive = () => manager.archiveRunnerWorkspace(ready.id, deviceId, workspaceId)
  await archive()
  await world.settled()
  expect((await deps.records.existing(ready.id)).error).toContain("offline")
  expect(world.provider.machines.has(ready.providerMachineId!)).toBe(true)
  expect((await deps.records.existing(ready.id)).state).toBe("ready")
  online = true
  await archive()
  await world.settled()
  expect((await deps.records.existing(ready.id)).state).toBe("archived")
  expect(world.provider.machines.has(ready.providerMachineId!)).toBe(false)
  const [chat] = await db.select().from(cloudChat)
  expect(chat?.workspaceId).toBe(workspaceId)
  expect(data.has(chat!.backupKey!)).toBe(true)
})

it("moves a confirmed inline chat body to storage without changing its device keys", async () => {
  const {
    db,
    deps: {
      services: { store },
      userId
    }
  } = await fakeSandboxWorld()
  const { objects, data } = storage()
  const id = "old"
  const sealed = {
    version: 1,
    sender: "sender",
    recipients: [{ deviceId: "mac", key: "key", ephemeralPublicKey: "public" }],
    nonce: "nonce",
    body: "ciphertext"
  }
  await store.putArchive(userId, id, JSON.stringify(sealed))
  const saved = await store.claimArchive(userId, id, "mac", 0, true, true)
  const retain = (device: string) =>
    retainInlineChats(db, objects, store.parts, userId, id, device, saved!.createdAt)
  await expect(retain("other")).rejects.toMatchObject({ status: 409 })
  expect(data.size).toBe(0)
  await retain("mac")
  expect(data.size).toBe(1)
  await store.parts.finishLegacyImport(userId, id)
  await collectArchiveParts(db, objects, Number.MAX_SAFE_INTEGER)
  const row = await store.claimArchive(userId, id, "next", 0, true, true)
  expect(row!.sealed).not.toContain("ciphertext")
  const read = () => restoreInlineBody(db, objects, userId, id, row!)
  expect(JSON.parse(await read())).toEqual(sealed)
  await retain("next")
  expect(await store.claimArchive(userId, id, "mac", 0, true, true)).toBeUndefined()
  data.clear()
  await expect(read()).rejects.toThrow("missing object")
})
