import { chacha20poly1305 } from "@noble/ciphers/chacha.js"
import { x25519 } from "@noble/curves/ed25519.js"

import { acceptChannel, fromBase64Url, NONCE_LENGTH, openChannel, toBase64Url } from "./index.js"

export interface PackageRecipient {
  readonly deviceId: string
  readonly publicKey: string
}

export interface SealedRecipient {
  readonly deviceId: string
  readonly ephemeralPublicKey: string
  readonly key: string
  readonly sender?: string
}

export interface SealedPackage {
  readonly version: 1
  readonly sender: string
  readonly recipients: ReadonlyArray<SealedRecipient>
  readonly nonce: string
  readonly body: string
}

const BODY_AAD = new TextEncoder().encode("codevisor-sealed-package-v1")
const KEY_CHANNEL = "codevisor-sealed-package-key"

export const sealForDevices = (
  senderSecretKey: string,
  recipients: ReadonlyArray<PackageRecipient>,
  plaintext: Uint8Array
): SealedPackage => {
  if (recipients.length === 0) throw new Error("a sealed package needs at least one recipient")
  const dataKey = x25519.utils.randomSecretKey()
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_LENGTH))
  return {
    version: 1,
    sender: toBase64Url(x25519.getPublicKey(fromBase64Url(senderSecretKey))),
    recipients: wrapFor(senderSecretKey, recipients, dataKey),
    nonce: toBase64Url(nonce),
    body: toBase64Url(chacha20poly1305(dataKey, nonce, BODY_AAD).encrypt(plaintext))
  }
}

export const openForDevice = (
  recipientSecretKey: string,
  deviceId: string,
  expectedSender: string,
  sealed: SealedPackage
): Uint8Array => openBody(sealed, dataKeyFor(recipientSecretKey, deviceId, expectedSender, sealed))

export const reshareForDevices = (
  recipientSecretKey: string,
  deviceId: string,
  expectedSender: string,
  sealed: SealedPackage,
  recipients: ReadonlyArray<PackageRecipient>
): ReadonlyArray<SealedRecipient> => {
  const dataKey = dataKeyFor(recipientSecretKey, deviceId, expectedSender, sealed)
  openBody(sealed, dataKey)
  const known = new Set(sealed.recipients.map((recipient) => recipient.deviceId))
  const sender = toBase64Url(x25519.getPublicKey(fromBase64Url(recipientSecretKey)))
  return wrapFor(
    recipientSecretKey,
    recipients.filter((recipient) => !known.has(recipient.deviceId)),
    dataKey
  ).map((recipient) => ({ ...recipient, sender }))
}

const wrapFor = (
  wrapperSecretKey: string,
  recipients: ReadonlyArray<PackageRecipient>,
  dataKey: Uint8Array
): ReadonlyArray<SealedRecipient> =>
  recipients.map((recipient) => {
    const channel = openChannel(wrapperSecretKey, recipient.publicKey)
    const key = channel.cipher.seal(
      `${KEY_CHANNEL}|${recipient.deviceId}`,
      "opener-to-responder",
      0,
      dataKey
    )
    return {
      deviceId: recipient.deviceId,
      ephemeralPublicKey: channel.ephemeralPublicKey,
      key: toBase64Url(key)
    }
  })

const dataKeyFor = (
  recipientSecretKey: string,
  deviceId: string,
  expectedSender: string,
  sealed: SealedPackage
): Uint8Array => {
  if (sealed.sender !== expectedSender) throw new Error("this package wasn't sealed by that device")
  const mine = sealed.recipients.find((recipient) => recipient.deviceId === deviceId)
  if (mine === undefined) throw new Error("this package wasn't sealed for this device")
  const cipher = acceptChannel(
    recipientSecretKey,
    mine.sender ?? sealed.sender,
    mine.ephemeralPublicKey
  )
  return cipher.open(
    `${KEY_CHANNEL}|${deviceId}`,
    "opener-to-responder",
    0,
    fromBase64Url(mine.key)
  )
}

const openBody = (sealed: SealedPackage, dataKey: Uint8Array): Uint8Array =>
  chacha20poly1305(dataKey, fromBase64Url(sealed.nonce), BODY_AAD).decrypt(
    fromBase64Url(sealed.body)
  )

const text = (value: unknown, key: string): string => {
  const field: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
  if (typeof field !== "string") throw new Error(`a sealed package needs ${key}`)
  return field
}

export const parseSealedPackage = (raw: string): SealedPackage => {
  const value: unknown = JSON.parse(raw)
  const version =
    typeof value === "object" && value !== null ? Reflect.get(value, "version") : undefined
  if (version !== 1) throw new Error("this sealed package is from a newer Codevisor")
  const recipients: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, "recipients") : undefined
  if (!Array.isArray(recipients)) throw new Error("a sealed package needs recipients")
  return {
    version: 1,
    sender: text(value, "sender"),
    recipients: recipients.map(parseRecipient),
    nonce: text(value, "nonce"),
    body: text(value, "body")
  }
}

export const parseRecipient = (recipient: unknown): SealedRecipient => {
  const sender: unknown =
    typeof recipient === "object" && recipient !== null
      ? Reflect.get(recipient, "sender")
      : undefined
  if (sender !== undefined && typeof sender !== "string")
    throw new Error("a recipient's sender must be text")
  return {
    deviceId: text(recipient, "deviceId"),
    ephemeralPublicKey: text(recipient, "ephemeralPublicKey"),
    key: text(recipient, "key"),
    ...(sender === undefined ? {} : { sender })
  }
}
