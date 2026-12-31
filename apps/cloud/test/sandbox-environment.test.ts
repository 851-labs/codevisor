import { SANDBOX_STATEMENT_VERSION } from "@codevisor/api"
import { SELF } from "cloudflare:test"
import { expect, it } from "vitest"

import { machineEnvironment } from "../src/sandboxes/environment.js"
import { sandboxRecords, type StoredSandbox } from "../src/sandboxes/records.js"
import { runnerAccount } from "../src/sandboxes/runner-setup.js"
import { sandboxServices } from "../src/sandboxes/services.js"
import { credentialCoordinator, seedSandboxCredential } from "../src/sandboxes/token-routes.js"
import type { SignInBundle } from "../src/sandboxes/tokens.js"
import { authed, BASE, expectDefined } from "./cloud-test-support.js"
import { testEnv } from "./database-test-support.js"
import { testSandboxRuntime } from "./harness/sandbox-runtime.js"
import { machineIdentity, signUpUser } from "./inbox-test-support.js"
import { readJson, SessionUserBody } from "./json-test-support.js"

const url = "https://mcp.example.com/mcp"
const catalogId = "dev.codevisor/1password"
const expiresAt = Number.MAX_SAFE_INTEGER
const timestamp = { wallMs: 1, counter: 0, deviceId: "source" }

const client = async () => {
  const token = await signUpUser()
  const headers = authed(token)
  const session = await SELF.fetch(BASE + "/api/auth/get-session", { headers })
  const { user } = expectDefined(await readJson(session, SessionUserBody))
  const env = { ...testEnv(), sandboxRuntime: testSandboxRuntime }
  const services = sandboxServices(env)
  const environment = machineEnvironment(services.store, user.id)
  const put = (path: string, body: unknown, auth = headers) =>
    SELF.fetch(BASE + "/api/sandbox-environment/" + path, {
      method: "PUT",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify(body)
    })
  const agree = (version: number = SANDBOX_STATEMENT_VERSION) =>
    services.store.agree(user.id, version)
  const seed = (bundle: SignInBundle) => seedSandboxCredential(env, services, user.id, bundle)
  const revoke = (id: string) => credentialCoordinator(env, user.id, id)({ action: "revoke" })
  const records = sandboxRecords(services.store, user.id)
  return { agree, put, headers, environment, token, records, seed, revoke }
}

const runner = async (owner: Awaited<ReturnType<typeof client>>, accountId: string) => {
  const { deviceId, apiKey } = await machineIdentity(owner.token)
  const id = crypto.randomUUID()
  const assign = (change: Partial<StoredSandbox> = {}) =>
    owner.records.put({
      id,
      deviceId,
      name: "Sandbox",
      provider: "daytona",
      platform: "linux",
      state: "ready",
      createdOn: "codevisor-cloud",
      createdAt: "2026-12-01T00:00:00.000Z",
      projectId: "source",
      runner: { projectId: "remote", harnessId: "claude-code", accountId, archiveBase: "base" },
      ...change
    })
  await assign()
  const snapshot = (key = apiKey, sandboxId: string = id, query = "") =>
    SELF.fetch(BASE + "/api/machine/sandboxes/" + sandboxId + "/environment" + query, {
      headers: { "x-api-key": key }
    })
  const token = (credentialId: string, key = apiKey) =>
    SELF.fetch(BASE + "/api/machine/sandbox-credentials/" + credentialId + "/token", {
      method: "POST",
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: "{}"
    })
  return { assign, deviceId, snapshot, token, apiKey }
}

it("keeps the machine's harness preference when saving a Cloud sign-in", async () => {
  const { put, agree, environment } = await client()
  await agree()
  const preference = { key: "codex", value: { installed: true, enabled: false }, timestamp }
  await environment.merge("harnesses", [preference])

  expect((await put("sign-ins/codex", { apiKey: "test-key" })).status).toBe(200)
  expect(await environment.entries("harnesses")).toEqual([preference])
})

