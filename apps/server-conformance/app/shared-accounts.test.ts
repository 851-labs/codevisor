import { execFile } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

import type { HarnessAccountContext } from "@codevisor/agent-runtime"
import { decode, SessionSummary } from "@codevisor/api"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { setForTest, startWithStandIns, type StandInServer } from "./stand-in-server.js"
import { codexToken, openSignInHosts } from "./stand-in-sign-ins.js"

const SLOW = { timeout: 7_000, interval: 50 }
const HOUR_MS = 3_600_000
const run = promisify(execFile)

interface Listed {
  readonly id: string
  readonly methods: ReadonlyArray<{ readonly id: string }>
}

const PI = {
  id: "pi",
  name: "Pi",
  symbolName: "pi",
  source: "bundled",
  enabled: true,
  launchKind: "bundled",
  readiness: { state: "ready" },
  configOptions: []
}

interface Shared {
  readonly accounts: ReadonlyArray<Readonly<Record<string, unknown>>>
  readonly account: Readonly<Record<string, unknown>> & { readonly id: string }
  readonly flow: { readonly id: string }
  readonly piFlow: { readonly id: string }
}

const openStand = async (
  names: ReadonlyArray<string>,
  prepare: (home: string) => void = () => undefined
) => {
  const hosts = await openSignInHosts()
  const stand = await startWithStandIns(names, {}, undefined, prepare)
  const act = async (harness: string, body: object) => {
    const answer = await jsonRequest(stand.server, `/v1/harnesses/${harness}/shared-accounts`, {
      method: "POST",
      body: JSON.stringify(body)
    })
    return { status: answer.status, body: shaped<Shared>(answer.body) }
  }
  const accountsOf = async (harness: string) =>
    (await act(harness, { action: "list" })).body.accounts
  return { hosts, stand, act, accountsOf }
}

const contextOf = async (
  stand: StandInServer,
  harness: string
): Promise<HarnessAccountContext & { chat: string }> => {
  const folder = join(stand.home, "project")
  mkdirSync(folder, { recursive: true })
  const started = vi.spyOn(stand.agents, "createAgentSession")
  const post = (path: string, body: object) =>
    jsonRequest(stand.server, path, { method: "POST", body: JSON.stringify(body) })
  await post("/v1/projects", { folderPath: folder, id: "project", name: "Project" })
  const made = await post("/v1/sessions", {
    projectId: "project",
    harnessId: harness,
    title: "Chat"
  })
  expect(made.status).toBe(201)
  const account = started.mock.lastCall?.[3]
  if (account === undefined) throw new Error("The agent started without an account")
  return { ...account, chat: decode(SessionSummary)(made.body).id }
}

const documentAt = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"))

