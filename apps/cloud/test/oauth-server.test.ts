import { env } from "cloudflare:test"
import { createLocalJWKSet, jwtVerify } from "jose"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { OAUTH_UNUSED_PATHS } from "../src/oauth-server.js"
import { BASE } from "./cloud-test-support.js"
import type { CombinedBindings } from "./harness/worker.js"
import worker from "./harness/worker.js"
import { readJson, TokenBody, UrlBody } from "./json-test-support.js"

const RESOURCE = `${BASE}/mcp`
const REDIRECT_URI = "http://127.0.0.1:33418/callback"

const openEnv: CombinedBindings = { ...env, HOSTED_MCP_ACCOUNTS: "*" }
const closedEnv: CombinedBindings = { ...env, HOSTED_MCP_ACCOUNTS: "someone-else@example.com" }

const send = (bindings: CombinedBindings, path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(new URL(path, BASE), { redirect: "manual", ...init }), bindings)

type Browser = Record<string, string>

const signIn = async (bindings: CombinedBindings): Promise<Browser> => {
  const response = await send(bindings, "/dev/login", { method: "POST" })
  await readJson(response, TokenBody)
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ")
  return { cookie }
}

const MetadataBody = z.looseObject({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string(),
  scopes_supported: z.array(z.string()),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()),
  authorization_response_iss_parameter_supported: z.boolean()
})

const ClientBody = z.looseObject({ client_id: z.string() })

const TokensBody = z.looseObject({
  access_token: z.string(),
  refresh_token: z.string(),
  expires_in: z.number(),
  token_type: z.string(),
  scope: z.string()
})

const ErrorBody = z.looseObject({ error: z.string() })

const JwksBody = z.object({ keys: z.array(z.looseObject({ kid: z.string() })) })

const register = async (
  bindings: CombinedBindings,
  name = "Claude Code",
  redirectUri = REDIRECT_URI
): Promise<string> => {
  const response = await send(bindings, "/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none"
    })
  })
  expect(response.ok).toBe(true)
  return (await readJson(response, ClientBody)).client_id
}

const pkce = async () => {
  const verifier = crypto.randomUUID() + crypto.randomUUID()
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")
  return { verifier, challenge }
}

const authorizeQuery = (clientId: string, challenge: string, redirectUri = REDIRECT_URI) =>
  new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "codevisor offline_access",
    state: "state-1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE
  })

const location = (response: Response): URL => {
  expect([302, 303, 307]).toContain(response.status)
  return new URL(response.headers.get("location") ?? "", BASE)
}

const pathAndQuery = (url: URL) => `${url.pathname}${url.search}`

const consentQuery = async (
  bindings: CombinedBindings,
  token: Browser,
  clientId: string,
  redirectUri = REDIRECT_URI
) => {
  const { verifier, challenge } = await pkce()
  const signedOut = await send(
    bindings,
    `/api/auth/oauth2/authorize?${authorizeQuery(clientId, challenge, redirectUri).toString()}`
  )
  const signInPage = location(signedOut)
  expect(signInPage.pathname).toBe("/oauth/sign-in")

  const login = location(await send(bindings, pathAndQuery(signInPage)))
  expect(login.pathname).toBe("/login")
  const resume = new URL(login.searchParams.get("redirect") ?? "", BASE)
  expect(resume.pathname).toBe("/oauth/resume")

  const authorize = location(await send(bindings, pathAndQuery(resume)))
  expect(authorize.pathname).toBe("/api/auth/oauth2/authorize")
  expect(authorize.searchParams.get("sig")).toBeNull()

  const consent = location(await send(bindings, pathAndQuery(authorize), { headers: token }))
  expect(consent.pathname).toBe("/oauth/consent")
  return { consent, verifier }
}

const decide = (
  bindings: CombinedBindings,
  browser: Browser,
  consent: URL,
  accept: boolean,
  origin = BASE
) =>
  send(bindings, "/api/auth/oauth2/consent", {
    method: "POST",
    headers: { ...browser, origin, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ accept, oauth_query: consent.search.slice(1) })
  })

const tokenRequest = (bindings: CombinedBindings, form: Record<string, string>) =>
  send(bindings, "/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString()
  })

const grant = async (bindings: CombinedBindings) => {
  const token = await signIn(bindings)
  const clientId = await register(bindings)
  const { consent, verifier } = await consentQuery(bindings, token, clientId)
  const decided = await decide(bindings, token, consent, true)
  expect(decided.status).toBe(200)
  const callback = new URL((await readJson(decided, UrlBody)).url)
  expect(`${callback.origin}${callback.pathname}`).toBe(REDIRECT_URI)
  expect(callback.searchParams.get("state")).toBe("state-1")
  expect(callback.searchParams.get("iss")).toBe(BASE)

  const issued = await tokenRequest(bindings, {
    grant_type: "authorization_code",
    code: callback.searchParams.get("code") ?? "",
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    resource: RESOURCE
  })
  expect(issued.status).toBe(200)
  return { clientId, tokens: await readJson(issued, TokensBody) }
}

const refresh = (bindings: CombinedBindings, clientId: string, refreshToken: string) =>
  tokenRequest(bindings, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    resource: RESOURCE
  })

