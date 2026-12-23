import { env } from "cloudflare:test"
import { describe, expect, it } from "vitest"

import { BASE } from "./cloud-test-support.js"
import worker from "./harness/worker.js"

const flowId = "Qm9nT3V0RmxvdzAxMjM0NTY3ODlhYmNk"
const nonce = "bm9uY2UwMTIz"

const callback = async (query: Record<string, string>) =>
  worker.fetch(
    new Request(`${BASE}/oauth/plugins/callback?${new URLSearchParams(query).toString()}`, {
      redirect: "manual"
    }),
    env
  )

describe("plugin OAuth callback", () => {
  it("returns the code to the Codevisor app named in the state, and nothing else", async () => {
    const state = `${flowId}.codevisor-dev-ff7f4cf1a4.${nonce}`

    const response = await callback({
      code: "lin-code",
      state,
      iss: "https://linear.app",
      extra: "x"
    })

    expect(response.status).toBe(302)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("location")).toBe(
      `codevisor-dev-ff7f4cf1a4://plugin-oauth?${new URLSearchParams({ state, code: "lin-code" }).toString()}`
    )
  })

  it("passes a provider's error back to the app so it can say the sign-in was cancelled", async () => {
    const state = `${flowId}.codevisor.${nonce}`

    const response = await callback({ state, error: "access_denied", error_description: "No" })

    expect(response.headers.get("location")).toBe(
      `codevisor://plugin-oauth?${new URLSearchParams({ state, error: "access_denied", error_description: "No" }).toString()}`
    )
  })

  it("refuses states that don't name a Codevisor app scheme", async () => {
    const states = [
      "",
      `${flowId}.local.${nonce}`,
      `${flowId}.javascript.${nonce}`,
      `${flowId}.codevisor-dev-ff7f4cf1a4x.${nonce}`,
      `${flowId}.https://evil.example.${nonce}`
    ]

    const responses = await Promise.all(states.map((state) => callback({ code: "c", state })))

    expect(
      responses.map((response) => [response.status, response.headers.get("location")])
    ).toEqual(states.map(() => [400, null]))
  })
})

const githubSetup = async (
  query: Record<string, string>,
  bindings = { ...env, GITHUB_PLUGIN_CLIENT_ID: "agent" }
) =>
  worker.fetch(
    new Request(`${BASE}/oauth/plugins/github/setup?${new URLSearchParams(query).toString()}`),
    bindings
  )

const setupState = (target: string) => `${flowId}.${target}.${"n".repeat(16)}`

describe("GitHub App setup", () => {
  const challenge = "c".repeat(43)

  it.each(["cloud", "codevisor", "codevisor-dev-ff7f4cf1a4"])(
    "continues installation into the original %s PKCE sign-in",
    async (target) => {
      const state = setupState(target)
      const response = await githubSetup({
        state: `${state}.${challenge}`,
        installation_id: "123",
        setup_action: "install",
        redirect_uri: "https://example.org",
        client_id: "other"
      })

      expect(response.status).toBe(302)
      expect(response.headers.get("cache-control")).toBe("no-store")
      expect(response.headers.get("referrer-policy")).toBe("no-referrer")
      const location = new URL(response.headers.get("location")!)
      expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize")
      expect(Object.fromEntries(location.searchParams)).toEqual({
        client_id: "agent",
        redirect_uri: `${BASE}/oauth/plugins/callback`,
        response_type: "code",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256"
      })
    }
  )

  it("does not start sign-in for a standalone installation or a malformed state", async () => {
    const standalone = await githubSetup({ installation_id: "123" })
    const missingChallenge = await githubSetup({ state: setupState("cloud") })
    const otherApp = await githubSetup({ state: `${setupState("other")}.${challenge}` })

    expect(
      [standalone, missingChallenge, otherApp].map((response) => [
        response.status,
        response.headers.get("location")
      ])
    ).toEqual([
      [200, null],
      [400, null],
      [400, null]
    ])
  })

  it("does not use the Codevisor login client when the plugin client is missing", async () => {
    const response = await githubSetup(
      { state: `${setupState("cloud")}.${challenge}` },
      { ...env, GITHUB_PLUGIN_CLIENT_ID: "" }
    )
    expect(response.status).toBe(503)
    expect(response.headers.get("location")).toBeNull()
  })
})
