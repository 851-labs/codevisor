import { decode, type EventEnvelope } from "@codevisor/api"
import { Schema } from "effect"
import { afterEach, expect, it, onTestFinished, vi } from "vitest"

import { waitFor } from "../changes-test-support.js"
import { fleet, native as nativeLogin } from "../infra/shared-accounts-test-support.js"
import { makeEventFanout } from "../server-context.js"
import { jsonRequest, makeServices, run, startWithApp } from "../test-support.js"
import { makeAuthFixture } from "./harness-auth-test-support.js"
import { field, idOf } from "./response-test-support.js"
afterEach(() => vi.useRealTimers())

const AccountList = Schema.Struct({
  accounts: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String }))
})

it("reports unavailable account sync when cloud DNS is offline", async () => {
  const machine = await fleet().machine("a")
  const shared = machine.services.sharedAccounts
  const offline = Object.assign(new Error("getaddrinfo ENOTFOUND"), {
    code: "ENOTFOUND",
    syscall: "getaddrinfo"
  })
  const accounts = vi
    .spyOn(shared, "accounts")
    .mockRejectedValueOnce(new TypeError("fetch failed", { cause: offline }))
  onTestFinished(() => accounts.mockRestore())
  const server = await startWithApp(machine.services)
  const result = await jsonRequest(server, "/v1/harnesses/claude-code/shared-accounts", {
    method: "POST",
    body: JSON.stringify({ action: "list" })
  })
  expect(result).toMatchObject({
    status: 503,
    body: { error: "Account sync is unavailable. Try again when connected." }
  })
})

it("manages shared accounts through authenticated HTTP without exposing credential material", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(100_000)
  const f = fleet(),
    m = await f.machine("a")
  const server = await startWithApp(m.services)
  const send = (body: unknown, harness = "codex") =>
    jsonRequest(server, `/v1/harnesses/${harness}/shared-accounts`, {
      method: "POST",
      body: JSON.stringify(body)
    })
  expect((await send({ action: "list" })).body).toEqual({ accounts: [] })
  const created = await send({ action: "create", label: "Work" })
  expect(created.status).toBe(201)
  const accountId = idOf(field(created.body, "account"))
  const login = await send({
    action: "login",
    accountId,
    methodId: "apiKey",
    apiKey: "only-in-request"
  })
  expect(login.status).toBe(200)
  const list = await send({ action: "list" })
  expect(JSON.stringify(list.body)).not.toContain("only-in-request")
  const [first] = decode(AccountList)(list.body).accounts
  if (first === undefined) throw new Error("Expected a shared account")
  const id = first.id
  expect(first.label).toBe("Work")

  for (const action of ["probe", "activate"])
    expect((await send({ action, accountId: id })).status).toBe(200)
  expect((await send({ action: "rename", accountId: id, label: "Personal" })).status).toBe(200)
  expect((await send({ action: "rename", accountId: id, label: " " })).status).toBe(400)
  expect((await send({ action: "probe", accountId: id }, "claude-code")).status).toBe(404)
  expect((await send({ action: "probe" })).status).toBe(404)
  expect((await send({ action: "list" }, "pi")).status).toBe(400)
  expect((await send({ action: "list" }, "gemini")).status).toBe(400)
  expect((await send({ action: "login", accountId: id })).status).toBe(201)
  expect(m.auth.beginLogin).toHaveBeenCalledWith(id, undefined, undefined)
  expect((await send({ action: "answer", accountId: id })).status).toBe(400)
  expect((await send({ action: "answer", accountId: id, flowId: "flow" })).status).toBe(400)
  expect(
    (await send({ action: "answer", accountId: id, flowId: "flow", code: "answer" })).status
  ).toBe(200)
  expect(m.auth.answerLogin).toHaveBeenCalledWith("flow", "answer")
  expect((await send({ action: "cancel", accountId: id })).status).toBe(400)
  expect((await send({ action: "cancel", accountId: id, flowId: "flow" })).status).toBe(200)
  expect(m.auth.cancelLogin).toHaveBeenCalledWith("flow")
  expect((await send({ action: "logout", accountId: id })).status).toBe(200)
  expect((await send({ action: "list" })).body).toEqual({ accounts: [] })
  const second = await m.shared.create("codex")
  expect((await send({ action: "remove", accountId: second.id })).status).toBe(200)
  await run(
    m.db.saveHarnessAccount({
      id: "legacy",
      harnessId: "codex",
      label: "Legacy",
      profileKind: "default",
      authState: "unauthenticated",
      canLogin: true,
      canLogout: false
    })
  )
  expect((await send({ action: "activate", accountId: "legacy" })).status).toBe(404)
  expect((await send({ action: "login", accountId: "legacy", methodId: "apiKey" })).status).toBe(
    500
  )
  expect((await jsonRequest(server, "/v1/harnesses/codex/shared-accounts")).status).toBe(404)
})
it("requires both the shared service and authentication support", async () => {
  const { services } = await makeServices()
  const server = await startWithApp(services)
  expect(
    (
      await jsonRequest(server, "/v1/harnesses/codex/shared-accounts", {
        method: "POST",
        body: JSON.stringify({ action: "list" })
      })
    ).status
  ).toBe(501)
})

