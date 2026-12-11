import { describe, expect, it } from "vitest"

import {
  parseMasterKeys,
  secretBox,
  SecretStorageUnavailable
} from "../../src/sandboxes/secret-box.ts"

const key = (fill: number) => Buffer.alloc(32, fill).toString("base64url")
const address = { userId: "user-1", kind: "provider-account", name: "acct-1" }
const bytes = (text: string) => new TextEncoder().encode(text)
const text = (value: Uint8Array) => new TextDecoder().decode(value)

describe("the sandbox secret box", () => {
  it("opens what it sealed, and only for the same user, kind and name", async () => {
    const box = secretBox(parseMasterKeys(`1:${key(1)}`))
    const sealed = await box.seal(address, bytes("dtn_secret"))

    expect(sealed.sealed).not.toContain("dtn_secret")
    expect(text(await box.open(address, sealed))).toBe("dtn_secret")
    await expect(box.open({ ...address, userId: "user-2" }, sealed)).rejects.toThrow()
    await expect(box.open({ ...address, kind: "git-sign-in" }, sealed)).rejects.toThrow()
    await expect(box.open({ ...address, name: "acct-2" }, sealed)).rejects.toThrow()
  })

  it("seals with the newest key and still opens what older keys sealed", async () => {
    const old = await secretBox(parseMasterKeys(`1:${key(1)}`)).seal(address, bytes("before"))
    const rotated = secretBox(parseMasterKeys(`1:${key(1)},2:${key(2)}`))

    expect(text(await rotated.open(address, old))).toBe("before")
    expect((await rotated.seal(address, bytes("after"))).keyVersion).toBe(2)
  })

  it("refuses to store anything without a key, rather than storing it in the clear", async () => {
    await expect(secretBox(parseMasterKeys(undefined)).seal(address, bytes("x"))).rejects.toThrow(
      SecretStorageUnavailable
    )
    expect(() => parseMasterKeys("1:short")).toThrow()
  })
})
