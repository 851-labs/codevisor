import { describe, expect, it } from "vitest"

import { DEV_REALTIME_PUBLIC_KEYS, DEV_REALTIME_SIGNING_KEY } from "./dev-keys.js"
import {
  CONNECT_TICKET_LIFETIME_MS,
  generateSigningKey,
  publicKeysOf,
  realtimeSigner,
  realtimeVerifier,
  type ConnectTicket
} from "./tokens.js"

const now = Date.now()

const appTicket: ConnectTicket = {
  userId: "user-1",
  kind: "app",
  sessionId: "session-1",
  issuedAtMs: now,
  expiresAtMs: now + CONNECT_TICKET_LIFETIME_MS
}

describe("realtime tokens", () => {
  it("verifies a connect ticket signed by cloud and keeps its claims", async () => {
    const token = await realtimeSigner(DEV_REALTIME_SIGNING_KEY).signConnectTicket(appTicket)

    const verified = await realtimeVerifier(DEV_REALTIME_PUBLIC_KEYS).verifyConnectTicket(token)

    expect(verified).toEqual({
      ...appTicket,
      expiresAtMs: Math.floor(appTicket.expiresAtMs / 1000) * 1000
    })
  })

  it("refuses tickets from another key, expired tickets, and internal tokens as tickets", async () => {
    const otherKey = await generateSigningKey("other")
    const verifier = realtimeVerifier(DEV_REALTIME_PUBLIC_KEYS)
    const forged = await realtimeSigner(otherKey).signConnectTicket(appTicket)
    const expired = await realtimeSigner(DEV_REALTIME_SIGNING_KEY).signConnectTicket({
      ...appTicket,
      issuedAtMs: now - 2 * CONNECT_TICKET_LIFETIME_MS,
      expiresAtMs: now - CONNECT_TICKET_LIFETIME_MS
    })
    const internal = await realtimeSigner(DEV_REALTIME_SIGNING_KEY).internalToken()

    expect(await verifier.verifyConnectTicket(forged)).toBeUndefined()
    expect(await verifier.verifyConnectTicket(expired)).toBeUndefined()
    expect(await verifier.verifyConnectTicket(internal)).toBeUndefined()
  })

  it("accepts internal tokens only from the configured keys and rotates by key id", async () => {
    const next = await generateSigningKey("next")
    const rotated = JSON.stringify([
      ...JSON.parse(DEV_REALTIME_PUBLIC_KEYS),
      ...JSON.parse(publicKeysOf(next))
    ])
    const verifier = realtimeVerifier(rotated)

    expect(await verifier.verifyInternalToken(await realtimeSigner(next).internalToken())).toBe(
      true
    )
    expect(
      await verifier.verifyInternalToken(
        await realtimeSigner(DEV_REALTIME_SIGNING_KEY).internalToken()
      )
    ).toBe(true)
    expect(
      await realtimeVerifier(DEV_REALTIME_PUBLIC_KEYS).verifyInternalToken(
        await realtimeSigner(next).internalToken()
      )
    ).toBe(false)
  })

  it("publishes only the public half of a signing key", () => {
    expect(JSON.parse(publicKeysOf(DEV_REALTIME_SIGNING_KEY))).toEqual(
      JSON.parse(DEV_REALTIME_PUBLIC_KEYS)
    )
  })

  it("binds ops tokens to one purpose and carries the receiver key", async () => {
    const signer = realtimeSigner(DEV_REALTIME_SIGNING_KEY)
    const verifier = realtimeVerifier(DEV_REALTIME_PUBLIC_KEYS)
    const transfer = await signer.opsToken({
      purpose: "secret-transfer",
      id: "transfer-0000000001",
      receiverKey: "receiver-key"
    })
    const check = await signer.opsToken({ purpose: "secret-check", id: "check-000000000001" })

    expect(await verifier.verifyOpsToken(transfer, "secret-transfer")).toEqual({
      purpose: "secret-transfer",
      id: "transfer-0000000001",
      receiverKey: "receiver-key"
    })
    expect(await verifier.verifyOpsToken(check, "secret-check")).toEqual({
      purpose: "secret-check",
      id: "check-000000000001"
    })
    expect(await verifier.verifyOpsToken(transfer, "secret-check")).toBeUndefined()
    expect(
      await verifier.verifyOpsToken(await signer.internalToken(), "secret-check")
    ).toBeUndefined()
  })
})
