import { identityKey, repositoryPart, validRepository } from "./repository-key.mjs"

const urlLimit = 4096
const directoryLimit = 255
const hostLimit = 253

export function cloneInput(raw) {
  if (!hasInputFields(raw)) throw invalid()
  const { url, leaf } = validatedRemote(raw.url)
  const supplied = Object.getOwnPropertyDescriptor(raw, "name")?.value
  const name = supplied === undefined ? "" : trimmed(supplied)

  if (name) {
    if (!validDirectory(name)) throw invalid()
    return { url, name }
  }

  if (!canDeriveDirectory(leaf)) throw invalid()
  return { url }
}

export function cloneUrl(value) {
  return validatedRemote(value).url
}

function validatedRemote(value) {
  const url = trimmed(value)
  if (Buffer.byteLength(url) > urlLimit) throw invalid()
  const leaf = repositoryLeaf(url)
  if (!validRepository(identityKey(url))) throw invalid()
  return { url, leaf }
}

function invalid() {
  return new Error("Invalid clone input")
}

function hasInputFields(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false
  const prototype = Object.getPrototypeOf(raw)
  if (prototype !== Object.prototype && prototype !== null) return false
  if (!Object.hasOwn(raw, "url")) return false
  return Reflect.ownKeys(raw).every((key) => {
    if (key !== "url" && key !== "name") return false
    return Object.hasOwn(Object.getOwnPropertyDescriptor(raw, key), "value")
  })
}

function trimmed(value) {
  if (typeof value !== "string" || value.length > urlLimit || /[\p{C}\p{Zl}\p{Zp}]/u.test(value))
    throw invalid()
  return value.trim()
}

function validDirectory(name) {
  if (Buffer.byteLength(name) > directoryLimit) return false
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._+ -]*$/u.test(name)
}

function canDeriveDirectory(leaf) {
  const name = leaf.replace(/\.git$/i, "")
  return name.length <= directoryLimit && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
}

const remotePattern =
  /^(?:https:\/\/|ssh:\/\/git@)(\[[\da-fA-F:.]+\]|[\w.-]+)(?::(\d{1,5}))?\/(.+)$/
const scpPattern = /^git@([\w.-]+):(.+)$/

function repositoryLeaf(url) {
  const remote = remotePattern.exec(url)
  if (remote) {
    const [, host, port, path] = remote
    if (!URL.canParse(url) || !validHost(host) || Number(port) === 0) throw invalid()
    return pathLeaf(path, true)
  }

  const scp = scpPattern.exec(url)
  if (!scp || !validHost(scp[1])) throw invalid()
  return pathLeaf(scp[2], false)
}

function pathLeaf(path, encoded) {
  if (/\s/u.test(path)) throw invalid()
  const parts = path.replace(/\/$/, "").split("/")
  for (const part of parts) {
    const decoded = encoded ? decodePart(part) : part
    if (!repositoryPart(decoded)) throw invalid()
  }
  return parts.at(-1)
}

function validHost(host) {
  if (host.startsWith("[")) return true
  if (host.length > hostLimit) return false
  return host.split(".").every((label) => /^\w(?:[\w-]{0,61}\w)?$/.test(label))
}

function decodePart(part) {
  try {
    return decodeURIComponent(part)
  } catch {
    throw invalid()
  }
}