it("refuses shared account actions on a machine that syncs accounts but has no harness authentication", async () => {
  const { services } = await makeServices()
  const m = await fleet().machine("a")
  const server = await startWithApp({ ...services, sharedAccounts: m.shared })
  const response = await jsonRequest(server, "/v1/harnesses/codex/shared-accounts", {
    method: "POST",
    body: JSON.stringify({ action: "list" })
  })
  expect(response).toEqual({
    status: 501,
    body: { error: "Update this machine to sync accounts" }
  })
})

it("reconciles received credentials and protects the loopback gateway at the real server router", async () => {
  const f = fleet(),
    a = await f.machine("source"),
    b = await f.machine("target")
  const placeholder = await a.shared.create("claude-code", "Shared")
  await a.shared.saveApiKey(placeholder.id, "fixture-key")
  await a.shared.providers.capture("pi", "default", "anthropic", {
    type: "oauth",
    access: "fixture-access",
    refresh: "fixture-refresh",
    expires: 3_600_000
  })
  const refresh = vi.spyOn(b.auth, "refresh")
  const server = await startWithApp(b.services)
  expect((await jsonRequest(server, "/harness/claude/v1/models")).status).toBe(401)
  expect(
    (await jsonRequest(server, "/harness/provider-token", { method: "POST", body: "{}" })).status
  ).toBe(401)
  const merged = await jsonRequest(server, "/v1/sync/harness-shared-accounts", {
    method: "PUT",
    body: JSON.stringify({ entries: await a.shared.store.entries() })
  })
  expect(merged.status).toBe(200)
  expect(await b.shared.accounts("claude-code", true)).toHaveLength(1)
  expect(
    refresh.mock.calls
      .map(([harnessId]) => harnessId)
      .toSorted((left, right) => (left ?? "").localeCompare(right ?? ""))
  ).toEqual(["claude-code", "pi"])
  const signedInAt = Math.max(
    ...(await a.shared.store.entries()).map((entry) => entry.timestamp.wallMs)
  )
  await waitFor(async () =>
    (await run(b.db.getSyncEntries("harness-readiness"))).some(
      (entry) => entry.key === "server-a" && entry.timestamp.wallMs >= signedInAt
    )
  )
  refresh.mockClear()
  const again = await jsonRequest(server, "/v1/sync/harness-shared-accounts", {
    method: "PUT",
    body: JSON.stringify({ entries: await a.shared.store.entries() })
  })
  expect(again.status).toBe(200)
  expect(refresh).not.toHaveBeenCalled()
  expect(
    (await jsonRequest(server, "/v1/sync/credentials/reconcile", { method: "POST", body: "{}" }))
      .status
  ).toBe(200)
  const { services } = await makeServices()
  const old = await startWithApp(services)
  expect((await jsonRequest(old, "/harness/claude/v1/models")).status).toBe(501)
  expect(
    (await jsonRequest(old, "/harness/provider-token", { method: "POST", body: "{}" })).status
  ).toBe(501)
})