it("configures both harnesses, Git and a project before pairing any machine", async () => {
  const { put, agree, headers, environment } = await client()
  const codex = { apiKey: "codex-secret", label: "Work" }
  expect((await put("sign-ins/codex", codex)).status).toBe(409)
  expect((await put("plugins/web", { url })).status).toBe(409)
  await agree()
  expect((await put("namespaces/mcps", { entries: [] })).status).toBe(403)
  expect((await put("sign-ins/unknown", codex)).status).toBe(400)
  expect((await put("sign-ins/codex", { ...codex, credential: {} })).status).toBe(400)
  const [first, second] = await Promise.all([
    put("sign-ins/codex", codex),
    put("sign-ins/claude-code", { apiKey: "claude-secret" })
  ])
  const work = { harnessId: "codex", id: expect.stringMatching(/^shared-/), label: "Work" }
  const personal = {
    harnessId: "claude-code",
    id: expect.stringMatching(/^shared-/),
    label: "Claude Code"
  }
  expect(await first.json()).toEqual(work)
  expect(await second.json()).toEqual(personal)
  expect(await runnerAccount(environment, "codex")).toBeDefined()
  expect(await runnerAccount(environment, "claude-code")).toBeDefined()
  expect(
    (await put("git", { signIns: [{ host: "github.com", token: "git-secret" }] })).status
  ).toBe(204)
  expect((await put("projects", { projects: [{ id: "new", name: "First" }] })).status).toBe(204)
  const listed = await SELF.fetch(BASE + "/api/sandbox-projects", { headers })
  expect(await listed.json()).toEqual({
    projects: [{ id: "new", name: "First", machineId: "codevisor-cloud" }]
  })
  expect((await put("plugins/web", { url, bearerToken: "plugin-secret" })).status).toBe(200)
  const status = await SELF.fetch(BASE + "/api/sandbox-environment", { headers })
  expect(status.headers.get("cache-control")).toContain("no-store")
  const body = await status.json()
  expect(body).toMatchObject({
    holdsProjects: true,
    gitHosts: ["github.com"],
    signIns: expect.arrayContaining([
      { ...work, selected: true },
      { ...personal, selected: true }
    ]),
    plugins: [{ name: "web", enabled: true }]
  })
  expect(JSON.stringify(body)).not.toContain("-secret")
})

it("rotates a pinned sign-in in place without following account switches or reviving revoked pointers", async () => {
  const owner = await client()
  await owner.agree()
  const save = (accessToken: string, subject = "alice") =>
    owner.put("sign-ins/claude-code", { accessToken, subject, expiresAt, refreshToken: "private" })
  const selected = async () => expectDefined(await runnerAccount(owner.environment, "claude-code"))
  expect((await save("initial")).status).toBe(200)
  const original = await selected()
  const guest = await runner(owner, original.accountId)
  const { id } = original.credential
  expect((await save("updated")).status).toBe(200)
  expect((await selected()).credential.id).toBe(id)
  expect((await save("other", "bob")).status).toBe(200)
  expect((await guest.token((await selected()).credential.id)).status).toBe(403)
  const token = await (await guest.token(id)).json()
  expect(token).toMatchObject({
    accessToken: "updated",
    subject: "alice",
    harnessId: "claude-code"
  })
  expect(token).not.toHaveProperty("refreshToken")
  await owner.revoke(id)
  expect((await guest.token(id)).status).toBe(409)
  expect((await save("reconnected")).status).toBe(200)
  expect((await selected()).credential.id).not.toBe(id)
  expect((await guest.token(id)).status).toBe(403)
})

it("derives stdio launch details only from bundled catalog IDs", async () => {
  const owner = await client()
  await owner.agree()
  for (const input of [
    { catalogId: "dev.codevisor/unknown" },
    { catalogId, command: "sh" },
    { catalogId, args: ["-c", "echo no"] },
    { catalogId, env: { NODE_OPTIONS: "unsafe" } },
    { catalogId, url },
    { url: "http://localhost" }
  ])
    expect((await owner.put("plugins/vault", input)).status).toBe(400)
  const saved = await owner.put("plugins/vault", { catalogId })
  expect(await saved.json()).toEqual({ name: "vault", enabled: true })
  const guest = await runner(owner, "work")
  const machine = { "x-api-key": guest.apiKey }
  expect((await owner.put("plugins/vault", { catalogId, enabled: false }, machine)).status).toBe(
    403
  )
  expect((await owner.put("sign-ins/codex", { apiKey: "secret" }, machine)).status).toBe(403)
  expect(await (await guest.snapshot()).json()).toMatchObject({
    namespaces: [
      {
        namespace: "mcps",
        entries: [
          {
            key: "vault",
            value: {
              name: "vault",
              catalogId,
              enabled: true,
              command: "codevisor-plugin",
              args: [catalogId],
              transport: "stdio",
              authType: "none"
            }
          }
        ]
      },
      { namespace: "plugin-accounts", entries: [] }
    ]
  })
})

const empty = {
  namespaces: [
    { namespace: "mcps", entries: [] },
    { namespace: "plugin-accounts", entries: [] }
  ]
}

it("tells a sandbox the owner's feature flags only when it asks for them", async () => {
  const owner = await client()
  await owner.agree()
  const guest = await runner(owner, "work")
  const flag = { key: "feed", value: true, timestamp }
  await owner.environment.merge("feature-flags", [flag])

  expect(await (await guest.snapshot()).json()).toEqual(empty)
  const asked = await guest.snapshot(guest.apiKey, undefined, "?include=feature-flags")
  expect(await asked.json()).toEqual({
    namespaces: [...empty.namespaces, { namespace: "feature-flags", entries: [flag] }]
  })
})

