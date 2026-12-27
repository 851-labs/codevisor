import { cloudChat, cloudChatBodyChunk, sandboxArchivePart } from "@codevisor/cloud-db/schema"
import { expect, it } from "vitest"

import { collectArchiveParts, type ArchiveObjects } from "../../src/sandboxes/archive-parts.ts"
import { retainInlineChats, restoreInlineBody } from "../../src/sandboxes/inline-archive.ts"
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

it("keeps chats started after the runner claimed its workspace without object storage", async () => {
  const world = await fakeSandboxWorld()
  const { db, deps, manager } = world
  const { userId, services } = deps
  const ready = await readySandbox(world)
  const deviceId = ready.deviceId!
  const workspaceId = ready.workspaceId!
  const runner = { projectId: "project", accountId: "account", archiveBase: "https://example.test" }
  await deps.records.put({ ...ready, runner })
  await services.store.putSecret(userId, "runner-key", ready.id, "key")
  await manager.claimWorkspace(ready.id, workspaceId)
  const owner = { userId, deviceId, updatedAt: 1 }
  await db.insert(cloudChat).values([
    { ...owner, chatId: "late" },
    { ...owner, chatId: "assigned", workspaceId: "other" },
    { ...owner, chatId: "unrelated", deviceId: "other" }
  ])
  const body = {
    chatId: "late",
    itemId: "message",
    entryKey: "entry",
    field: "output",
    position: 0,
    sealed: "tool output"
  }
  await db.insert(cloudChatBodyChunk).values(body)

  await manager.archiveRunnerWorkspace(ready.id, deviceId, workspaceId)
  await world.settled()

  expect(await deps.records.existing(ready.id)).toMatchObject({
    state: "archived",
    hasSavedChats: true,
    cloudRecovery: true
  })
  expect(world.provider.machines.has(ready.providerMachineId!)).toBe(false)
  const chats = await db
    .select({ id: cloudChat.chatId, workspaceId: cloudChat.workspaceId })
    .from(cloudChat)
    .orderBy(cloudChat.chatId)
  expect(chats).toEqual([
    { id: "assigned", workspaceId: "other" },
    { id: "late", workspaceId },
    { id: "unrelated", workspaceId: null }
  ])
  expect(await db.select().from(cloudChatBodyChunk)).toEqual([body])
  expect(await db.select().from(sandboxArchivePart)).toEqual([])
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
