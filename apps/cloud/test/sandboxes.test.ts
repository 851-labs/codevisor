import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { parseSealedPackage, sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import {
  machineInvite,
  runnerWorkspace,
  sandboxArchive,
  sandboxConsent,
  sandboxRecord,
  sandboxSecret
} from "@codevisor/cloud-db/schema"
import { SELF } from "cloudflare:test"
import { eq } from "drizzle-orm"
import { beforeEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { sha256Hex } from "../src/tokens.js"
import { authed, BASE, connectMachine, devLogin } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"
import { readJson, SessionUserBody } from "./json-test-support.js"

const json = (body: unknown, headers: Record<string, string>) => ({
  headers: { ...headers, "content-type": "application/json" },
  body: JSON.stringify(body)
})

const call = (path: string, init: RequestInit & { method?: string } = {}) =>
  SELF.fetch(`${BASE}${path}`, init)

const agree = (session: string) =>
  call("/api/sandbox-consent", { method: "PUT", ...json({ statementVersion: 1 }, authed(session)) })

const addProvider = (session: string) =>
  call("/api/sandbox-accounts", {
    method: "POST",
    ...json(
      { provider: "daytona", label: "Work", values: { apiKey: "dtn_secret_value" } },
      authed(session)
    )
  })

const userIdOf = async (session: string): Promise<string> => {
  const response = await call("/api/auth/get-session", { headers: authed(session) })
  return (await readJson(response, SessionUserBody))?.user.id ?? ""
}

const shell = (entries: number) =>
  Array.from({ length: entries }, (_, index) => ({
    key: `entry-${index}`,
    value: { token: `secret-${index}` },
    timestamp: { wallMs: index + 1, counter: 0, deviceId: "mac-1" }
  }))

const record = (id: string, provider: string) => ({
  id,
  provider,
  name: id,
  projectId: "project-1",
  state: "ready",
  createdAt: "2026-12-01T00:00:00.000Z",
  createdOn: "server-mac"
})

beforeEach(async () => {
  await testDb().delete(sandboxSecret)
  await testDb().delete(sandboxConsent)
  await testDb().delete(sandboxRecord)
  await testDb().delete(sandboxArchive)
})

describe("sandbox settings in Codevisor Cloud", () => {
  it("stores nothing until the person agrees, and only a person can agree", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")

    expect((await addProvider(session)).status).toBe(409)
    const upload = await call("/api/sandbox-environment/namespaces/settings", {
      method: "PUT",
      ...json({ entries: shell(1) }, { "x-api-key": machine.apiKey })
    })
    expect(upload.status).toBe(409)
    const byMachine = await call("/api/sandbox-consent", {
      method: "PUT",
      ...json({ statementVersion: 1 }, { "x-api-key": machine.apiKey })
    })
    expect(byMachine.status).toBe(403)
    for (const provider of ["instabox", "daytona"]) {
      const macProfile = await call("/api/sandbox-profiles", {
        method: "POST",
        ...json(
          { name: "Mac", provider, values: { platform: "darwin" } },
          { "x-api-key": machine.apiKey }
        )
      })
      expect(macProfile.status).toBe(403)
    }
    expect(await testDb().$count(sandboxSecret)).toBe(0)

    expect((await agree(session)).status).toBe(200)
    expect((await addProvider(session)).status).toBe(201)
  })

  it("never returns or stores a provider key in the clear", async () => {
    const session = await devLogin()
    await agree(session)

    const created = await addProvider(session)
    const listed = await call("/api/sandbox-accounts", { headers: authed(session) })

    const createdText = await created.text()
    const listedText = await listed.text()
    expect(createdText).not.toContain("dtn_secret_value")
    expect(listedText).not.toContain("dtn_secret_value")
    expect(JSON.parse(createdText)).toMatchObject({ provider: "daytona", secretsSet: ["apiKey"] })
    const rows = await testDb().select({ sealed: sandboxSecret.sealed }).from(sandboxSecret)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.sealed).not.toContain("dtn_secret")
  })

  it("keeps a machine's environment and reports what it holds without any values", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    await agree(session)
    const key = { "x-api-key": machine.apiKey }

    await call("/api/sandbox-environment/namespaces/mcps", {
      method: "PUT",
      ...json({ entries: shell(2) }, key)
    })
    await call("/api/sandbox-environment/git", {
      method: "PUT",
      ...json({ signIns: [{ host: "github.com", token: "ghp_secret_value" }] }, key)
    })
    await call("/api/sandbox-environment/namespaces/harness-shared-accounts", {
      method: "PUT",
      ...json(
        {
          entries: [
            {
              key: "from-a-sandbox",
              value: { credential: { id: "credential-0123456789", cloud: true } },
              timestamp: { wallMs: 1, counter: 0, deviceId: "sandbox" }
            }
          ]
        },
        key
      )
    })
    const refused = await call("/api/sandbox-environment/namespaces/sandbox-accounts", {
      method: "PUT",
      ...json({ entries: shell(1) }, key)
    })
    const status = await call("/api/sandbox-environment", { headers: key })

    expect(refused.status).toBe(400)
    const text = await status.text()
    expect(text).not.toContain("secret")
    expect(JSON.parse(text)).toMatchObject({ gitHosts: ["github.com"], missingBlobs: [] })
    expect(JSON.parse(text).namespaces).toContainEqual({ namespace: "mcps", entries: 2 })
    expect(JSON.parse(text).namespaces).toContainEqual({
      namespace: "harness-shared-accounts",
      entries: 0
    })
  })

  it("adopts a machine's cloud-provider sandboxes once the person agrees, and leaves its own alone", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    const key = { "x-api-key": machine.apiKey }
    const handoff = json(
      {
        accounts: [],
        profiles: [],
        sandboxes: [record("on-daytona", "daytona"), record("on-tart", "tart")]
      },
      key
    )

    expect((await call("/api/sandboxes/import", { method: "POST", ...handoff })).status).toBe(409)
    await agree(session)
    const imported = await call("/api/sandboxes/import", { method: "POST", ...handoff })
    const listed = await call("/api/sandboxes", { headers: authed(session) })

    expect(await imported.json()).toEqual({ adopted: 1 })
    expect(await listed.json()).toEqual([
      { ...record("on-daytona", "daytona"), createdOn: "codevisor-cloud" }
    ])
  })

  it("accepts an archive migration hint from the signed-in app, never from a machine", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    const key = { "x-api-key": machine.apiKey }
    const candidate = { workspaceId: "ws", deviceId: "sandbox-device" }
    const legacy = { ...record("legacy", "daytona"), ...candidate, power: "paused" }
    const check = (headers: Record<string, string>) =>
      call("/api/sandboxes/legacy/archive-check", { method: "POST", ...json(candidate, headers) })

    expect((await check(authed(session))).status).toBe(409)
    await agree(session)
    await call("/api/sandboxes/import", {
      method: "POST",
      ...json({ accounts: [], profiles: [], sandboxes: [legacy] }, key)
    })
    expect((await check(key)).status).toBe(403)
    expect((await check(authed(session))).status).toBe(204)
    const listed = await call("/api/sandboxes/legacy", { headers: authed(session) })
    expect(await listed.json()).toMatchObject({
      power: "paused",
      archiveMigration: { state: "pending" }
    })
  })

  it("tells apps which machine a sandbox is as soon as it redeems its invite, before it comes online", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    await agree(session)
    const sandboxes = [record("joining", "daytona"), record("other", "daytona")]
    const handoff = json({ accounts: [], profiles: [], sandboxes }, { "x-api-key": machine.apiKey })
    await call("/api/sandboxes/import", { method: "POST", ...handoff })
    const token = "sandbox-invite-token-that-is-long-enough"
    await testDb()
      .insert(machineInvite)
      .values({
        tokenHash: await sha256Hex(token),
        userId: await userIdOf(session),
        createdByDeviceId: "codevisor-cloud",
        createdByName: "Codevisor Cloud",
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        ephemeralProvider: "daytona",
        sandboxId: "joining"
      })
    const deviceId = crypto.randomUUID()

    const redeemed = await call("/api/machine/invites/redeem", {
      method: "POST",
      ...json(
        { token, name: "joining", deviceId, publicKey: generateDeviceKeyPair().publicKey },
        {}
      )
    })
    const listed = z
      .array(z.object({ id: z.string(), deviceId: z.string().optional() }))
      .parse(await (await call("/api/sandboxes", { headers: authed(session) })).json())
    const one = await (await call("/api/sandboxes/joining", { headers: authed(session) })).json()

    expect(redeemed.status).toBe(200)
    expect(listed.map((sandbox) => [sandbox.id, sandbox.deviceId])).toEqual([
      ["joining", deviceId],
      ["other", undefined]
    ])
    expect(one).toMatchObject({ id: "joining", deviceId })
  })

  it("lets a phone register its key, read a package sealed to it, and share it with a later device", async () => {
    const session = await devLogin()
    const userId = await userIdOf(session)
    const phone = generateDeviceKeyPair()
    const register = () =>
      call("/api/sandbox-devices/phone-1", {
        method: "PUT",
        ...json({ publicKey: phone.publicKey, name: "iPhone" }, authed(session))
      })
    expect((await register()).status).toBe(409)
    await agree(session)
    expect((await register()).status).toBe(204)
    expect(await (await call("/api/sandbox-devices", { headers: authed(session) })).json()).toEqual(
      {
        devices: [{ deviceId: "phone-1", publicKey: phone.publicKey, name: "iPhone" }]
      }
    )
    const sealed = sealForDevices(
      generateDeviceKeyPair().secretKey,
      [{ deviceId: "phone-1", publicKey: phone.publicKey }],
      new TextEncoder().encode("chats")
    )
    await testDb()
      .insert(sandboxArchive)
      .values({
        userId,
        sandboxId: "archived-1",
        sealed: JSON.stringify(sealed),
        bytes: 1,
        createdAt: Date.now()
      })
    const later = { deviceId: "mac-2", ephemeralPublicKey: "e".repeat(43), key: "k", sender: "s" }

    const read = await call("/api/sandbox-archives/archived-1", { headers: authed(session) })
    const shared = await call("/api/sandbox-archives/archived-1/recipients", {
      method: "POST",
      ...json({ recipients: [later, later] }, authed(session))
    })
    const again = await call("/api/sandbox-archives/archived-1/recipients", {
      method: "POST",
      ...json({ recipients: [later] }, authed(session))
    })
    const bad = await call("/api/sandbox-archives/archived-1/recipients", {
      method: "POST",
      ...json({ recipients: [{ deviceId: "x" }] }, authed(session))
    })
    const [stored] = await testDb()
      .select({ sealed: sandboxArchive.sealed })
      .from(sandboxArchive)
      .where(eq(sandboxArchive.sandboxId, "archived-1"))

    expect(z.object({ sealed: z.string() }).parse(await read.json()).sealed).toBe(
      JSON.stringify(sealed)
    )
    expect(await shared.json()).toEqual({ added: 1 })
    expect(await again.json()).toEqual({ added: 0 })
    expect(bad.status).toBe(400)
    expect(
      parseSealedPackage(stored?.sealed ?? "").recipients.map((recipient) => recipient.deviceId)
    ).toEqual(["phone-1", "mac-2"])
    expect((await call("/api/sandbox-archives/none", { headers: authed(session) })).status).toBe(
      404
    )
  })

  it("hands a destroyed sandbox's sealed package to one of the machines it was sealed for", async () => {
    const session = await devLogin()
    const mac = await connectMachine(session, "mac-studio")
    const laptop = await connectMachine(session, "laptop")
    const sandbox = await connectMachine(session, "sandbox")
    await agree(session)
    await call("/api/sandboxes/import", {
      method: "POST",
      ...json(
        {
          accounts: [],
          profiles: [],
          sandboxes: [{ ...record("on-daytona", "daytona"), deviceId: sandbox.deviceId }]
        },
        { "x-api-key": mac.apiKey }
      )
    })
    const packaged = JSON.stringify(
      sealForDevices(
        sandbox.keys.secretKey,
        [
          { deviceId: mac.deviceId, publicKey: mac.keys.publicKey },
          { deviceId: laptop.deviceId, publicKey: laptop.keys.publicKey }
        ],
        new TextEncoder().encode("{}")
      )
    )
    const claim = (machine: { apiKey: string }) =>
      call("/api/machine/sandbox-archives/on-daytona/claim", {
        method: "POST",
        headers: { "x-api-key": machine.apiKey }
      })

    const byOther = await call("/api/machine/sandbox-archive/on-daytona", {
      method: "PUT",
      headers: { "x-api-key": mac.apiKey },
      body: packaged
    })
    const stored = await call("/api/machine/sandbox-archive/on-daytona", {
      method: "PUT",
      headers: { "x-api-key": sandbox.apiKey },
      body: packaged
    })
    const first = await claim(mac)
    const second = await claim(laptop)
    const notARecipient = await claim(sandbox)

    expect(byOther.status).toBe(403)
    expect(stored.status).toBe(204)
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ sealed: packaged })
    expect(second.status).toBe(409)
    expect(notARecipient.status).toBe(403)
  })

  it("refuses managed runner file uploads, even from a runner installed before the migration", async () => {
    const session = await devLogin()
    const userId = await userIdOf(session)
    const machine = await connectMachine(session, "runner")
    const id = "runner-on-daytona"
    const runner = { projectId: "project", accountId: "account", archiveBase: "base" }
    const sandbox = {
      ...record(id, "daytona"),
      createdOn: "codevisor-cloud",
      deviceId: machine.deviceId,
      runner
    }
    await testDb()
      .insert(sandboxRecord)
      .values({ userId, id, record: JSON.stringify(sandbox), updatedAt: Date.now() })
    const other = await connectMachine(session, "other-machine")
    await agree(session)
    const changeBranch = (apiKey: string, branch: string) =>
      call("/api/machine/sandboxes/" + id + "/branch", {
        method: "PUT",
        ...json({ branch }, { "x-api-key": apiKey })
      })
    expect((await changeBranch(other.apiKey, "main")).status).toBe(403)
    expect((await changeBranch(machine.apiKey, "bad\nbranch")).status).toBe(400)
    const response = await call("/api/machine/sandbox-archive/" + id, {
      method: "PUT",
      headers: { "x-api-key": machine.apiKey },
      body: "private code"
    })
    expect(response.status).toBe(403)
    expect(await testDb().$count(sandboxArchive, eq(sandboxArchive.sandboxId, id))).toBe(0)
  })

  it("keeps managed workspace checkpoints in Cloud when an older Mac tries to import them", async () => {
    const session = await devLogin()
    const userId = await userIdOf(session)
    const mac = await connectMachine(session, "mac")
    const sandboxId = "durable"
    const sealed = JSON.stringify(
      sealForDevices(
        generateDeviceKeyPair().secretKey,
        [{ deviceId: mac.deviceId, publicKey: mac.keys.publicKey }],
        new Uint8Array([1])
      )
    )
    await testDb()
      .insert(sandboxArchive)
      .values({ userId, sandboxId, sealed, bytes: sealed.length, createdAt: Date.now() })
    await testDb()
      .insert(runnerWorkspace)
      .values({ userId, id: "workspace", sandboxId, keyVersion: 1, sealed: "test" })
    const path = "/api/machine/sandbox-archives/" + sandboxId
    const headers = { "x-api-key": mac.apiKey }
    expect((await call(path + "/claim", { method: "POST", headers })).status).toBe(409)
    expect((await call(path, { method: "DELETE", headers })).status).toBe(409)
    expect(await testDb().$count(sandboxArchive, eq(sandboxArchive.sandboxId, sandboxId))).toBe(1)
  })

  it("deletes everything it stored for sandboxes when the last provider is removed", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    await agree(session)
    const account = await readJson(await addProvider(session), z.object({ id: z.string() }))
    await call("/api/sandbox-environment/namespaces/settings", {
      method: "PUT",
      ...json({ entries: shell(1) }, { "x-api-key": machine.apiKey })
    })

    const removed = await call(`/api/sandbox-accounts/${account.id}`, {
      method: "DELETE",
      headers: authed(session)
    })
    const consent = await call("/api/sandbox-consent", { headers: authed(session) })

    expect(removed.status).toBe(204)
    expect(await consent.json()).toMatchObject({ agreed: false })
    const userId = await userIdOf(session)
    expect(await testDb().$count(sandboxSecret, eq(sandboxSecret.userId, userId))).toBe(0)
  })

  it("gives sign-in tokens only to a sandbox it manages", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    await agree(session)

    const response = await call("/api/machine/sandbox-credentials/credential-0123456789/token", {
      method: "POST",
      ...json({}, { "x-api-key": machine.apiKey })
    })

    expect(response.status).toBe(403)
  })
})
