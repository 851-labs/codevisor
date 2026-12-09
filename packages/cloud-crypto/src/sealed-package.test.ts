import { describe, expect, it } from "vitest"

import { generateDeviceKeyPair } from "./index.js"
import {
  openForDevice,
  parseSealedPackage,
  reshareForDevices,
  sealForDevices
} from "./sealed-package.js"

const text = (value: string) => new TextEncoder().encode(value)

describe("a package sealed for a user's devices", () => {
  it("opens for each recipient device, and shows who sealed it", () => {
    const sandbox = generateDeviceKeyPair()
    const mac = generateDeviceKeyPair()
    const laptop = generateDeviceKeyPair()

    const sealed = sealForDevices(
      sandbox.secretKey,
      [
        { deviceId: "mac", publicKey: mac.publicKey },
        { deviceId: "laptop", publicKey: laptop.publicKey }
      ],
      text("chats and work")
    )

    expect(JSON.stringify(sealed)).not.toContain("chats and work")
    expect(sealed.sender).toBe(sandbox.publicKey)
    for (const [deviceId, keys] of [
      ["mac", mac],
      ["laptop", laptop]
    ] as const) {
      const opened = openForDevice(keys.secretKey, deviceId, sandbox.publicKey, sealed)
      expect(new TextDecoder().decode(opened)).toBe("chats and work")
    }
  })

  it("can't be opened by another device, read as another sender's, or altered", () => {
    const sandbox = generateDeviceKeyPair()
    const mac = generateDeviceKeyPair()
    const stranger = generateDeviceKeyPair()
    const sealed = sealForDevices(
      sandbox.secretKey,
      [{ deviceId: "mac", publicKey: mac.publicKey }],
      text("x")
    )

    expect(() => openForDevice(stranger.secretKey, "stranger", sandbox.publicKey, sealed)).toThrow(
      "wasn't sealed for this device"
    )
    expect(() => openForDevice(stranger.secretKey, "mac", sandbox.publicKey, sealed)).toThrow()
    expect(() => openForDevice(mac.secretKey, "mac", stranger.publicKey, sealed)).toThrow(
      "wasn't sealed by"
    )
    const tampered = {
      ...sealed,
      body: sealed.body.slice(0, -2) + (sealed.body.endsWith("A") ? "BB" : "AA")
    }
    expect(() => openForDevice(mac.secretKey, "mac", sandbox.publicKey, tampered)).toThrow()
    expect(() => sealForDevices(sandbox.secretKey, [], text("x"))).toThrow("at least one recipient")
  })

  it("lets a device that can open it share it with a device that joined later, and nobody else", () => {
    const sandbox = generateDeviceKeyPair()
    const phone = generateDeviceKeyPair()
    const newMac = generateDeviceKeyPair()
    const stranger = generateDeviceKeyPair()
    const sealed = sealForDevices(
      sandbox.secretKey,
      [{ deviceId: "phone", publicKey: phone.publicKey }],
      text("chats and work")
    )

    const added = reshareForDevices(phone.secretKey, "phone", sandbox.publicKey, sealed, [
      { deviceId: "phone", publicKey: phone.publicKey },
      { deviceId: "new-mac", publicKey: newMac.publicKey }
    ])
    const shared = parseSealedPackage(
      JSON.stringify({ ...sealed, recipients: [...sealed.recipients, ...added] })
    )

    expect(added.map((recipient) => [recipient.deviceId, recipient.sender])).toEqual([
      ["new-mac", phone.publicKey]
    ])
    expect(
      new TextDecoder().decode(
        openForDevice(newMac.secretKey, "new-mac", sandbox.publicKey, shared)
      )
    ).toBe("chats and work")
    expect(() =>
      reshareForDevices(stranger.secretKey, "phone", sandbox.publicKey, sealed, [
        { deviceId: "stranger", publicKey: stranger.publicKey }
      ])
    ).toThrow()
    const forged = {
      ...shared,
      recipients: shared.recipients.map((recipient) =>
        recipient.deviceId === "new-mac" ? { ...recipient, sender: stranger.publicKey } : recipient
      )
    }
    expect(() => openForDevice(newMac.secretKey, "new-mac", sandbox.publicKey, forged)).toThrow()
  })

  it("reads back from text exactly what was sealed, and refuses anything else", () => {
    const sandbox = generateDeviceKeyPair()
    const mac = generateDeviceKeyPair()
    const sealed = sealForDevices(
      sandbox.secretKey,
      [{ deviceId: "mac", publicKey: mac.publicKey }],
      text("x")
    )

    expect(parseSealedPackage(JSON.stringify(sealed))).toEqual(sealed)
    expect(() => parseSealedPackage(JSON.stringify({ ...sealed, version: 2 }))).toThrow(
      "newer Codevisor"
    )
    expect(() => parseSealedPackage(JSON.stringify({ ...sealed, recipients: "x" }))).toThrow(
      "recipients"
    )
    expect(() => parseSealedPackage(JSON.stringify({ ...sealed, body: 1 }))).toThrow("body")
  })
})