it("scopes provider OAuth to shared settings and filters uninspected plugins at the HTTP boundary", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(1000)
  const host = await fleet().machine("provider-routes")
  const auth = { ...makeAuthFixture().auth }
  const services = { ...host.services, auth }
  const server = await startWithApp(services)
  const send = (harness: string, body: unknown) =>
    jsonRequest(server, `/v1/harnesses/${harness}/shared-accounts`, {
      method: "POST",
      body: JSON.stringify(body)
    })
  const native = {
    type: "oauth",
    access: "fixture-access",
    refresh: "never-in-response",
    expires: 3_600_000
  }
  await host.shared.providers.capture("pi", "default", "anthropic", native)
  auth.piProviders = vi.fn<NonNullable<typeof auth.piProviders>>(async () => [
    { id: "anthropic", name: "Anthropic", methods: ["oauth", "api_key"] },
    { id: "openai", name: "OpenAI", methods: ["api_key"], credentialType: "api_key" }
  ])
  const pi = await send("pi", { action: "providers" })
  expect(pi.status).toBe(200)
  expect(pi.body).toMatchObject({
    piProviders: [{ id: "anthropic", credentialType: "oauth" }, { id: "openai" }]
  })
  expect(JSON.stringify(pi.body)).not.toContain("never-in-response")
  expect(JSON.stringify(pi.body)).not.toContain('"credentialType":"api_key"')
  expect(
    (await send("pi", { action: "login", providerId: "anthropic", methodId: "oauth" })).status
  ).toBe(201)
  expect(auth.beginPiLogin).toHaveBeenCalledWith("anthropic", "oauth")
  for (const input of [
    { action: "login" },
    { action: "login", providerId: "unknown" },
    { action: "login", providerId: "anthropic", methodId: "api_key" },
    { action: "remove" },
    { action: "list" }
  ])
    expect((await send("pi", input)).status).toBe(400)
  expect((await send("pi", { action: "logout", providerId: "anthropic" })).status).toBe(200)
  expect(await host.shared.providers.configured("pi", "default")).toEqual([])
  delete auth.piProviders
  expect((await send("pi", { action: "providers" })).status).toBe(501)
  delete auth.beginPiLogin
  expect(
    (await send("pi", { action: "login", providerId: "anthropic", methodId: "oauth" })).status
  ).toBe(400)
  expect((await send("opencode", { action: "providers" })).status).toBe(404)
  const sharedProfile = "shared-6f1d2a3b-0c4e-4f5a-9b8c-7d6e5f4a3b2c"
  auth.sharedOpenCodeProfiles = vi.fn<NonNullable<typeof auth.sharedOpenCodeProfiles>>(async () => {
    await run(
      host.db.saveHarnessAccount({
        id: sharedProfile,
        harnessId: "opencode",
        label: "Work",
        profileKind: "managed",
        authState: "unauthenticated",
        canLogin: true,
        canLogout: false
      })
    )
    return []
  })
  auth.openCodeProviders = vi.fn<NonNullable<typeof auth.openCodeProviders>>(async () => [])
  expect((await send("opencode", { action: "providers", accountId: sharedProfile })).status).toBe(
    404
  )
  const profiles = JSON.stringify({ profiles: [{ id: sharedProfile, label: "Work" }] })
  await run(
    host.db.mergeSyncEntries("harness-credentials", [
      {
        key: "profiles:opencode",
        value: profiles,
        timestamp: { wallMs: 1000, counter: 0, deviceId: "test" }
      }
    ])
  )
  expect((await send("opencode", { action: "providers", accountId: sharedProfile })).status).toBe(
    200
  )
  expect(auth.sharedOpenCodeProfiles).toHaveBeenCalledWith(profiles)
  delete auth.sharedOpenCodeProfiles
  await run(
    host.db.saveHarnessAccount({
      id: "oc-default",
      harnessId: "opencode",
      label: "Default",
      profileKind: "default",
      authState: "authenticated",
      canLogin: true,
      canLogout: true
    })
  )
  auth.openCodeProviders = vi.fn<NonNullable<typeof auth.openCodeProviders>>(async () => [
    {
      id: "openai",
      name: "OpenAI",
      methods: [{ id: "0", type: "oauth", label: "ChatGPT", prompts: [] }]
    },
    {
      id: "opencode",
      name: "OpenCode Console",
      methods: [{ id: "device", type: "oauth", label: "OpenCode Console account", prompts: [] }]
    },
    {
      id: "custom",
      name: "Custom",
      credentialType: "oauth",
      methods: [
        { id: "0", type: "oauth", label: "Custom OAuth", prompts: [] },
        { id: "1", type: "api", label: "API key", prompts: [] }
      ]
    }
  ])
  await host.shared.providers.capture("opencode", "default", "openai", native)
  expect(
    (await send("opencode", { action: "providers", accountId: "oc-default" })).body
  ).toMatchObject({
    openCodeProviders: [
      { id: "openai", credentialType: "oauth" },
      { id: "opencode", methods: [{ id: "device", type: "oauth" }] },
      { id: "custom", methods: [{ id: "1", type: "api" }] }
    ]
  })
  expect(
    (
      await send("opencode", {
        action: "login",
        providerId: "openai",
        methodId: "0",
        inputs: { plan: "plus" }
      })
    ).status
  ).toBe(201)
  expect(auth.beginOpenCodeLogin).toHaveBeenCalledWith("oc-default", "openai", "0", {
    plan: "plus"
  })
  expect((await send("opencode", { action: "login", providerId: "openai" })).status).toBe(400)
  delete auth.beginOpenCodeLogin
  expect(
    (await send("opencode", { action: "login", providerId: "openai", methodId: "0" })).status
  ).toBe(400)
  expect((await send("opencode", { action: "remove", providerId: "openai" })).status).toBe(200)
  delete auth.openCodeProviders
  expect((await send("opencode", { action: "providers" })).status).toBe(501)
  expect((await send("grok-build", { action: "providers" })).status).toBe(400)
  const codex = await host.shared.create("codex")
  expect((await send("codex", { action: "providers", accountId: codex.id })).status).toBe(400)
})

