import { SANDBOX_STATEMENT_VERSION, SKILLS_NAMESPACE } from "@codevisor/api"
import { SELF } from "cloudflare:test"
import { expect, it } from "vitest"

import { machineEnvironment } from "../src/sandboxes/environment.js"
import { sandboxRecords, type StoredSandbox } from "../src/sandboxes/records.js"
import { sandboxServices } from "../src/sandboxes/services.js"
import { authed, BASE, expectDefined } from "./cloud-test-support.js"
import { testEnv } from "./database-test-support.js"
import { testSandboxRuntime } from "./harness/sandbox-runtime.js"
import { machineIdentity, signUpUser } from "./inbox-test-support.js"
import { readJson, SessionUserBody } from "./json-test-support.js"

const hash = "c".repeat(64)
const skill = {
  key: "release-notes",
  value: { hash, name: "Release notes" },
  timestamp: { wallMs: 1, counter: 0, deviceId: "offline-mac" }
}
const bytes = new Uint8Array([31, 139, 8, 0])

const setup = async () => {
  const token = await signUpUser()
  const session = await SELF.fetch(BASE + "/api/auth/get-session", { headers: authed(token) })
  const { user } = expectDefined(await readJson(session, SessionUserBody))
  const { deviceId, apiKey } = await machineIdentity(token)
  const id = crypto.randomUUID()
  const { store } = sandboxServices({ ...testEnv(), sandboxRuntime: testSandboxRuntime })
  const environment = machineEnvironment(store, user.id)
  const records = sandboxRecords(store, user.id)
  const assign = (change: Partial<StoredSandbox> = {}) =>
    records.put({
      id,
      deviceId,
      name: "Sandbox",
      provider: "daytona",
      platform: "linux",
      state: "ready",
      createdOn: "codevisor-cloud",
      createdAt: "2026-12-01T00:00:00.000Z",
      projectId: "source",
      runner: { projectId: "remote", accountId: "work", archiveBase: "base" },
      ...change
    })
  await assign()
  await store.agree(user.id, SANDBOX_STATEMENT_VERSION)
  await environment.merge(SKILLS_NAMESPACE, [skill])

  const url = BASE + "/api/machine/sandboxes/" + id + "/skills"
  const get = (path = "", key = apiKey) => SELF.fetch(url + path, { headers: { "x-api-key": key } })
  const withdrawConsent = () => store.agree(user.id, SANDBOX_STATEMENT_VERSION - 1)
  return { assign, get, token, environment, withdrawConsent, apiKey, url }
}

it("serves only currently listed archives from Cloud with every other machine offline", async () => {
  const { get, environment, apiKey, url } = await setup()
  const catalog = await get()
  expect(catalog.headers.get("cache-control")).toContain("no-store")
  expect(await catalog.json()).toEqual({ skills: [{ name: "release-notes", hash }] })

  await environment.putBlob(hash, bytes)
  const archive = await get("/" + hash)
  expect(archive.headers.get("content-type")).toBe("application/gzip")
  expect(archive.headers.get("cache-control")).toContain("no-store")
  expect(new Uint8Array(await archive.arrayBuffer())).toEqual(bytes)

  const write = await SELF.fetch(url + "/" + hash, {
    method: "DELETE",
    headers: { "x-api-key": apiKey }
  })
  expect(write.status).toBe(404)

  await environment.merge(SKILLS_NAMESPACE, [
    { ...skill, deleted: true, timestamp: { ...skill.timestamp, wallMs: 2 } }
  ])
  expect(await (await get()).json()).toEqual({ skills: [] })
  expect((await get("/" + hash)).status).toBe(404)
})

it("never borrows another account's archive for a matching catalog hash", async () => {
  const owner = await setup()
  const other = await setup()
  await owner.environment.putBlob(hash, bytes)

  expect((await owner.get("/" + hash)).status).toBe(200)
  expect((await owner.get("", other.apiKey)).status).toBe(403)
  expect((await other.get("/" + hash)).status).toBe(404)
})

it("checks the assigned machine and current consent again on every archive read", async () => {
  const { get, assign, token, environment, withdrawConsent } = await setup()
  await environment.putBlob(hash, bytes)
  const other = await machineIdentity(token)
  const archive = "/" + hash
  expect((await get("", "invalid")).status).toBe(401)
  expect((await get("", other.apiKey)).status).toBe(403)
  expect((await get(archive, other.apiKey)).status).toBe(403)
  expect((await get()).status).toBe(200)

  await assign({ state: "archived" })
  expect((await get(archive)).status).toBe(403)
  await assign({ power: "paused" })
  expect((await get(archive)).status).toBe(403)
  await assign({ runner: undefined })
  expect((await get()).status).toBe(403)
  await assign()
  expect((await get(archive)).status).toBe(200)
  await withdrawConsent()
  expect((await get()).status).toBe(409)
  expect((await get(archive)).status).toBe(409)
})
