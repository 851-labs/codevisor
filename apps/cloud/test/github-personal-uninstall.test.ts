import { env } from "cloudflare:test"
import { exportPKCS8, generateKeyPair, jwtVerify } from "jose"
import { describe, expect, it, vi } from "vitest"

import { BASE, devLogin } from "./cloud-test-support.js"
import worker from "./harness/worker.js"
import { machineIdentity } from "./inbox-test-support.js"

const path = "/api/machine/oauth-clients/github-plugin/uninstall-personal"
const user = { id: 17, type: "User", login: "octocat" }
const clientId = "Iv1.agent"
const authorization = { app: { client_id: clientId }, user }
const installation = {
  id: 982,
  target_type: "User",
  target_id: user.id,
  account: user,
  client_id: clientId
}
const keys = generateKeyPair("RS256", { extractable: true })

const setup = async (
  lookup: Response,
  grant = Response.json(authorization),
  deletion = new Response(null, { status: 204 })
) => {
  const { apiKey } = await machineIdentity(await devLogin())
  const { privateKey, publicKey } = await keys
  const github = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "https://api.github.com/applications/Iv1.agent/token" && init?.method === "POST")
      return grant
    if (url === "https://api.github.com/users/octocat/installation" && init?.method === "GET")
      return lookup
    if (url === "https://api.github.com/app/installations/982" && init?.method === "DELETE")
      return deletion
    throw new Error("Unexpected GitHub request")
  })
  const bindings = {
    ...env,
    GITHUB_PLUGIN_CLIENT_ID: clientId,
    GITHUB_PLUGIN_CLIENT_SECRET: "agent-secret",
    GITHUB_PLUGIN_PRIVATE_KEY: await exportPKCS8(privateKey),
    OAUTH_CLIENT_FETCH: github
  }
  const send = (body: unknown = { accessToken: "user-token" }, key = apiKey) =>
    worker.fetch(
      new Request(BASE + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key },
        body: JSON.stringify(body)
      }),
      bindings
    )
  return { send, github, publicKey }
}

describe("personal GitHub uninstallation", () => {
  it("derives the personal installation from a verified grant and deletes it with app credentials", async () => {
    const { send, github, publicKey } = await setup(Response.json(installation))
    const response = await send()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ outcome: "uninstalled" })
    expect(github.mock.calls).toHaveLength(3)
    const check = github.mock.calls[0]![1]!
    expect(new Headers(check.headers).get("authorization")).toBe(
      "Basic " + btoa("Iv1.agent:agent-secret")
    )
    expect(check.body).toBe(JSON.stringify({ access_token: "user-token" }))
    const deletion = github.mock.calls[2]![1]!
    const token = new Headers(deletion.headers).get("authorization")!.slice("Bearer ".length)
    const verified = await jwtVerify(token, publicKey, {
      algorithms: ["RS256"],
      issuer: clientId,
      requiredClaims: ["iat", "exp"]
    })
    expect(verified.payload.exp! - verified.payload.iat!).toBeLessThanOrEqual(600)
    expect(deletion.redirect).toBe("error")
  })

  it.each([
    { target_type: "Organization" },
    { account: { ...user, type: "Organization" } },
    { target_id: 18 },
    { account: { ...user, id: 18 } },
    { client_id: "other" },
    { id: 0 }
  ])("never deletes an unrelated or ambiguous installation %o", async (change) => {
    const { send, github } = await setup(Response.json({ ...installation, ...change }))
    expect((await send()).status).toBe(502)
    expect(github.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"])
  })

  it("requires a machine and accepts no caller-selected installation", async () => {
    const { send, github } = await setup(Response.json(installation))
    expect((await send(undefined, "invalid")).status).toBe(401)
    expect((await send({ accessToken: "user-token", installationId: 123 })).status).toBe(400)
    expect(github).not.toHaveBeenCalled()
  })

  it("does not use the app key for an invalid user grant", async () => {
    const { send, github } = await setup(
      Response.json(installation),
      new Response(null, { status: 404 })
    )
    expect((await send()).status).toBe(502)
    expect(github).toHaveBeenCalledTimes(1)
  })

  it("treats a missing personal installation as already removed", async () => {
    const { send, github } = await setup(new Response(null, { status: 404 }))
    expect(await (await send()).json()).toEqual({ outcome: "absent" })
    expect(github).toHaveBeenCalledTimes(2)
  })

  it("does not report success or expose upstream details on a failed deletion", async () => {
    const { send } = await setup(
      Response.json(installation),
      undefined,
      new Response("private failure", { status: 403 })
    )
    const reply = await send()
    expect(reply.status).toBe(502)
    expect(await reply.text()).not.toContain("private failure")
  })
})
