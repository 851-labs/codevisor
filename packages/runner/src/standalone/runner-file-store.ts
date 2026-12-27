import { hkdfSync, randomBytes } from "node:crypto"

import { FileMetadata } from "@codevisor/api"
import { chatCipher, chatAddress, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { HttpFailure } from "@codevisor/machine-routes"
import { Schema } from "effect"

import type { UploadClientOptions } from "./chat-upload-client.js"

export const partBytes = 1024 * 1024
const originals = (size: number) => Math.max(1, Math.ceil(size / partBytes))
const metadata = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ file: FileMetadata, preview: Schema.Number }))
)
const manifest = Schema.decodeUnknownSync(Schema.Struct({ sealed: Schema.String }))
const address = (id: string) => chatAddress(id, "attachment")
const algorithm = (id: string, index: number, iv: Uint8Array<ArrayBuffer>) => ({
  name: "AES-GCM",
  iv,
  additionalData: new TextEncoder().encode(JSON.stringify([id, index]))
})

export const runnerFileStore = (cloud: UploadClientOptions, sandbox: string, secret: string) => {
  const key = (purpose: string) =>
    hkdfSync("sha256", fromBase64Url(secret), "", "codevisor-runner-files-v1/" + purpose, 32)
  const binary = () =>
    crypto.subtle.importKey("raw", key("parts"), "AES-GCM", false, ["encrypt", "decrypt"])
  const request = async (id: string, suffix = "", body?: string | Uint8Array<ArrayBuffer>) => {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
      throw new HttpFailure(404, "Unknown attachment")
    const json = typeof body === "string"
    const response = await (cloud.fetch ?? fetch)(
      cloud.api() +
        "/api/machine/sandboxes/" +
        encodeURIComponent(sandbox) +
        "/files/" +
        id +
        suffix,
      {
        headers: {
          "x-api-key": cloud.apiKey,
          "content-type": json ? "application/json" : "application/octet-stream"
        },
        ...(body === undefined ? {} : { method: json ? "POST" : "PUT", body }),
        redirect: "error",
        signal: AbortSignal.timeout(cloud.timeoutMs ?? 30000)
      }
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new HttpFailure(response.status, "Attachment storage request failed")
    }
    return response
  }
  const load = async (id: string) => {
    const { sealed } = manifest(await (await request(id)).json())
    const cipher = await chatCipher(new Uint8Array(key("metadata")))
    const value = metadata(await cipher.open(address(id), sealed))
    if (value.file.id !== id) throw new HttpFailure(502, "Invalid attachment")
    return value
  }
  const upload = async (file: FileMetadata, source: AsyncIterable<Buffer>, preview?: Buffer) => {
    const { id } = file
    const cipher = await chatCipher(new Uint8Array(key("metadata")))
    const sealed = await cipher.seal(
      address(id),
      JSON.stringify({ file, preview: preview?.length ?? 0 })
    )
    const expected = originals(file.sizeBytes) + Number(!!preview)
    await request(id, "", JSON.stringify({ sealed, expected }))
    const aes = await binary()
    let index = 0
    const put = async (bytes: Buffer) => {
      const iv = randomBytes(12)
      const encrypted = await crypto.subtle.encrypt(
        algorithm(id, index, iv),
        aes,
        Uint8Array.from(bytes)
      )
      await request(id, "/" + String(index), Buffer.concat([iv, new Uint8Array(encrypted)]))
      index++
    }
    for await (const bytes of source) await put(bytes)
    if (!index) await put(Buffer.alloc(0))
    if (preview) await put(preview)
    if (index !== expected) throw new HttpFailure(502, "Incomplete attachment")
  }
  async function* read(
    { file, preview }: ReturnType<typeof metadata>,
    thumbnail: boolean,
    start: number,
    end: number
  ) {
    const aes = await binary()
    const first = thumbnail ? originals(file.sizeBytes) : Math.floor(start / partBytes)
    const last = thumbnail ? first : Math.max(0, Math.floor(end / partBytes))
    for (let index = first; index <= last; index++) {
      const response = await request(file.id, "/" + String(index))
      const bytes = new Uint8Array(await response.arrayBuffer())
      const data = Buffer.from(
        await crypto.subtle.decrypt(
          algorithm(file.id, index, bytes.slice(0, 12)),
          aes,
          bytes.subarray(12)
        )
      )
      const offset = thumbnail ? 0 : index * partBytes
      if (data.length !== (thumbnail ? preview : Math.min(partBytes, file.sizeBytes - offset)))
        throw new HttpFailure(502, "Invalid attachment length")
      yield data.subarray(Math.max(0, start - offset), end - offset + 1)
    }
  }
  return { load, upload, read }
}
