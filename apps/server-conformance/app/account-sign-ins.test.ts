import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { bodyId, jsonRequest } from "@codevisor/server/src/test-support.js"
import { describe, expect, it, vi } from "vitest"

import { startWithStandIns, type StandInServer } from "./stand-in-server.js"

const SLOW = { timeout: 5_000, interval: 50 }

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) })
})

const newAccount = async ({ server }: StandInServer, harness: string): Promise<string> => {
  const made = await jsonRequest(
    server,
    `/v1/harnesses/${harness}/accounts`,
    send("POST", { label: "Work" })
  )
  expect(made.status).toBe(201)
  return bodyId(made)
}

const accountsOf = async ({ server }: StandInServer, harness: string): Promise<unknown> =>
  (await jsonRequest(server, `/v1/harnesses/${harness}/accounts`)).body

describe("signing in to Codex", () => {
  it("adopts an approved sign-in, reports a refused one, and signs out", async () => {
    const stand = await startWithStandIns(["codex"])
    const account = await newAccount(stand, "codex")
    const path = `/v1/harnesses/codex/accounts/${account}`
    const begin = async () => {
      const begun = await jsonRequest(stand.server, `${path}/login`, send("POST", {}))
      expect(begun).toMatchObject({
        status: 201,
        body: { accountId: account, kind: "browser", url: "https://auth.example/codex" }
      })
    }

    await begin()
    writeFileSync(join(stand.home, "codex-decision"), "no")
    await vi.waitFor(async () => {
      expect(await accountsOf(stand, "codex")).toContainEqual(
        expect.objectContaining({
          id: account,
          detail: "Sign-in could not be saved. Try signing in again."
        })
      )
    }, SLOW)

    await begin()
    writeFileSync(join(stand.home, "codex-decision"), "yes")
    await vi.waitFor(async () => {
      expect(await accountsOf(stand, "codex")).toContainEqual(
        expect.objectContaining({
          id: account,
          authState: "authenticated",
          email: "worker@example.com",
          isActive: true
        })
      )
    }, SLOW)

    const signedOut = await jsonRequest(stand.server, `${path}/logout`, send("POST"))
    expect(signedOut).toMatchObject({
      status: 200,
      body: { id: account, authState: "unauthenticated" }
    })
  })

  it("keeps an API key for the account", async () => {
    const stand = await startWithStandIns(["codex"])
    const account = await newAccount(stand, "codex")
    const saved = await jsonRequest(
      stand.server,
      `/v1/harnesses/codex/accounts/${account}/login`,
      send("POST", { methodId: "apiKey", apiKey: "sk-test" })
    )
    expect(saved).toMatchObject({ status: 201, body: { accountId: account, kind: "complete" } })
    expect(await accountsOf(stand, "codex")).toContainEqual(
      expect.objectContaining({
        id: account,
        authState: "authenticated",
        label: "API key ••••test"
      })
    )
  })
})

describe("signing in to Claude", () => {
  it("takes the pasted code, refuses a wrong one, and removes the account", async () => {
    const stand = await startWithStandIns(["claude"])
    const account = await newAccount(stand, "claude-code")
    const path = `/v1/harnesses/claude-code/accounts/${account}`
    const begin = async () => {
      const begun = await jsonRequest(stand.server, `${path}/login`, send("POST", {}))
      expect(begun).toMatchObject({
        status: 201,
        body: { kind: "pasteCode", url: "https://claude.example/sign-in" }
      })
      return `${path}/login/${bodyId(begun)}/answer`
    }

    const refused = await jsonRequest(stand.server, await begin(), send("POST", { code: "bad#s1" }))
    expect(refused).toEqual({ status: 500, body: { error: "Invalid code" } })
    const taken = await jsonRequest(
      stand.server,
      await begin(),
      send("POST", { code: " good#s1 " })
    )
    expect(taken).toMatchObject({ status: 200, body: { accountId: account, kind: "complete" } })
    expect(await accountsOf(stand, "claude-code")).toContainEqual(
      expect.objectContaining({
        id: account,
        authState: "authenticated",
        organizationId: "org-1",
        isActive: true
      })
    )

    expect((await jsonRequest(stand.server, path, send("DELETE"))).status).toBe(204)
    expect(await accountsOf(stand, "claude-code")).not.toContainEqual(
      expect.objectContaining({ id: account })
    )
  })

  it("stops a sign-in that is cancelled", async () => {
    const stand = await startWithStandIns(["claude"])
    const path = `/v1/harnesses/claude-code/accounts/${await newAccount(stand, "claude-code")}`
    const begun = await jsonRequest(stand.server, `${path}/login`, send("POST", {}))
    const flow = `${path}/login/${bodyId(begun)}`
    expect((await jsonRequest(stand.server, flow, send("DELETE"))).status).toBe(204)
    expect(
      await jsonRequest(stand.server, `${flow}/answer`, send("POST", { code: "good#s1" }))
    ).toEqual({
      status: 500,
      body: { error: "This sign-in attempt has expired — start again" }
    })
  })
})
