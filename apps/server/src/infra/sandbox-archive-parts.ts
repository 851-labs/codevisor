import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, open, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join, relative } from "node:path"

import {
  openForDevice,
  parseSealedPackage,
  sealForDevices
} from "@codevisor/cloud-crypto/sealed-package"
import { Schema } from "effect"

import type { CloudMachineIdentity, CloudSandboxClient } from "./cloud-sandbox-client.js"
import { SAVED_CHAT_CHUNK_BYTES } from "./sandbox-saved-chats.js"

const Part = Schema.Struct({ digest: Schema.String, key: Schema.String })
type Part = typeof Part.Type
export const ArchiveFile = Schema.Struct({
  path: Schema.String,
  parts: Schema.Array(Part),
  size: Schema.Number
})
type ArchiveFile = typeof ArchiveFile.Type

const decodeKnown = Schema.decodeUnknownSync(Schema.Struct({ parts: Schema.Array(Schema.String) }))
const decodeCache = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Part))
)
const keyBytes = 32
const nonceBytes = 12
const tagBytes = 16

interface Upload {
  readonly cache: Map<string, Part>
  readonly available: Set<string>
  readonly put: (digest: string, data: Uint8Array) => Promise<void>
}

export const uploadArchiveFiles = async (
  cloud: Pick<CloudSandboxClient, "request" | "putBytes">,
  identity: CloudMachineIdentity,
  dataDir: string,
  sandboxId: string,
  root: string,
  paths: readonly string[]
) => {
  const url = partUrl(sandboxId)
  const known = decodeKnown(await cloud.request("GET", url))
  const available = new Set(known.parts)
  const path = join(dataDir, "archive-cache-" + digestOf(Buffer.from(sandboxId)) + ".json")
  const cache = await previousParts(path, identity)
  for (const [fingerprint, part] of cache) {
    if (!available.has(part.digest)) cache.delete(fingerprint)
  }
  const upload: Upload = {
    available,
    cache,
    put: (id, bytes) => cloud.putBytes(url + "/" + id, bytes)
  }
  const files: ArchiveFile[] = []
  try {
    for (const file of paths) files.push(await uploadFile(upload, root, file))
    return files
  } finally {
    await saveCache(path, cache, identity)
  }
}

export const downloadArchiveFile = async (
  cloud: Pick<CloudSandboxClient, "getBytes">,
  sandboxId: string,
  file: ArchiveFile,
  target: string
) => {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const handle = await open(target, "wx", 0o600)
  try {
    let size = 0
    for (const part of file.parts) {
      if (!/^[0-9a-f]{64}$/.test(part.digest)) throw new Error("Invalid archive part")
      const bytes = await cloud.getBytes(partUrl(sandboxId) + "/" + part.digest)
      if (digestOf(bytes) !== part.digest) throw new Error("Damaged sandbox archive")
      const plain = decrypt(bytes, part)
      await handle.writeFile(plain)
      size += plain.length
    }
    if (size !== file.size) throw new Error("Incomplete sandbox archive")
    await handle.sync()
  } finally {
    await handle.close()
  }
}

const partUrl = (id: string) => `/api/machine/sandbox-archive/${encodeURIComponent(id)}/parts`
const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

const uploadFile = async (upload: Upload, root: string, path: string): Promise<ArchiveFile> => {
  const parts: Part[] = []
  let size = 0
  for await (const data of createReadStream(path, { highWaterMark: SAVED_CHAT_CHUNK_BYTES })) {
    const bytes = Buffer.from(data)
    parts.push(await uploadPart(upload, bytes))
    size += bytes.length
  }
  return { path: relative(root, path).split("\\").join("/"), parts, size }
}

const uploadPart = async ({ cache, available, put }: Upload, plain: Buffer): Promise<Part> => {
  const fingerprint = digestOf(plain)
  const saved = cache.get(fingerprint)
  if (saved && available.has(saved.digest)) return saved

  const key = randomBytes(keyBytes)
  const nonce = randomBytes(nonceBytes)
  const cipher = createCipheriv("aes-256-gcm", key, nonce)
  const encrypted = Buffer.concat([
    nonce,
    cipher.update(plain),
    cipher.final(),
    cipher.getAuthTag()
  ])
  const part = { digest: digestOf(encrypted), key: key.toString("base64") }
  await put(part.digest, encrypted)
  available.add(part.digest)
  cache.set(fingerprint, part)
  return part
}

const decrypt = (bytes: Uint8Array, part: Part) => {
  const key = Buffer.from(part.key, "base64")
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, nonceBytes))
  cipher.setAuthTag(bytes.subarray(-tagBytes))
  return Buffer.concat([cipher.update(bytes.subarray(nonceBytes, -tagBytes)), cipher.final()])
}

const previousParts = async (path: string, identity: CloudMachineIdentity) => {
  try {
    const sealed = parseSealedPackage(await readFile(path, "utf8"))
    const raw = openForDevice(identity.secretKey, identity.deviceId, identity.publicKey, sealed)
    return new Map(Object.entries(decodeCache(new TextDecoder().decode(raw))))
  } catch {
    return new Map<string, Part>()
  }
}

const saveCache = async (
  path: string,
  cache: Map<string, Part>,
  identity: CloudMachineIdentity
) => {
  const plain = Buffer.from(JSON.stringify(Object.fromEntries(cache)))
  const sealed = sealForDevices(
    identity.secretKey,
    [{ deviceId: identity.deviceId, publicKey: identity.publicKey }],
    plain
  )
  await writeFile(path + ".tmp", JSON.stringify(sealed), { mode: 0o600 })
  await rename(path + ".tmp", path)
}
