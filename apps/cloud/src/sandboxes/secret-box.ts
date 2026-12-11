import { fromBase64Url, toBase64Url } from "@codevisor/cloud-crypto"

export interface SecretAddress {
  readonly userId: string
  readonly kind: string
  readonly name: string
}

export interface SealedSecret {
  readonly keyVersion: number
  readonly sealed: string
}

export interface SecretBox {
  readonly seal: (address: SecretAddress, plaintext: Uint8Array) => Promise<SealedSecret>
  readonly open: (address: SecretAddress, secret: SealedSecret) => Promise<Uint8Array>
}

export class SecretStorageUnavailable extends Error {
  override readonly name = "SecretStorageUnavailable"

  constructor() {
    super("Sandbox storage isn't set up on this Codevisor Cloud")
  }
}

const NONCE_BYTES = 12
const KEY_BYTES = 32
const SALT = new TextEncoder().encode("codevisor sandbox secrets v1")

const MALFORMED_KEYS = "SANDBOX_SECRETS_KEY entries must be <version>:<32 bytes, base64url>"

const decodedKey = (encoded: string): Uint8Array | undefined => {
  try {
    return fromBase64Url(encoded)
  } catch {
    return undefined
  }
}

export const parseMasterKeys = (
  configured: string | undefined
): ReadonlyMap<number, Uint8Array> => {
  const keys = new Map<number, Uint8Array>()
  for (const entry of (configured ?? "").split(",")) {
    const [version, encoded] = entry.trim().split(":")
    if (version === undefined || encoded === undefined) continue
    const parsed = Number(version)
    const key = decodedKey(encoded)
    if (!Number.isInteger(parsed) || parsed < 1 || key?.length !== KEY_BYTES) {
      throw new Error(MALFORMED_KEYS)
    }
    keys.set(parsed, key)
  }
  return keys
}

export const secretBox = (masterKeys: ReadonlyMap<number, Uint8Array>): SecretBox => {
  const userKeys = new Map<string, Promise<CryptoKey>>()
  const current = Math.max(0, ...masterKeys.keys())

  const userKey = (version: number, userId: string): Promise<CryptoKey> => {
    const cacheKey = `${version}\n${userId}`
    const cached = userKeys.get(cacheKey)
    if (cached !== undefined) return cached
    const master = masterKeys.get(version)
    if (master === undefined) return Promise.reject(new SecretStorageUnavailable())
    const derived = derive(master, userId)
    userKeys.set(cacheKey, derived)
    return derived
  }

  return {
    seal: async (address, plaintext) => {
      if (current === 0) throw new SecretStorageUnavailable()
      const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
      const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: boundTo(address) },
        await userKey(current, address.userId),
        plaintext
      )
      const sealed = new Uint8Array(NONCE_BYTES + ciphertext.byteLength)
      sealed.set(nonce)
      sealed.set(new Uint8Array(ciphertext), NONCE_BYTES)
      return { keyVersion: current, sealed: toBase64Url(sealed) }
    },
    open: async (address, secret) => {
      const bytes = fromBase64Url(secret.sealed)
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.subarray(0, NONCE_BYTES), additionalData: boundTo(address) },
        await userKey(secret.keyVersion, address.userId),
        bytes.subarray(NONCE_BYTES)
      )
      return new Uint8Array(plaintext)
    }
  }
}

const derive = async (master: Uint8Array, userId: string): Promise<CryptoKey> => {
  const base = await crypto.subtle.importKey("raw", master, "HKDF", false, ["deriveKey"])
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: new TextEncoder().encode(userId) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

const boundTo = (address: SecretAddress): Uint8Array =>
  new TextEncoder().encode(JSON.stringify([address.userId, address.kind, address.name]))