describe("shared Codex accounts", () => {
  it("moves a sign-in into the shared list and keeps its agents' token fresh", async () => {
    const { hosts, stand, act, accountsOf } = await openStand(["codex"])
    const first = codexToken("first")
    writeFileSync(
      join(stand.home, "codex-grant.json"),
      JSON.stringify({
        tokens: {
          access_token: first,
          id_token: first,
          refresh_token: "codex-refresh-1",
          account_id: "org-1"
        }
      })
    )

    const made = await act("codex", { action: "create", label: "Work" })
    expect(made).toMatchObject({
      status: 201,
      body: { account: { harnessId: "codex", label: "Work" } }
    })
    const begun = await act("codex", { action: "login", accountId: made.body.account.id })
    expect(begun).toMatchObject({
      status: 201,
      body: { flow: { kind: "browser", url: "https://auth.example/codex" } }
    })
    writeFileSync(join(stand.home, "codex-decision"), "yes")
    await vi.waitFor(async () => {
      expect(await accountsOf("codex")).toEqual([
        expect.objectContaining({
          id: expect.stringMatching(/^shared-[0-9a-f]{32}$/),
          authState: "authenticated",
          email: "worker@example.com",
          isActive: true
        })
      ])
    }, SLOW)

    const agent = await contextOf(stand, "codex")
    expect(await agent.oauth?.token()).toEqual({
      accessToken: first,
      accountId: "org-1",
      planType: "pro"
    })
    const renewed = await agent.oauth?.token(first)
    expect(renewed?.accessToken).not.toBe(first)
    expect(hosts.calls).toEqual([
      expect.objectContaining({
        said: expect.objectContaining({
          grant_type: "refresh_token",
          refresh_token: "codex-refresh-1"
        })
      })
    ])

    const [account] = await accountsOf("codex")
    expect(await act("codex", { action: "logout", accountId: account?.["id"] })).toMatchObject({
      status: 200
    })
    expect(await accountsOf("codex")).toEqual([])
  })

  it("adopts the login this machine already has without taking its refresh token", async () => {
    const mine = codexToken("mine")
    const { stand, accountsOf } = await openStand(["codex"], (home) => {
      mkdirSync(join(home, ".codex"))
      writeFileSync(
        join(home, ".codex/auth.json"),
        JSON.stringify({
          tokens: { access_token: mine, id_token: mine, refresh_token: "mine", account_id: "org-1" }
        })
      )
    })
    expect(await accountsOf("codex")).toEqual([
      expect.objectContaining({
        email: "worker@example.com",
        authState: "authenticated",
        isActive: true
      })
    ])
    const agent = await contextOf(stand, "codex")
    expect(await agent.oauth?.token()).toMatchObject({ accessToken: mine })
    await expect(agent.oauth?.token(mine)).rejects.toThrow()
    expect(documentAt(join(stand.home, ".codex/auth.json"))).toMatchObject({
      tokens: { refresh_token: "mine" }
    })
  })

  it("shares an API key and renames its account", async () => {
    const { act, accountsOf } = await openStand(["codex"])
    const { account } = (await act("codex", { action: "create" })).body
    const saved = await act("codex", {
      action: "login",
      accountId: account.id,
      methodId: "apiKey",
      apiKey: " sk-test "
    })
    expect(saved).toEqual({
      status: 200,
      body: { flow: { id: account.id, accountId: account.id, kind: "complete" } }
    })
    const [kept] = await accountsOf("codex")
    expect(kept).toMatchObject({ authState: "authenticated", authMethod: "apiKey", isActive: true })

    expect(await act("codex", { action: "rename", accountId: kept?.["id"], label: " " })).toEqual({
      status: 400,
      body: { error: "Enter an account name" }
    })
    expect(
      await act("codex", { action: "rename", accountId: kept?.["id"], label: "Billing" })
    ).toMatchObject({
      body: { account: { label: "Billing" } }
    })
    expect(await act("codex", { action: "activate", accountId: kept?.["id"] })).toMatchObject({
      body: { accounts: [{ label: "Billing", isActive: true }] }
    })
  })

  it("refuses what an account can't do", async () => {
    const { act } = await openStand(["codex"])
    const { account } = (await act("codex", { action: "create" })).body
    const refusals = [
      ["codex", { action: "dance" }, 400],
      ["codex", { action: "probe", accountId: "nobody" }, 404],
      ["codex", { action: "answer", accountId: account.id }, 400],
      ["codex", { action: "cancel", accountId: account.id }, 400],
      ["codex", { action: "providers", accountId: account.id }, 400],
      ["cursor", { action: "list" }, 400],
      ["grok-build", { action: "create" }, 400],
      ["pi", { action: "login", providerId: "openai", methodId: "oauth" }, 400],
      ["opencode", { action: "providers", accountId: "nobody" }, 404]
    ] as const
    for (const [harness, body, status] of refusals) {
      expect({ harness, body, status: (await act(harness, body)).status }).toEqual({
        harness,
        body,
        status
      })
    }
  })
})

