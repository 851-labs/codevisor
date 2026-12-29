import { createHash, randomBytes } from "node:crypto"

import { defaultKeyHasher } from "@better-auth/api-key"
import { IOS_PART_BYTES, IOS_RELEASE_PATH } from "@codevisor/api"
import { ChannelCipher, toBase64Url } from "@codevisor/cloud-crypto"
import { apikey } from "@codevisor/cloud-db/schema"
import { expect, it, vi } from "vitest"
import { z } from "zod"

import { collectIOSReleases, iosReleases } from "../../src/ios-releases.ts"
import type { ArchiveObjects } from "../../src/sandboxes/archive-parts.ts"
import { fakeSandboxWorld } from "./sandbox-test-support.ts"

const fixture = async () => {
  const { db, deps } = await fakeSandboxWorld()
  const machine = async () => {
    const key = crypto.randomUUID()
    await db.insert(apikey).values({
      id: crypto.randomUUID(),
      referenceId: deps.userId,
      key: await defaultKeyHasher(key),
      metadata: JSON.stringify({ deviceId: crypto.randomUUID() }),
      createdAt: new Date(),
      updatedAt: new Date()
    })
    return key
  }
  const key = await machine()
  const other = await machine()
  const storage = new Map<string, Uint8Array>()
  const objects: ArchiveObjects = {
    put: async (id, data) => {
      storage.set(id, data)
    },
    get: async (id) => storage.get(id)!,
    remove: async (id) => {
      storage.delete(id)
    }
  }
  const env = {
    DB: db,
    PUBLIC_BASE_URL: "https://download.example",
    IOS_DISTRIBUTION_ENABLED: "1",
    sandboxRuntime: { ...deps.services.runtime, archiveObjects: objects }
  }
  const request = (path: string, method = "GET", body?: unknown, credential: string = key) =>
    iosReleases.request(
      path,
      { method, headers: { "x-api-key": credential }, body: JSON.stringify(body) },
      env
    )
  const secret = randomBytes(32)
  const base = "/ios-install/" + secret.toString("hex")
  const info = {
    bundleId: "com.example.Test",
    version: "19",
    title: "Test & <test>",
    size: IOS_PART_BYTES + 2,
    digest: createHash("sha256").update(secret).digest("hex")
  }
  const get = (file: string, headers?: Record<string, string>) =>
    iosReleases.request(base + "/" + file, { headers: headers ?? {} }, env)
  return {
    db,
    key,
    other,
    env,
    storage,
    objects,
    request,
    get,
    info,
    base,
    cipher: new ChannelCipher(secret)
  }
}

it("requires an enabled cloud and the originating machine for an ordered, complete upload", async () => {
  const { request, other, env, get, info, cipher, storage } = await fixture()
  env.IOS_DISTRIBUTION_ENABLED = "0"
  expect((await request(IOS_RELEASE_PATH, "POST", info)).status).toBe(404)
  env.IOS_DISTRIBUTION_ENABLED = "1"
  expect((await request(IOS_RELEASE_PATH, "POST", info, "invalid")).status).toBe(401)
  const created = await request(IOS_RELEASE_PATH, "POST", info)
  expect(created.status).toBe(201)
  const { id } = z.object({ id: z.uuid() }).parse(await created.json())
  const part = IOS_RELEASE_PATH + "/" + id + "/"
  const last = {
    bytes: toBase64Url(cipher.seal(id, "opener-to-responder", 1, new Uint8Array([2, 3])))
  }
  expect((await request(part + 1, "PUT", last)).status).toBe(409)
  expect((await request(part + 0, "PUT", last)).status).toBe(409)
  const first = {
    bytes: toBase64Url(
      cipher.seal(id, "opener-to-responder", 0, new Uint8Array(IOS_PART_BYTES).fill(1))
    )
  }
  expect((await request(part + 0, "PUT", first)).status).toBe(200)
  expect((await request(part + 1, "PUT", last, other)).status).toBe(409)
  expect((await get("install")).status).toBe(404)
  expect(storage.size).toBe(1)
  expect((await request(part + 1, "PUT", last)).status).toBe(200)
  expect((await request(part + 1, "PUT", last)).status).toBe(409)
  const resumed = await get("app.ipa", { Range: "bytes=" + (IOS_PART_BYTES - 1) + "-" })
  expect(resumed.status).toBe(206)
  expect([...new Uint8Array(await resumed.arrayBuffer())]).toEqual([1, 2, 3])
  expect((await get("app.ipa", { Range: "bytes=99999999-" })).status).toBe(416)
})

it("hands off a private HTTPS manifest, expires it before cleanup and deletes package data", async () => {
  const { db, request, get, info, cipher, base, storage, objects } = await fixture()
  const created = await request(IOS_RELEASE_PATH, "POST", { ...info, size: 2 })
  const { id } = z.object({ id: z.uuid() }).parse(await created.json())
  const bytes = toBase64Url(cipher.seal(id, "opener-to-responder", 0, new Uint8Array([80, 75])))
  const done = await request(IOS_RELEASE_PATH + "/" + id + "/0", "PUT", { bytes })
  const { expiresAt } = z.object({ expiresAt: z.number() }).parse(await done.json())
  expect((await request("/ios-install/" + info.digest + "/install")).status).toBe(404)
  const page = await get("install")
  expect(page.headers.get("cache-control")).toContain("no-store")
  const root = "https://download.example" + base
  expect(await page.text()).toContain(encodeURIComponent(root + "/manifest.plist"))
  const manifest = await (await get("manifest.plist")).text()
  expect(manifest).toContain(root + "/app.ipa")
  expect(manifest).toContain("Test &amp; &lt;test&gt;")
  expect(manifest).toContain("<string>19</string>")
  expect(await (await get("app.ipa")).text()).toBe("PK")

  const clock = vi.spyOn(Date, "now").mockReturnValue(expiresAt)
  try {
    expect((await get("manifest.plist")).status).toBe(404)
    expect((await get("app.ipa")).status).toBe(404)
    expect(storage.size).toBe(1)
    await collectIOSReleases(db, objects, expiresAt)
    expect(storage.size).toBe(0)
  } finally {
    clock.mockRestore()
  }
})
