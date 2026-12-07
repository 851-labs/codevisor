import type { CredentialCommand, CredentialCoordinationResult } from "@codevisor/api"
import { describe, expect, it } from "vitest"

import { sandboxToken, type SignInBundle, type SignInCrypto } from "../../src/sandboxes/tokens.ts"

const reference = { id: "credential-0123456789", key: "k".repeat(43) }
const clock = { now: () => 1_000_000, sleep: () => Promise.resolve() }

const decodeBundle = (sealed: string): SignInBundle => {
  const parsed: unknown = JSON.parse(sealed)
  if (typeof parsed !== "object" || parsed === null) throw new Error("not a bundle")
  return {
    accessToken: String(Reflect.get(parsed, "accessToken")),
    expiresAt: Number(Reflect.get(parsed, "expiresAt")),
    ownership: Reflect.get(parsed, "ownership") === "managed" ? "managed" : "external",
    ...(typeof Reflect.get(parsed, "refreshToken") === "string"
      ? { refreshToken: String(Reflect.get(parsed, "refreshToken")) }
      : {})
  }
}

const signInCrypto = (refreshed: SignInBundle): SignInCrypto & { refreshes: number } => {
  const fake = {
    refreshes: 0,
    open: (_reference: unknown, sealed: string) => decodeBundle(sealed),
    seal: (_reference: unknown, bundle: SignInBundle) => JSON.stringify(bundle),
    refresh: () => {
      fake.refreshes += 1
      return Promise.resolve(refreshed)
    }
  }
  return fake
}

const hub = (bundle: SignInBundle) => {
  const commands: Array<CredentialCommand> = []
  let sealed = JSON.stringify(bundle)
  let generation = 1
  const coordinate = (command: CredentialCommand): Promise<CredentialCoordinationResult> => {
    commands.push(command)
    if (command.action === "acquire") return Promise.resolve({ status: "acquired" })
    if (command.action === "start") return Promise.resolve({ status: "acquired" })
    if (command.action === "commit") {
      sealed = command.sealed
      generation += 1
    }
    return Promise.resolve({ status: "ready", credential: { generation, sealed, revoked: false } })
  }
  return { coordinate, commands, sealed: () => sealed }
}

const managed = (accessToken: string, expiresAt: number): SignInBundle => ({
  accessToken,
  refreshToken: `refresh-for-${accessToken}`,
  expiresAt,
  ownership: "managed"
})

describe("sign-ins for sandboxes", () => {
  it("hands a sandbox the current token without refreshing it, and never the refresh token", async () => {
    const signIns = signInCrypto(managed("unused", 0))
    const { coordinate, commands } = hub(managed("current", clock.now() + 60 * 60 * 1000))

    const token = await sandboxToken(signIns, coordinate, clock, () => "op", reference, undefined)

    expect(token).toEqual({ accessToken: "current", expiresAt: clock.now() + 60 * 60 * 1000 })
    expect(JSON.stringify(token)).not.toContain("refresh")
    expect(signIns.refreshes).toBe(0)
    expect(commands.map((command) => command.action)).toEqual(["read"])
  })

  it("refreshes an expiring sign-in itself, under the same lease machines use, and saves it", async () => {
    const signIns = signInCrypto(managed("fresh", clock.now() + 8 * 60 * 60 * 1000))
    const shared = hub(managed("stale", clock.now() + 60 * 1000))

    const token = await sandboxToken(
      signIns,
      shared.coordinate,
      clock,
      () => "op-1",
      reference,
      undefined
    )

    expect(token.accessToken).toBe("fresh")
    expect(signIns.refreshes).toBe(1)
    expect(shared.commands.map((command) => command.action)).toEqual([
      "read",
      "acquire",
      "start",
      "commit"
    ])
    expect(shared.sealed()).toContain("fresh")
  })

  it("replaces a token the harness says was rejected, even if it hasn't expired", async () => {
    const signIns = signInCrypto(managed("replacement", clock.now() + 8 * 60 * 60 * 1000))
    const shared = hub(managed("rejected", clock.now() + 60 * 60 * 1000))

    const token = await sandboxToken(
      signIns,
      shared.coordinate,
      clock,
      () => "op",
      reference,
      "rejected"
    )

    expect(token.accessToken).toBe("replacement")
  })

  it("won't refresh a sign-in it doesn't own, and asks for a new sign-in instead", async () => {
    const shared = hub({ accessToken: "cli", expiresAt: 0, ownership: "external" })

    await expect(
      sandboxToken(
        signInCrypto(managed("x", 0)),
        shared.coordinate,
        clock,
        () => "op",
        reference,
        undefined
      )
    ).rejects.toThrow("Sign in to this account again")
  })
})