describe("shared Claude accounts", () => {
  it("answers an agent's requests with the shared sign-in and renews it when refused", async () => {
    const { hosts, stand, act, accountsOf } = await openStand(["claude"])
    const credentials = {
      claudeAiOauth: {
        accessToken: "claude-access-1",
        refreshToken: "claude-refresh-1",
        expiresAt: Date.now() + HOUR_MS,
        scopes: ["user:inference"]
      }
    }
    const settings = {
      oauthAccount: {
        accountUuid: "claude-1",
        organizationUuid: "org-1",
        emailAddress: "worker@example.com"
      }
    }
    writeFileSync(join(stand.home, "claude-grant.json"), JSON.stringify({ credentials, settings }))
    const { account } = (await act("claude-code", { action: "create" })).body
    const { flow } = (await act("claude-code", { action: "login", accountId: account.id })).body
    const answered = await act("claude-code", {
      action: "answer",
      accountId: account.id,
      flowId: flow.id,
      code: "good#s1"
    })
    expect(answered).toMatchObject({ status: 200, body: { flow: { kind: "complete" } } })
    expect(await accountsOf("claude-code")).toMatchObject([
      {
        authState: "authenticated",
        email: "worker@example.com",
        organizationId: "org-1",
        isActive: true
      }
    ])

    const { env = {}, chat } = await contextOf(stand, "claude-code")
    const base = env["ANTHROPIC_BASE_URL"] ?? ""
    expect(base).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/harness/claude/chats/${chat}$`))
    const ask = (bearer: string, path = "/v1/messages") =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearer}`,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: "{}"
      })
    const bearer = env["CLAUDE_CODE_OAUTH_TOKEN"] ?? ""
    expect(await (await ask(bearer)).json()).toEqual({
      heard: "Bearer claude-access-1",
      version: "2023-06-01"
    })
    hosts.revoked.add("Bearer claude-access-1")
    expect(await (await ask(bearer)).json()).toMatchObject({ heard: "Bearer claude-access-2" })
    expect((await ask("someone-else")).status).toBe(401)
    expect((await ask(bearer, "/v1/files")).status).toBe(404)

    hosts.revoked.add("Bearer claude-access-2")
    hosts.goOffline()
    expect((await ask(bearer)).status).toBe(503)
  })

  it("is signed out after a restart in the middle of a sign-in, and can sign in again", async () => {
    const { stand, act, accountsOf } = await openStand(["claude"])
    const { account } = (await act("claude-code", { action: "create" })).body
    await act("claude-code", { action: "login", accountId: account.id })
    expect(await accountsOf("claude-code")).toMatchObject([{ authState: "checking" }])

    const restarted = await stand.startAgain()
    const ask = async (body: object) => {
      const answer = await jsonRequest(restarted, "/v1/harnesses/claude-code/shared-accounts", {
        method: "POST",
        body: JSON.stringify(body)
      })
      return shaped<Shared>(answer.body)
    }
    await vi.waitFor(
      async () =>
        expect((await ask({ action: "list" })).accounts).toMatchObject([
          { authState: "unauthenticated", canLogin: true }
        ]),
      SLOW
    )
    const { flow } = await ask({ action: "login", accountId: account.id })
    expect(flow).toMatchObject({ kind: "pasteCode" })
  })
})

describe("shared Grok accounts", () => {
  it("signs in with a device code and hands agents a program that prints the token", async () => {
    const { hosts, stand, act, accountsOf } = await openStand([])
    const [account] = await accountsOf("grok-build")
    expect(account).toMatchObject({
      harnessId: "grok-build",
      authState: "unauthenticated",
      canLogin: true
    })
    const begun = await act("grok-build", { action: "login", accountId: account?.["id"] })
    expect(begun).toMatchObject({
      status: 201,
      body: {
        flow: {
          kind: "deviceCode",
          userCode: "ABCD-1234",
          verificationUrl: "https://accounts.x.ai/device?user_code=ABCD-1234"
        }
      }
    })
    hosts.approve()
    await vi.waitFor(async () => {
      expect(await accountsOf("grok-build")).toMatchObject([
        { authState: "authenticated", canLogout: true }
      ])
    }, SLOW)

    const { env = {} } = await contextOf(stand, "grok-build")
    const print = async (settings: object = {}): Promise<unknown> => {
      const command = env["GROK_AUTH_PROVIDER_COMMAND"] ?? "false"
      if (process.platform === "win32") {
        const { stdout } = await run("cmd.exe", ["/d", "/s", "/c", `"${command}"`], {
          windowsVerbatimArguments: true,
          env: {
            SystemRoot: process.env["SystemRoot"],
            GROK_HOME: env["GROK_HOME"],
            ...settings
          }
        })
        return JSON.parse(stdout)
      }
      const { stdout } = await run("/bin/sh", ["-c", command], {
        env: { PATH: "/usr/bin:/bin", ...settings }
      })
      return JSON.parse(stdout)
    }
    expect(await print()).toMatchObject({
      issuer: "https://auth.x.ai",
      access_token: expect.any(String)
    })
    expect(await print({ GROK_AUTH_EXPIRED: "1" })).toMatchObject({ access_token: "xai-access-2" })

    await act("grok-build", { action: "logout", accountId: account?.["id"] })
    expect(await accountsOf("grok-build")).toMatchObject([{ authState: "unauthenticated" }])
  })
})

