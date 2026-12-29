import { createHash, randomBytes } from "node:crypto"
import type { FileHandle } from "node:fs/promises"

import { IOS_INSTALL_PATH, IOS_PART_BYTES, IOS_RELEASE_PATH } from "@codevisor/api"
import { ChannelCipher, toBase64Url } from "@codevisor/cloud-crypto"

import type { CloudServerControl } from "../server-context.js"
import { field, stringField } from "../unknown-values.js"
import type { SignedPackage } from "./verify-package.js"

export interface Download {
  readonly url: string
  readonly expiresAt: number
}

export const delivery = (cloud: CloudServerControl | undefined) => {
  const request = cloud?.machineRequest
  const deviceId = cloud?.deviceId()
  const server = cloud?.serverUrl?.()
  if (!deviceId || !request || !server) throw new Error("Connect this Mac to Codevisor Cloud.")
  const origin = new URL(server)
  if (origin.protocol !== "https:")
    throw new Error("iOS installation requires an HTTPS Codevisor Cloud server.")

  const check = async () => {
    const status = await request(
      "GET",
      IOS_RELEASE_PATH,
      undefined,
      AbortSignal.timeout(15_000)
    ).catch(() => undefined)
    if (field(status, "available") !== true)
      throw new Error("iOS Distribution isn't available on this Codevisor Cloud server.")
  }

  const upload = async (
    app: SignedPackage,
    enabled: () => Promise<boolean>,
    signal?: AbortSignal
  ) => {
    const requireConnection = async () => {
      signal?.throwIfAborted()
      if (!(await enabled()) || cloud.deviceId() !== deviceId || cloud.serverUrl?.() !== server)
        throw new Error("Cloud connection or distribution settings changed.")
    }
    await requireConnection()
    const key = randomBytes(32)
    const digest = createHash("sha256").update(key).digest("hex")
    const { title, bundleId, version, size } = app
    const result = await request(
      "POST",
      IOS_RELEASE_PATH,
      { title, bundleId, version, size, digest },
      signal
    )
    const id = stringField(result, "id")
    if (!id || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("Cloud did not accept the build.")

    const cipher = new ChannelCipher(key)
    const file = app.file
    let expiresAt = 0
    if ((await file.stat()).size !== size) throw new Error("The signed build changed. Rebuild it.")
    let index = 0
    for await (const part of parts(file, size)) {
      await requireConnection()
      const bytes = toBase64Url(cipher.seal(id, "opener-to-responder", index, part))
      const reply = await request(
        "PUT",
        IOS_RELEASE_PATH + "/" + id + "/" + index,
        { bytes },
        signal
      )
      const expiry = field(reply, "expiresAt")
      if (typeof expiry !== "number" || expiry <= Date.now())
        throw new Error("The iOS upload expired.")
      expiresAt = expiry
      index += 1
    }
    await requireConnection()
    const url = origin.origin + IOS_INSTALL_PATH + "/" + key.toString("hex") + "/install"
    return { url, expiresAt }
  }

  return { check, upload }
}

async function* parts(file: FileHandle, size: number) {
  for (let start = 0; start < size; start += IOS_PART_BYTES) {
    const part = Buffer.alloc(Math.min(IOS_PART_BYTES, size - start))
    let offset = 0
    while (offset < part.length) {
      const read = await file.read(part, offset, part.length - offset, start + offset)
      if (!read.bytesRead) throw new Error("Incomplete iOS package. Rebuild it.")
      offset += read.bytesRead
    }
    yield part
  }
}
