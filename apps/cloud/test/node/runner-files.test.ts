import { defaultKeyHasher } from "@better-auth/api-key"
import { apikey, runnerFile, sandboxRecord } from "@codevisor/cloud-db/schema"
import { expect, it } from "vitest"

import type { ArchiveObjects } from "../../src/sandboxes/archive-parts.ts"
import { collectRunnerFiles, runnerFiles } from "../../src/sandboxes/runner-files.ts"
import { fakeSandboxWorld } from "./sandbox-test-support.ts"

it("publishes only complete attachments and keeps archived project files until the project is removed", async () => {
  const { db, deps } = await fakeSandboxWorld()
  const { userId } = deps
  const deviceId = crypto.randomUUID()
  const key = crypto.randomUUID()
  await db.insert(apikey).values({
    id: crypto.randomUUID(),
    referenceId: userId,
    key: await defaultKeyHasher(key),
    metadata: JSON.stringify({ deviceId }),
    createdAt: new Date(),
    updatedAt: new Date()
  })
  const data = new Map<string, Uint8Array>()
  const archiveObjects: ArchiveObjects = {
    put: async (id, bytes) => {
      data.set(id, bytes)
    },
    get: async (id) => data.get(id)!,
    remove: async (id) => {
      data.delete(id)
    }
  }
  const env = {
    DB: db,
    sandboxRuntime: { ...deps.services.runtime, archiveObjects },
    SANDBOX_SECRETS_KEY: "1:" + Buffer.alloc(32, 5).toString("base64url")
  }
  const place = async (id: string, projectId: string, device: string, state = "ready") => {
    const record = {
      id,
      projectId: "local",
      provider: "daytona",
      name: "sandbox",
      state,
      createdAt: "now",
      deviceId: device,
      runner: { projectId, accountId: "work", archiveBase: "base" }
    }
    await db
      .insert(sandboxRecord)
      .values({ id, userId, updatedAt: 1, record: JSON.stringify(record) })
  }
  await place("original", "project", deviceId)
  await place("other", "different", deviceId)
  await place("old", "project", "other-device")
  const file = crypto.randomUUID()
  const unfinished = crypto.randomUUID()
  const path = (sandbox: string, id = file) => "/api/machine/sandboxes/" + sandbox + "/files/" + id
  const request = (route: string, method = "GET", body?: string | Uint8Array<ArrayBuffer>) =>
    runnerFiles.request(
      route,
      { method, headers: { "x-api-key": key }, ...(body ? { body } : {}) },
      env
    )
  const original = path("original")
  const bytes = new Uint8Array(40).fill(7)
  for (const id of [file, unfinished]) {
    const route = path("original", id)
    expect(
      (await request(route, "POST", JSON.stringify({ expected: 2, sealed: "secret" }))).status
    ).toBe(201)
    expect((await request(route + "/1", "PUT", bytes)).status).toBe(409)
    expect((await request(route + "/0", "PUT", bytes)).status).toBe(204)
    expect((await request(route + "/0", "PUT", bytes)).status).toBe(409)
    expect((await request(route + "/0")).status).toBe(404)
    expect((await request(route)).status).toBe(404)
  }
  expect((await request(original + "/1", "PUT", bytes)).status).toBe(204)
  expect((await request(path("other"))).status).toBe(404)
  expect((await request(path("old"))).status).toBe(403)
  await db.delete(sandboxRecord)
  await place("saved", "project", deviceId, "archived")
  await collectRunnerFiles(db, archiveObjects, Date.now() + 90_000_000)
  expect(data.size).toBe(2)
  expect((await request(path("saved"))).status).toBe(403)
  await place("restored", "project", deviceId)
  expect(await (await request(path("restored"))).json()).toEqual({ sealed: "secret" })
  expect(new Uint8Array(await (await request(path("restored") + "/0")).arrayBuffer())).toEqual(
    bytes
  )
  await db.delete(sandboxRecord)
  await collectRunnerFiles(db, archiveObjects, Date.now() + 90_000_000)
  expect(data.size).toBe(0)
  expect(await db.select().from(runnerFile)).toEqual([])
})
