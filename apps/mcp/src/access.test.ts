import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose"
import { describe, expect, it } from "vitest"

import { makeAccessVerifier, unauthorizedChallenge } from "./access.js"
import { hostedMcpConfig } from "./config.js"

const PUBLIC_BASE_URL = "https://cloud.example"

const signer = async () => {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" })
  const jwk = { ...(await exportJWK(publicKey)), kid: "k-1", alg: "EdDSA" }
  const sign = (claims: Record<string, unknown>, audience = `${PUBLIC_BASE_URL}/mcp`) =>
    new SignJWT({ azp: "client-1", scope: "codevisor offline_access", ...claims })
      .setProtectedHeader({ alg: "EdDSA", kid: "k-1" })
      .setIssuer(PUBLIC_BASE_URL)
      .setAudience(audience)
      .setSubject("user-1")
      .setExpirationTime("1h")
      .sign(privateKey)
  const verifier = makeAccessVerifier({
    publicBaseUrl: PUBLIC_BASE_URL,
    keys: createLocalJWKSet({ keys: [jwk] })
  })
  return { sign, verifier }
}

describe("hosted MCP access", () => {
  it("accepts only the cloud's tokens for this MCP with the codevisor scope", async () => {
    const { sign, verifier } = await signer()

    const valid = await verifier.verify(`Bearer ${await sign({})}`)
    const otherAudience = await verifier.verify(`Bearer ${await sign({}, "https://elsewhere/mcp")}`)
    const noScope = await verifier.verify(`Bearer ${await sign({ scope: "offline_access" })}`)

    expect(valid).toMatchObject({ userId: "user-1", clientId: "client-1" })
    expect(otherAudience).toBeUndefined()
    expect(noScope).toBeUndefined()
    expect(await verifier.verify(undefined)).toBeUndefined()
    expect(await verifier.verify("Basic abc")).toBeUndefined()
    expect(await verifier.verify("Bearer not-a-jwt")).toBeUndefined()
  })

  it("points clients at the resource metadata when it challenges them", () => {
    expect(unauthorizedChallenge(PUBLIC_BASE_URL, "invalid_token")).toBe(
      `Bearer resource_metadata="${PUBLIC_BASE_URL}/.well-known/oauth-protected-resource/mcp", scope="codevisor offline_access", error="invalid_token"`
    )
  })
})

describe("hosted MCP config", () => {
  it("defaults the cloud and relay to the public URL and needs that URL", () => {
    expect(hostedMcpConfig({ PUBLIC_BASE_URL: "https://cloud.example/" })).toEqual({
      host: "0.0.0.0",
      port: 8080,
      publicBaseUrl: "https://cloud.example",
      cloudUrl: "https://cloud.example",
      realtimeUrl: "https://cloud.example",
      dataDir: "/tmp/codevisor-hosted-mcp"
    })
    expect(
      hostedMcpConfig({
        PUBLIC_BASE_URL: "https://cloud.example",
        CLOUD_URL: "http://cloud.internal:8080/",
        REALTIME_URL: "http://realtime.internal",
        PORT: "9000",
        HOST: "::",
        DATA_DIR: "/data",
        FLY_APP_NAME: "codevisor-mcp",
        FLY_MACHINE_ID: "m-1"
      })
    ).toMatchObject({
      port: 9000,
      host: "::",
      cloudUrl: "http://cloud.internal:8080",
      realtimeUrl: "http://realtime.internal",
      dataDir: "/data",
      fly: { app: "codevisor-mcp", machineId: "m-1" }
    })
    expect(() => hostedMcpConfig({})).toThrow("PUBLIC_BASE_URL is required")
  })
})