describe("hosted MCP OAuth server", () => {
  it("publishes authorization server metadata at the root", async () => {
    const response = await send(openEnv, "/.well-known/oauth-authorization-server")
    expect(response.status).toBe(200)
    const metadata = await readJson(response, MetadataBody)
    expect(metadata).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/api/auth/oauth2/authorize`,
      token_endpoint: `${BASE}/api/auth/oauth2/token`,
      registration_endpoint: `${BASE}/api/auth/oauth2/register`,
      authorization_response_iss_parameter_supported: true,
      service_documentation: "https://codevisor.dev/docs",
      op_policy_uri: "https://codevisor.dev/privacy",
      op_tos_uri: "https://codevisor.dev/terms"
    })
    expect(metadata.scopes_supported).toEqual(
      expect.arrayContaining(["codevisor", "offline_access"])
    )
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"])
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none")
  })

  it("refuses consent posted from another site", async () => {
    const token = await signIn(openEnv)
    const clientId = await register(openEnv)
    const { consent } = await consentQuery(openEnv, token, clientId)
    const forged = await decide(openEnv, token, consent, true, "https://evil.example")
    expect(forged.status).toBe(403)
  })

  it.each(OAUTH_UNUSED_PATHS)("keeps %s off", async (path) => {
    const token = await signIn(openEnv)
    const posted = await send(openEnv, `/api/auth${path}`, {
      method: "POST",
      headers: { ...token, origin: BASE, "content-type": "application/json" },
      body: "{}"
    })
    const fetched = await send(openEnv, `/api/auth${path}`, { headers: token })
    expect([posted.status, fetched.status]).toEqual([404, 404])
  })

  it("still serves the endpoints MCP clients use", async () => {
    const token = await signIn(openEnv)
    const revoked = await send(openEnv, "/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "token=unknown"
    })
    const jwks = await send(openEnv, "/api/auth/jwks", { headers: token })
    expect(revoked.status).not.toBe(404)
    expect(jwks.status).toBe(200)
  })

  it("asks for consent with the client's name and warns when it returns to this computer", async () => {
    const token = await signIn(openEnv)
    const clientId = await register(openEnv)
    const { consent } = await consentQuery(openEnv, token, clientId)
    const page = await send(openEnv, pathAndQuery(consent), { headers: token })
    const body = await page.text()
    expect(page.status).toBe(200)
    expect(page.headers.get("cache-control")).toBe("no-store")
    expect(body).toContain("Allow Claude Code to use your Codevisor?")
    expect(body).toContain("It can use your machines like a Codevisor agent.")
    expect(body).toContain("Only allow this if you just started it.")
    expect(body).not.toContain("127.0.0.1:33418")
  })

  it("asks a web app for consent without the localhost warning", async () => {
    const token = await signIn(openEnv)
    const redirect = "https://claude.ai/api/mcp/auth_callback"
    const clientId = await register(openEnv, "Claude", redirect)
    const { consent } = await consentQuery(openEnv, token, clientId, redirect)
    const body = await (await send(openEnv, pathAndQuery(consent), { headers: token })).text()
    expect(body).toContain("Allow Claude to use your Codevisor?")
    expect(body).toContain("It can use your machines like a Codevisor agent.")
    expect(body).not.toContain("Only allow this if you just started it.")
  })

  it("sends a signed-out consent visit back through sign-in", async () => {
    const token = await signIn(openEnv)
    const clientId = await register(openEnv)
    const { consent } = await consentQuery(openEnv, token, clientId)
    const login = location(await send(openEnv, pathAndQuery(consent)))
    expect(login.pathname).toBe("/login")
    expect(login.searchParams.get("redirect")).toMatch(/^\/oauth\/resume\?/)
  })

  it("issues a one-hour access token for the MCP resource", async () => {
    const { clientId, tokens } = await grant(openEnv)
    expect(tokens.expires_in).toBe(3600)
    expect(tokens.scope.split(" ").toSorted()).toEqual(["codevisor", "offline_access"])

    const jwks = await readJson(await send(openEnv, "/api/auth/jwks"), JwksBody)
    const { payload } = await jwtVerify(tokens.access_token, createLocalJWKSet(jwks), {
      issuer: BASE,
      audience: RESOURCE
    })
    expect(payload.azp).toBe(clientId)
    expect(payload.sub).toBeTruthy()
    expect(payload.exp! - payload.iat!).toBe(3600)
  })

  it("rotates refresh tokens and refuses a used one", async () => {
    const { clientId, tokens } = await grant(openEnv)
    const rotated = await refresh(openEnv, clientId, tokens.refresh_token)
    expect(rotated.status).toBe(200)
    const next = await readJson(rotated, TokensBody)
    expect(next.refresh_token).not.toBe(tokens.refresh_token)

    const reused = await refresh(openEnv, clientId, tokens.refresh_token)
    expect(reused.status).toBe(400)
    expect((await readJson(reused, ErrorBody)).error).toBe("invalid_grant")
  })

  it("refuses consent for an account outside the hosted MCP allowlist", async () => {
    const token = await signIn(closedEnv)
    const clientId = await register(closedEnv)
    const { consent } = await consentQuery(closedEnv, token, clientId)

    const page = await send(closedEnv, pathAndQuery(consent), { headers: token })
    expect(await page.text()).toContain("Not available for your account yet")

    const accepted = await decide(closedEnv, token, consent, true)
    expect(accepted.status).toBe(403)

    const denied = await decide(closedEnv, token, consent, false)
    const callback = new URL((await readJson(denied, UrlBody)).url)
    expect(callback.searchParams.get("error")).toBe("access_denied")
    expect(callback.searchParams.get("code")).toBeNull()
  })

  it("rejects a consent page for a redirect the client never registered", async () => {
    const token = await signIn(openEnv)
    const clientId = await register(openEnv)
    const { consent } = await consentQuery(openEnv, token, clientId)
    consent.searchParams.set("redirect_uri", "https://evil.example/callback")
    const page = await send(openEnv, pathAndQuery(consent), { headers: token })
    expect(page.status).toBe(400)
  })
})
