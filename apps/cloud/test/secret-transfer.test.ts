import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { describe, expect, it, vi } from "vitest"

import { openSecrets, SealedSecretsBody } from "../src/ops/sealed-secrets.js"
import { verified, verifyCloudSecrets } from "../src/ops/secret-client.js"
import { SECRET_TRANSFER_PATH } from "../src/ops/secret-transfer.js"
import worker from "../src/worker.js"
import { bindings, routeTo, secrets, signer, source, target } from "./secret-transfer-support.js"

const transferRequest = async (token?: string) =>
  worker.fetch(
    new Request(`${source}${SECRET_TRANSFER_PATH}`, {
      method: "POST",
      ...(token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } })
    }),
    bindings()
  )

const token = (purpose: "secret-transfer" | "secret-check", receiverKey?: string) =>
  signer.opsToken({ purpose, id: crypto.randomUUID(), ...(receiverKey ? { receiverKey } : {}) })

const check = (secretCheckToken: string) =>
  worker.fetch(
    new Request(`${source}/api/ops/secret-check`, {
      method: "POST",
      headers: { authorization: `Bearer ${secretCheckToken}`, "content-type": "application/json" },
      body: JSON.stringify({ challenge: "A".repeat(43) })
    }),
    bindings()
  )

describe("secret transfer", () => {
  it("hands the secrets over once, sealed to the receiver, and refuses everything else", async () => {
    const receiver = generateDeviceKeyPair()

    expect((await transferRequest()).status).toBe(401)
    expect((await transferRequest(await token("secret-check", receiver.publicKey))).status).toBe(
      401
    )
    expect((await transferRequest(await token("secret-transfer", "not-a-key"))).status).toBe(400)

    const id = crypto.randomUUID()
    const sealed = await transferRequest(
      await signer.opsToken({ purpose: "secret-transfer", id, receiverKey: receiver.publicKey })
    )
    expect(sealed.status).toBe(200)
    const envelope = SealedSecretsBody.parse(await sealed.json())
    expect(JSON.stringify(envelope)).not.toContain(secrets.GITHUB_CLIENT_SECRET)
    const opened = openSecrets(receiver.secretKey, envelope)
    expect(opened.values).toEqual(secrets)
    expect(opened.missing).toContain("RESEND_API_KEY")
    expect(() => openSecrets(generateDeviceKeyPair().secretKey, envelope)).toThrow()

    expect((await transferRequest(await token("secret-transfer", receiver.publicKey))).status).toBe(
      410
    )
    vi.setSystemTime(new Date("2026-12-22T00:00:00Z"))
    expect((await transferRequest(await token("secret-transfer", receiver.publicKey))).status).toBe(
      404
    )
  })
})

describe("secret check", () => {
  it("proves a target holds the same secrets without either side revealing them", async () => {
    routeTo({ [source]: bindings(), [target]: bindings() })

    const report = await verifyCloudSecrets(signer, source, target)

    expect(verified(report)).toBe(true)
    expect(report.matching).toEqual(Object.keys(secrets).toSorted())
    expect(JSON.stringify(report)).not.toContain(secrets.BETTER_AUTH_SECRET)
  })

  it("catches a different auth secret by its digest and by session signatures", async () => {
    routeTo({
      [source]: bindings(),
      [target]: bindings({ BETTER_AUTH_SECRET: "a-different-auth-secret-0123456789" })
    })

    const report = await verifyCloudSecrets(signer, source, target)

    expect(verified(report)).toBe(false)
    expect(report.mismatched).toEqual(["BETTER_AUTH_SECRET"])
    expect(report.sourceSignatureVerifiesAtTarget).toBe(false)
    expect(report.targetSignatureVerifiesAtSource).toBe(false)
  })

  it("closes with the transfer window and refuses tokens for other purposes", async () => {
    const transferToken = await signer.opsToken({
      purpose: "secret-transfer",
      id: crypto.randomUUID()
    })
    const checkToken = await signer.opsToken({ purpose: "secret-check", id: crypto.randomUUID() })

    expect((await check(transferToken)).status).toBe(401)
    expect((await check(checkToken)).status).toBe(200)
    vi.setSystemTime(new Date("2026-12-22T00:00:00Z"))
    expect((await check(checkToken)).status).toBe(404)
  })
})