const signInToOpenAI = async () => {
  const { hosts, stand, act } = await openStand(["opencode"])
  const access = codexToken("opencode")
  writeFileSync(
    join(stand.home, "opencode-grant.json"),
    JSON.stringify({
      access,
      refresh: "codex-refresh-1",
      expires: Date.now() + HOUR_MS,
      accountId: "org-1"
    })
  )
  const made = await jsonRequest(stand.server, "/v1/harnesses/opencode/accounts", {
    method: "POST",
    body: `{"label":"Work"}`
  })
  const { id: accountId } = shaped<{ readonly id: string }>(made.body)
  await jsonRequest(stand.server, `/v1/harnesses/opencode/accounts/${accountId}/activate`, {
    method: "POST"
  })
  const providers = async () => (await act("opencode", { action: "providers", accountId })).body
  const listed = shaped<{ readonly openCodeProviders?: ReadonlyArray<Listed> }>(await providers())
  const openai = listed.openCodeProviders?.find(({ id }) => id === "openai")
  expect(openai).toMatchObject({ methods: [{ type: "oauth" }] })
  expect(listed.openCodeProviders?.find(({ id }) => id === "acme")?.methods).not.toContainEqual(
    expect.objectContaining({ type: "oauth" })
  )
  const begun = await act("opencode", {
    action: "login",
    accountId,
    providerId: "openai",
    methodId: openai?.methods[0]?.id
  })
  expect(begun.status).toBe(201)
  await vi.waitFor(async () => {
    expect(await providers()).toMatchObject({
      openCodeProviders: expect.arrayContaining([
        expect.objectContaining({ id: "openai", credentialType: "oauth" })
      ])
    })
  }, SLOW)
  return { access, accountId, act, agent: await contextOf(stand, "opencode"), hosts, providers }
}

describe("shared OpenCode sign-ins", () => {
  it("seeds OpenCode's own server with a credential that renews through this machine", async () => {
    const { access, agent } = await signInToOpenAI()
    const data = agent.env?.["XDG_DATA_HOME"] ?? ""
    expect(documentAt(join(data, "opencode/vault.json"))).toEqual([
      expect.objectContaining({
        id: "codevisor-openai",
        value: expect.objectContaining({
          access,
          refresh: expect.stringMatching(/^codevisor:[\w-]{43}$/)
        })
      })
    ])
    expect(JSON.parse(agent.env?.["OPENCODE_CONFIG_CONTENT"] ?? "{}")).toMatchObject({
      plugins: [{ options: { broker: expect.stringMatching(/\/harness\/provider-token$/) } }]
    })
  })

  it("writes OpenCode 1 a sign-in file, checks it before a turn, and forgets a removed provider", async () => {
    setForTest("STAND_IN_OPENCODE_VERSION", "1.4.0")
    setForTest("BLOOD_SERVER_HIDES", "/opt/homebrew/bin/opencode:/usr/local/bin/opencode")
    const { access, accountId, act, agent, providers } = await signInToOpenAI()
    const file = join(agent.env?.["XDG_DATA_HOME"] ?? "", "opencode/auth.json")
    expect(documentAt(file)).toMatchObject({ openai: { type: "oauth", access } })
    await agent.beforeTurn?.()

    expect(await act("opencode", { action: "remove", accountId, providerId: "openai" })).toEqual({
      status: 200,
      body: {}
    })
    expect(await providers()).not.toMatchObject({
      openCodeProviders: expect.arrayContaining([
        expect.objectContaining({ id: "openai", credentialType: "oauth" })
      ])
    })
  })
})

describe("shared Pi sign-ins", () => {
  it("keeps the sign-in out of Pi's own file and serves it to agents", async () => {
    const { hosts, stand, act } = await openStand([])
    const begun = await act("pi", { action: "login", providerId: "xai", methodId: "oauth" })
    expect(begun.status).toBe(201)
    hosts.approve()
    const providers = async () => (await act("pi", { action: "providers" })).body
    await vi.waitFor(async () => {
      expect(await providers()).toMatchObject({
        piProviders: expect.arrayContaining([
          expect.objectContaining({ id: "xai", credentialType: "oauth" })
        ])
      })
    }, SLOW)

    Object.assign(stand.agents, { discoverHarnesses: Effect.succeed([PI]) })
    await jsonRequest(stand.server, "/v1/harnesses")
    const { env = {} } = await contextOf(stand, "pi")
    const manifest = shaped<{
      readonly url: string
      readonly providers: Readonly<Record<string, { readonly capability: string }>>
    }>(documentAt(env["CODEVISOR_PROVIDER_AUTH"] ?? ""))
    const asked = await fetch(manifest.url, {
      method: "POST",
      headers: { authorization: `Bearer ${manifest.providers["xai"]?.capability}` },
      body: "{}"
    })
    expect(await asked.json()).toMatchObject({
      credential: { type: "oauth" },
      access_token: expect.any(String)
    })
    expect((await fetch(manifest.url, { method: "POST", body: "{}" })).status).toBe(401)

    expect(await act("pi", { action: "remove", providerId: "xai" })).toEqual({
      status: 200,
      body: {}
    })
    expect(JSON.stringify(await providers())).not.toContain("credentialType")
  })
})