it("restricts bundled account fields to the enabled integration and its assigned device", async () => {
  const owner = await client()
  await owner.agree()
  const guest = await runner(owner, "work")
  const other = await machineIdentity(owner.token)
  const credential = await owner.seed({
    harnessId: "plugin",
    subject: "vault-account",
    providerId: catalogId,
    authMethod: "apiKey",
    ownership: "managed",
    accessToken: "",
    expiresAt,
    credential: { secrets: { serviceAccountToken: "allowed", unrelated: "private" } }
  })
  const account = {
    id: "vault-account",
    label: "Team",
    plugin: catalogId,
    method: "fields",
    values: {},
    secretsSet: ["serviceAccountToken"],
    status: "ok",
    createdAt: "2026-12-01T00:00:00.000Z",
    credential
  }
  await owner.environment.merge("plugin-accounts", [{ key: account.id, value: account, timestamp }])
  expect((await guest.token(credential.id)).status).toBe(403)
  await owner.put("plugins/vault", { catalogId })
  expect((await guest.snapshot(other.apiKey)).status).toBe(403)
  expect((await guest.snapshot(guest.apiKey, "other")).status).toBe(403)
  expect((await guest.token(credential.id, other.apiKey)).status).toBe(403)
  const snapshot = await (await guest.snapshot()).json()
  expect(snapshot).toMatchObject({
    namespaces: [
      { namespace: "mcps", entries: [{ key: "vault" }] },
      {
        namespace: "plugin-accounts",
        entries: [{ key: account.id, value: { credential: { id: credential.id, cloud: true } } }]
      }
    ]
  })
  expect(JSON.stringify(snapshot)).not.toContain(credential.key)
  const token = await (await guest.token(credential.id)).json()
  expect(token).toMatchObject({ credential: { secrets: { serviceAccountToken: "allowed" } } })
  expect(JSON.stringify(token)).not.toContain("private")
  await owner.put("plugins/vault", { catalogId, enabled: false })
  expect((await guest.token(credential.id)).status).toBe(403)
  expect(await (await guest.snapshot()).json()).toEqual(empty)
})

it("checks MCP resource, overlays, assignment and consent on every environment and token read", async () => {
  const owner = await client()
  await owner.agree()
  const guest = await runner(owner, "work")
  const oauthCredential = await owner.seed({
    harnessId: "mcp",
    subject: url,
    accessToken: "allowed",
    expiresAt,
    ownership: "managed",
    refreshToken: "private",
    credential: { resource: url, client: { client_secret: "private" } }
  })
  const configure = (endpoint: string, wallMs: number) =>
    owner.environment.merge("mcps", [
      {
        key: "web",
        timestamp: { ...timestamp, wallMs },
        value: {
          name: "web",
          transport: "http",
          enabled: true,
          url: endpoint,
          authType: "oauth",
          oauthCredential
        }
      }
    ])
  const token = () => guest.token(oauthCredential.id)
  await configure("https://other.example.com/mcp", 1)
  expect((await token()).status).toBe(403)
  await configure(url, 2)
  const snapshot = await (await guest.snapshot()).json()
  expect(snapshot).toMatchObject({
    namespaces: [
      {
        namespace: "mcps",
        entries: [{ value: { oauthCredential: { id: oauthCredential.id, cloud: true } } }]
      },
      { namespace: "plugin-accounts", entries: [] }
    ]
  })
  expect(JSON.stringify(snapshot)).not.toContain(oauthCredential.key)
  expect(await (await token()).json()).toEqual({
    harnessId: "mcp",
    subject: url,
    accessToken: "allowed",
    expiresAt,
    ownership: "managed"
  })
  const overlay = { key: "enable|" + guest.deviceId + "|web", value: { enabled: false }, timestamp }
  await owner.environment.merge("mcp-overlays", [overlay])
  expect(await (await guest.snapshot()).json()).toEqual(empty)
  expect((await token()).status).toBe(403)
  await owner.environment.merge("mcp-overlays", [
    { ...overlay, deleted: true, timestamp: { ...timestamp, wallMs: 3 } }
  ])
  expect((await token()).status).toBe(200)
  await guest.assign({ power: "paused" })
  expect((await token()).status).toBe(403)
  expect((await guest.snapshot()).status).toBe(403)
  await guest.assign()
  await owner.agree(SANDBOX_STATEMENT_VERSION - 1)
  expect((await token()).status).toBe(409)
  expect((await guest.snapshot()).status).toBe(409)
})
