import { randomBytes } from "node:crypto"

import { draftStorage } from "./draft-storage.mjs"
import { attachmentLimit, attachmentName, maxAttachmentBytes } from "./staging.mjs"

const fields = ["key", "name", "bytes", "sha256", "version"]

export function draftAttachments(home, files) {
  const storage = draftStorage(home)

  async function stash(ids) {
    if (!Array.isArray(ids) || ids.length > attachmentLimit)
      throw new Error("Invalid draft selections")
    const selected = Array.from(ids)
    if (!selected.length) return Object.freeze([])
    if (!files.valid(selected)) throw new Error("Unavailable draft selections")

    const saved = []
    try {
      for (const id of selected) {
        saved.push(await persist(storage, files.draft(id)))
      }
      if (!files.valid(selected)) throw new Error("Draft selections changed")
      for (const ref of saved) storage.verify(ref)
      return Object.freeze(saved)
    } catch (error) {
      await remove(saved)
      throw error
    }
  }

  async function recover(refs) {
    const assets = []
    for (const ref of references(refs)) {
      let asset
      try {
        await storage.read(ref, async (file) => {
          const { name, bytes, sha256 } = ref
          asset = await files.stageDraft({ name, sizeBytes: Number(bytes), sha256 }, file)
        })
        assets.push({ asset, ref })
      } catch {
        if (asset) await files.release(asset.id)
      }
    }
    return assets.filter(({ asset }) => files.valid([asset.id]))
  }

  async function restore(refs) {
    return (await recover(refs)).map(({ asset }) => asset)
  }

  async function remove(refs) {
    const removed = new Set()
    for (const ref of references(refs)) {
      try {
        await storage.remove(ref)
      } catch (error) {
        if (error?.code && error.code !== "ENOENT") continue
      }
      removed.add(ref.key)
    }
    return removed
  }

  function available(ref) {
    try {
      storage.verify(ref)
      return true
    } catch {
      return false
    }
  }

  return { stash, restore, remove, recover, available }
}

export function draftReferences(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= attachmentLimit &&
    new Set(value.map((file) => file?.key)).size === value.length &&
    value.every((file) => reference(file) !== undefined)
  )
}

async function persist(storage, { name, sizeBytes, sha256, writeTo }) {
  const key = randomBytes(32).toString("hex")
  const ref = { key, name: attachmentName(name), bytes: String(sizeBytes), sha256 }
  if (!validBytes(ref.bytes) || !validDigest(sha256)) throw new Error("Invalid draft attachment")
  const version = await storage.create(ref, writeTo)
  return Object.freeze({ ...ref, version })
}

function references(refs) {
  if (!Array.isArray(refs) || refs.length > attachmentLimit) return []
  const checked = new Map()
  for (const input of refs) {
    const ref = reference(input)
    if (ref) checked.set(JSON.stringify(ref), ref)
  }
  return checked.values()
}

function reference(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined
  if (Object.keys(input).length !== fields.length) return undefined
  if (!fields.every((key) => Object.hasOwn(input, key))) return undefined

  const { key, name, bytes, sha256, version } = input
  if (![key, sha256, version].every(validDigest) || !validBytes(bytes)) return undefined
  try {
    return { key, name: attachmentName(name), bytes, sha256, version }
  } catch {
    return undefined
  }
}

function validBytes(value) {
  return (
    typeof value === "string" &&
    /^(0|[1-9]\d{0,8})$/.test(value) &&
    Number(value) <= maxAttachmentBytes
  )
}

function validDigest(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
}
