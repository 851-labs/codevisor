import { env } from "cloudflare:test"
import { expect } from "vitest"
import { z } from "zod"

import { BASE } from "./cloud-test-support.js"
import type { CombinedBindings } from "./harness/worker.js"
import worker from "./harness/worker.js"
import { readJson, TokenBody, UrlBody } from "./json-test-support.js"

export const RESOURCE = `${BASE}/mcp`
export const REDIRECT_URI = "http://127.0.0.1:33418/callback"

export const openEnv: CombinedBindings = { ...env, HOSTED_MCP_ACCOUNTS: "*" }
export const closedEnv: CombinedBindings = {
  ...env,
  HOSTED_MCP_ACCOUNTS: "someone-else@example.com"
}

export const send = (bindings: CombinedBindings, path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(new URL(path, BASE), { redirect: "manual", ...init }), bindings)

export type Browser = Record<string, string>

export const signIn = async (bindings: CombinedBindings): Promise<Browser> => {
  const response = await send(bindings, "/dev/login", { method: "POST" })
  await readJson(response, TokenBody)
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ")
  return { cookie }
}

export const MetadataBody = z.looseObject({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string(),
  scopes_supported: z.array(z.string()),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()),
  authorization_response_iss_parameter_supported: z.boolean()
})

export const ClientBody = z.looseObject({ client_id: z.string() })

export const TokensBody = z.looseObject({
  access_token: z.string(),
  refresh_token: z.string(),
  expires_in: z.number(),
  token_type: z.string(),
  scope: z.string()
})

export const ErrorBody = z.looseObject({ error: z.string() })

export const JwksBody = z.object({ keys: z.array(z.looseObject({ kid: z.string() })) })

export const register = async (
  bindings: CombinedBindings,
  name = "Claude Code"
): Promise<string> => {
  const response = await send(bindings, "/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none"
    })
  })
  expect(response.ok).toBe(true)
  return (await readJson(response, ClientBody)).client_id
}

export const pkce = async () => {
  const verifier = crypto.randomUUID() + crypto.randomUUID()
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")
  return { verifier, challenge }
}

export const authorizeQuery = (clientId: string, challenge: string) =>
  new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "codevisor offline_access",
    state: "state-1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE
  })

export const location = (response: Response): URL => {
  expect([302, 303, 307]).toContain(response.status)
  return new URL(response.headers.get("location") ?? "", BASE)
}

export const pathAndQuery = (url: URL) => `${url.pathname}${url.search}`

export const consentQuery = async (
  bindings: CombinedBindings,
  token: Browser,
  clientId: string
) => {
  const { verifier, challenge } = await pkce()
  const signedOut = await send(
    bindings,
    `/api/auth/oauth2/authorize?${authorizeQuery(clientId, challenge).toString()}`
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

export const decide = (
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

export const tokenRequest = (bindings: CombinedBindings, form: Record<string, string>) =>
  send(bindings, "/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString()
  })

export const grant = async (bindings: CombinedBindings) => {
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
  return { browser: token, clientId, tokens: await readJson(issued, TokensBody) }
}

export const refresh = (bindings: CombinedBindings, clientId: string, refreshToken: string) =>
  tokenRequest(bindings, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    resource: RESOURCE
  })
