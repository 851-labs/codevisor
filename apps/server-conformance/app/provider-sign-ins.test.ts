import { readFileSync } from "node:fs"
import { join } from "node:path"

import { bodyId, jsonRequest } from "@codevisor/server/src/test-support.js"
import { describe, expect, it, vi } from "vitest"

import { expectPrivateFile } from "./private-file.js"
import { setForTest, startWithStandIns, type StandInServer } from "./stand-in-server.js"

const SLOW = { timeout: 5_000, interval: 50 }

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) })
})

const openCodeAccount = async ({ server }: StandInServer): Promise<string> => {
  const made = await jsonRequest(
    server,
    "/v1/harnesses/opencode/accounts",
    send("POST", { label: "Work" })
  )
  expect(made.status).toBe(201)
  return bodyId(made)
}

const flowState = async ({ server }: StandInServer, path: string): Promise<unknown> =>
  (await jsonRequest(server, path)).body

describe("Pi providers", () => {
  it("signs in with an API key and keeps it in Pi's own file", async () => {
    const stand = await startWithStandIns([])
    const { server, home } = stand
    const started = await jsonRequest(
      server,
      "/v1/harnesses/pi/providers/openai/login",
      send("POST", { method: "api_key" })
    )
    expect(started).toMatchObject({
      status: 201,
      body: {
        providerId: "openai",
        state: "waiting",
        prompt: { type: "secret", message: "Enter OpenAI API key", options: [] }
      }
    })

    const flow = `/v1/harnesses/pi/auth-flows/${bodyId(started)}`
    const answered = await jsonRequest(server, `${flow}/answer`, send("POST", { value: "sk-test" }))
    expect(answered.body).toEqual({ id: bodyId(started), providerId: "openai", state: "complete" })
    expect(await jsonRequest(server, `${flow}/answer`, send("POST", { value: "again" }))).toEqual({
      status: 500,
      body: { error: "Pi authentication flow is not waiting for input" }
    })

    const file = join(home, ".pi/agent/auth.json")
    expect(readFileSync(file, "utf8")).toBe(
      `${JSON.stringify({ openai: { type: "api_key", key: "sk-test" } }, null, 2)}\n`
    )
    expectPrivateFile(file)
    const listed = (await jsonRequest(server, "/v1/harnesses/pi/providers")).body
    expect(listed).toContainEqual({
      id: "openai",
      name: "OpenAI",
      methods: ["api_key"],
      credentialType: "api_key"
    })

    expect(
      (await jsonRequest(server, "/v1/harnesses/pi/providers/openai", send("DELETE"))).status
    ).toBe(204)
    expect(readFileSync(file, "utf8")).toBe("{}\n")
  })

  it("asks several questions, reports what a provider lacks, and forgets a cancelled sign-in", async () => {
    const { server, home } = await startWithStandIns([])
    const started = await jsonRequest(
      server,
      "/v1/harnesses/pi/providers/cloudflare-ai-gateway/login",
      send("POST", { method: "api_key" })
    )
    const flow = `/v1/harnesses/pi/auth-flows/${bodyId(started)}`
    for (const value of ["key", "account"]) {
      const next = await jsonRequest(server, `${flow}/answer`, send("POST", { value }))
      expect(next.body).toMatchObject({ state: "waiting", prompt: { type: "text" } })
    }
    await jsonRequest(server, `${flow}/answer`, send("POST", { value: "gateway" }))
    expect(JSON.parse(readFileSync(join(home, ".pi/agent/auth.json"), "utf8"))).toEqual({
      "cloudflare-ai-gateway": {
        type: "api_key",
        key: "key",
        env: { CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_GATEWAY_ID: "gateway" }
      }
    })

    const refused = await jsonRequest(
      server,
      "/v1/harnesses/pi/providers/openai/login",
      send("POST", { method: "oauth" })
    )
    expect(refused.body).toMatchObject({ state: "error", error: "OpenAI does not support oauth" })
    expect(
      await jsonRequest(
        server,
        "/v1/harnesses/pi/providers/nobody/login",
        send("POST", { method: "oauth" })
      )
    ).toEqual({
      status: 500,
      body: { error: "Unknown Pi provider: nobody" }
    })

    const waiting = await jsonRequest(
      server,
      "/v1/harnesses/pi/providers/openai/login",
      send("POST", { method: "api_key" })
    )
    const dropped = `/v1/harnesses/pi/auth-flows/${bodyId(waiting)}`
    expect((await jsonRequest(server, dropped, send("DELETE"))).status).toBe(204)
    expect(await jsonRequest(server, dropped)).toEqual({
      status: 500,
      body: { error: "Pi authentication flow not found" }
    })
  })

  it("shows the browser page, takes a pasted address, and catches a mismatched one", async () => {
    const stand = await startWithStandIns([])
    const started = await jsonRequest(
      stand.server,
      "/v1/harnesses/pi/providers/anthropic/login",
      send("POST", { method: "oauth" })
    )
    expect(started.body).toMatchObject({
      state: "waiting",
      event: { type: "auth_url" },
      prompt: { type: "manual_code", placeholder: "http://localhost:53692/callback" }
    })
    const flow = `/v1/harnesses/pi/auth-flows/${bodyId(started)}`
    expect((await fetch("http://127.0.0.1:53692/elsewhere")).status).toBe(404)
    expect((await fetch("http://127.0.0.1:53692/callback?code=x&state=wrong")).status).toBe(400)

    await jsonRequest(
      stand.server,
      `${flow}/answer`,
      send("POST", { value: "http://localhost:53692/callback?code=x&state=wrong" })
    )
    await vi.waitFor(async () => {
      expect(await flowState(stand, flow)).toMatchObject({
        state: "error",
        error: "OAuth state mismatch"
      })
    }, SLOW)
  })
})