it("tells connected apps once it has signed this machine's Claude Code out", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(100_000)
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  onTestFinished(() => errors.mockRestore())
  const m = await fleet().machine("a")
  m.claude.signIn({
    ...nativeLogin("alice"),
    harnessId: "claude-code",
    ownership: "managed",
    refreshToken: "machine-refresh"
  })
  const fanout = await run(makeEventFanout)
  const published = Promise.withResolvers<EventEnvelope>()
  fanout.subscribe((event) => {
    if (event.kind === "harness.notice") published.resolve(event)
  })

  await startWithApp(m.services, fanout)
  await m.shared.transferClaudeCodeLogin()

  expect(await published.promise).toMatchObject({
    subjectId: "claude-code",
    payload: await m.shared.notice("claude-code")
  })
})

it("tells connected apps and auto-resume when this machine switches shared accounts", async () => {
  const m = await fleet().machine("a")
  for (const label of ["Personal", "Work"]) {
    const placeholder = await m.shared.create("claude-code", label)
    await m.shared.saveApiKey(placeholder.id, `${label}-key`)
  }
  const accounts = await m.shared.accounts("claude-code", true)
  const next = accounts?.find((account) => !account.isActive)
  if (next === undefined) throw new Error("Expected an inactive shared account")
  const fanout = await run(makeEventFanout)
  const published = Promise.withResolvers<EventEnvelope>()
  fanout.subscribe((event) => {
    if (event.kind === "harness.auth.updated") published.resolve(event)
  })
  await startWithApp(m.services, fanout)

  await m.shared.activate("claude-code", next.id)

  expect(await published.promise).toMatchObject({
    subjectId: "claude-code",
    payload: { activeAccountId: next.id }
  })
})
