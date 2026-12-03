import { createLocalJWKSet, jwtVerify } from "jose"
import { describe, expect, it } from "vitest"

import { OAUTH_UNUSED_PATHS } from "../src/oauth-server.js"
import { BASE } from "./cloud-test-support.js"
import { readJson } from "./json-test-support.js"
import {
  consentQuery,
  decide,
  ErrorBody,
  grant,
  JwksBody,
  location,
  MetadataBody,
  cloud,
  pathAndQuery,
  refresh,
  register,
  RESOURCE,
  send,
  signIn,
  TokensBody
} from "./oauth-test-support.js"

describe("hosted MCP OAuth server", () => {
  it("publishes authorization server metadata at the root", async () => {
    const response = await send(cloud, "/.well-known/oauth-authorization-server")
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
    const token = await signIn(cloud)
    const clientId = await register(cloud)
    const { consent } = await consentQuery(cloud, token, clientId)
    const forged = await decide(cloud, token, consent, true, "https://evil.example")
    expect(forged.status).toBe(403)
  })

  it.each(OAUTH_UNUSED_PATHS)("keeps %s off", async (path) => {
    const token = await signIn(cloud)
    const posted = await send(cloud, `/api/auth${path}`, {
      method: "POST",
      headers: { ...token, origin: BASE, "content-type": "application/json" },
      body: "{}"
    })
    const fetched = await send(cloud, `/api/auth${path}`, { headers: token })
    expect([posted.status, fetched.status]).toEqual([404, 404])
  })

  it("still serves the endpoints MCP clients use", async () => {
    const token = await signIn(cloud)
    const revoked = await send(cloud, "/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "token=unknown"
    })
    const jwks = await send(cloud, "/api/auth/jwks", { headers: token })
    expect(revoked.status).not.toBe(404)
    expect(jwks.status).toBe(200)
  })

  it("asks for consent with the client's name and warns when it returns to this computer", async () => {
    const token = await signIn(cloud)
    const clientId = await register(cloud)
    const { consent } = await consentQuery(cloud, token, clientId)
    const page = await send(cloud, pathAndQuery(consent), { headers: token })
    const body = await page.text()
    expect(page.status).toBe(200)
    expect(page.headers.get("cache-control")).toBe("no-store")
    expect(body).toContain("Allow Claude Code to use your Codevisor?")
    expect(body).toContain("It can use your machines like a Codevisor agent.")
    expect(body).toContain("Only allow this if you just started it.")
    expect(body).not.toContain("127.0.0.1:33418")
  })

  it("asks a web app for consent without the localhost warning", async () => {
    const token = await signIn(cloud)
    const redirect = "https://claude.ai/api/mcp/auth_callback"
    const clientId = await register(cloud, "Claude", redirect)
    const { consent } = await consentQuery(cloud, token, clientId, redirect)
    const body = await (await send(cloud, pathAndQuery(consent), { headers: token })).text()
    expect(body).toContain("Allow Claude to use your Codevisor?")
    expect(body).toContain("It can use your machines like a Codevisor agent.")
    expect(body).not.toContain("Only allow this if you just started it.")
  })

  it("sends a signed-out consent visit back through sign-in", async () => {
    const token = await signIn(cloud)
    const clientId = await register(cloud)
    const { consent } = await consentQuery(cloud, token, clientId)
    const login = location(await send(cloud, pathAndQuery(consent)))
    expect(login.pathname).toBe("/login")
    expect(login.searchParams.get("redirect")).toMatch(/^\/oauth\/resume\?/)
  })

  it("issues a one-hour access token for the MCP resource", async () => {
    const { clientId, tokens } = await grant(cloud)
    expect(tokens.expires_in).toBe(3600)
    expect(tokens.scope.split(" ").toSorted()).toEqual(["codevisor", "offline_access"])

    const jwks = await readJson(await send(cloud, "/api/auth/jwks"), JwksBody)
    const { payload } = await jwtVerify(tokens.access_token, createLocalJWKSet(jwks), {
      issuer: BASE,
      audience: RESOURCE
    })
    expect(payload.azp).toBe(clientId)
    expect(payload.sub).toBeTruthy()
    expect(payload.exp! - payload.iat!).toBe(3600)
  })

  it("rotates refresh tokens and refuses a used one", async () => {
    const { clientId, tokens } = await grant(cloud)
    const rotated = await refresh(cloud, clientId, tokens.refresh_token)
    expect(rotated.status).toBe(200)
    const next = await readJson(rotated, TokensBody)
    expect(next.refresh_token).not.toBe(tokens.refresh_token)

    const reused = await refresh(cloud, clientId, tokens.refresh_token)
    expect(reused.status).toBe(400)
    expect((await readJson(reused, ErrorBody)).error).toBe("invalid_grant")
  })

  it("rejects a consent page for a redirect the client never registered", async () => {
    const token = await signIn(cloud)
    const clientId = await register(cloud)
    const { consent } = await consentQuery(cloud, token, clientId)
    consent.searchParams.set("redirect_uri", "https://evil.example/callback")
    const page = await send(cloud, pathAndQuery(consent), { headers: token })
    expect(page.status).toBe(400)
  })
})