describe("OpenCode providers", () => {
  it("lists them, saves a key with its answers, and signs out again", async () => {
    const stand = await startWithStandIns(["opencode"])
    const account = await openCodeAccount(stand)
    const providers = `/v1/harnesses/opencode/accounts/${account}/providers`
    const listed = await jsonRequest(stand.server, providers)
    expect(listed).toEqual({
      status: 200,
      body: [
        {
          id: "acme",
          name: "Acme",
          methods: [{ id: "browser", type: "oauth", label: "Acme account", prompts: [] }]
        },
        { id: "claude-agent", name: "Claude Agent", methods: [], credentialType: "wellknown" },
        {
          id: "zeta",
          name: "Zeta",
          methods: [
            {
              id: "key",
              type: "api",
              label: "API key",
              prompts: [
                {
                  type: "select",
                  key: "region",
                  message: "Region",
                  options: [{ value: "eu", label: "Europe" }],
                  required: false
                },
                {
                  type: "text",
                  key: "tier",
                  message: "tier",
                  options: [],
                  required: false,
                  defaultValue: "2",
                  when: { key: "region", op: "eq", value: "eu" }
                }
              ]
            }
          ]
        }
      ]
    })

    const saved = await jsonRequest(
      stand.server,
      `${providers}/zeta/login`,
      send("POST", { methodId: "key", inputs: { region: "eu", tier: "3" }, apiKey: "zk" })
    )
    expect(saved).toMatchObject({
      status: 201,
      body: { accountId: account, providerId: "zeta", state: "complete" }
    })
    expect((await jsonRequest(stand.server, providers)).body).toContainEqual(
      expect.objectContaining({ id: "zeta", credentialType: "api" })
    )
    expect((await jsonRequest(stand.server, `${providers}/zeta`, send("DELETE"))).status).toBe(204)
    expect((await jsonRequest(stand.server, providers)).body).not.toContainEqual(
      expect.objectContaining({ id: "zeta", credentialType: "api" })
    )
    expect(
      await jsonRequest(
        stand.server,
        `${providers}/claude-agent/login`,
        send("POST", { methodId: "claude-login" })
      )
    ).toEqual({
      status: 500,
      body: { error: "Claude Agent sign-in is unavailable on this machine" }
    })
  })

  it("follows a browser sign-in through a wrong and a right code", async () => {
    const stand = await startWithStandIns(["opencode"])
    const login = `/v1/harnesses/opencode/accounts/${await openCodeAccount(stand)}/providers/acme/login`
    const refused = await jsonRequest(stand.server, login, send("POST", { methodId: "browser" }))
    expect(refused.body).toMatchObject({
      state: "waiting",
      authorization: {
        url: "https://acme.example/sign-in",
        method: "code",
        instructions: "Paste the code"
      }
    })
    const flowOf = (started: typeof refused) =>
      `/v1/harnesses/opencode/auth-flows/${bodyId(started)}`
    expect(
      (await jsonRequest(stand.server, `${flowOf(refused)}/answer`, send("POST", { code: "bad" })))
        .body
    ).toMatchObject({
      state: "error",
      error: "That code is wrong"
    })

    const accepted = await jsonRequest(stand.server, login, send("POST", { methodId: "browser" }))
    await jsonRequest(stand.server, `${flowOf(accepted)}/answer`, send("POST", { code: "good" }))
    await vi.waitFor(async () => {
      expect(await flowState(stand, flowOf(accepted))).toMatchObject({ state: "complete" })
    }, SLOW)
  })

  it("works with OpenCode 1", async () => {
    setForTest("STAND_IN_OPENCODE_VERSION", "1.4.0")
    setForTest("BLOOD_SERVER_HIDES", "/opt/homebrew/bin/opencode:/usr/local/bin/opencode")
    const stand = await startWithStandIns(["opencode"])
    const account = await openCodeAccount(stand)
    const providers = `/v1/harnesses/opencode/accounts/${account}/providers`
    expect((await jsonRequest(stand.server, providers)).body).toEqual([
      {
        id: "acme",
        name: "Acme",
        methods: [
          { id: "0", type: "oauth", label: "Acme account", prompts: [] },
          {
            id: "1",
            type: "api",
            label: "API key",
            prompts: [{ type: "text", key: "team", message: "Team", options: [] }]
          }
        ]
      },
      {
        id: "zeta",
        name: "Zeta",
        methods: [{ id: "0", type: "api", label: "API key", prompts: [] }]
      }
    ])

    const login = `${providers}/acme/login`
    expect(
      (
        await jsonRequest(
          stand.server,
          login,
          send("POST", { methodId: "1", inputs: { team: "a" }, apiKey: " k " })
        )
      ).body
    ).toMatchObject({
      state: "complete"
    })
    const started = await jsonRequest(stand.server, login, send("POST", { methodId: "0" }))
    expect(started.body).toMatchObject({ state: "waiting", authorization: { method: "code" } })
    const flow = `/v1/harnesses/opencode/auth-flows/${bodyId(started)}`
    expect(
      (await jsonRequest(stand.server, `${flow}/answer`, send("POST", { code: " good " }))).body
    ).toMatchObject({
      state: "complete"
    })
    expect((await jsonRequest(stand.server, providers)).body).toContainEqual(
      expect.objectContaining({ id: "acme", credentialType: "oauth" })
    )
    expect((await jsonRequest(stand.server, `${providers}/acme`, send("DELETE"))).status).toBe(204)
    expect(
      (await jsonRequest(stand.server, login, send("POST", { methodId: "7" }))).body
    ).toMatchObject({
      state: "error",
      error: "Unknown OpenCode authentication method"
    })
  })
})
