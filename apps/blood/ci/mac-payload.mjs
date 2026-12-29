import { createHash } from "node:crypto"
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { basename, dirname, join, normalize, resolve, sep } from "node:path"

export function packApp(contents, target, env) {
  const header = buildHeader(env)
  const root = resolve(contents)
  checkBundle(root)
  checkTarget(dirname(root), target)
  const inputs = files.map((file) => buildInput(root, file))
  const payload = encode(header, inputs)

  writeNewFile(target, payload, 0o600)
  return sha256(payload)
}

export function unpackApp(file, freshFolder, digest, env) {
  const header = buildHeader(env)
  const payload = verifiedPayload(file, digest)
  if (!payload.subarray(0, header.length).equals(header))
    throw new Error("Unexpected Blood payload version, build run ID or attempt")

  const entries = decode(payload, header.length)
  return writeBundle(normalize(freshFolder), entries)
}

const appName = "Codevisor Blood.app"
const mib = 1024 * 1024
const maxPayload = 280 * mib
const magic = Buffer.from("CVBMAC01")
const buildFieldBytes = 8
const lengthBytes = 4
const permissions = 0o7777
const directoryMode = 0o755

const files = [
  dataFile("Info.plist"),
  executable("MacOS/Codevisor Blood", 80),
  dataFile("Resources/LICENSE"),
  dataFile("Resources/Preview.icns"),
  dataFile("Resources/Blood-LICENSE.txt"),
  dataFile("Resources/ThirdPartyNotices.txt"),
  dataFile("Resources/THIRD-PARTY-NOTICES.md"),
  dataFile("Resources/UNICODE-LICENSE.txt"),
  executable("Helpers/CodevisorReader", 190),
  executable("Frameworks/BloodImaging.node", 2)
]
const folders = [...new Set(files.map((file) => dirname(file.path)))].filter((name) => name !== ".")

function dataFile(path) {
  return { path, mode: 0o644, limit: 10 * mib }
}

function executable(path, limitMiB) {
  return { path, mode: 0o755, limit: limitMiB * mib }
}

function buildHeader(env) {
  const header = Buffer.alloc(magic.length + 2 * buildFieldBytes)
  magic.copy(header)
  header.writeBigUInt64BE(buildValue(env, "GITHUB_RUN_ID"), magic.length)
  header.writeBigUInt64BE(buildValue(env, "GITHUB_RUN_ATTEMPT"), magic.length + buildFieldBytes)
  return header
}

function buildValue(env, key) {
  const value = env?.[key]
  const decimal = typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value)
  if (!decimal) throw new Error(`Expected a positive decimal integer in ${key}`)

  const number = BigInt(value)
  if (number > 0xffff_ffff_ffff_ffffn) throw new Error(`Value exceeds 64 bits in ${key}`)
  return number
}

function checkBundle(contents) {
  const bundle = dirname(contents)
  const valid = basename(bundle) === appName && basename(contents) === "Contents"
  if (!valid) throw new Error("Expected Codevisor Blood.app/Contents")

  checkDirectory(bundle, ["Contents"])
  for (const folder of [".", ...folders]) {
    const children = files.filter((file) => dirname(file.path) === folder)
    const names = children.map((file) => basename(file.path))
    if (folder === ".") names.push(...folders)
    checkDirectory(join(contents, folder), names)
  }
}

function checkTarget(bundle, target) {
  const source = realpathSync.native(bundle)
  const destination = realpathSync.native(dirname(target))
  const inside = destination === source || destination.startsWith(source + sep)
  if (inside) throw new Error("Expected a payload target outside the app")
}

function checkDirectory(path, names) {
  const info = lstatSync(path)
  if (!info.isDirectory()) throw new Error(`Expected a directory at ${path}`)
  checkMode(path, info, directoryMode)

  const missing = new Set(names)
  const directory = opendirSync(path)
  try {
    for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
      if (!missing.delete(entry.name)) throw new Error(`Unexpected entries in ${path}`)
    }
  } finally {
    directory.closeSync()
  }
  if (missing.size) throw new Error(`Missing entries in ${path}`)
}

function buildInput(root, file) {
  const input = regularFile(join(root, file.path))
  checkMode(file.path, input.info, file.mode)
  checkSize(file.path, input.info.size, file.limit)
  return input
}

function regularFile(path) {
  const info = lstatSync(path)
  const regular = info.isFile() && info.nlink === 1
  if (!regular) throw new Error(`Expected a regular file with one link at ${path}`)
  return { path, info }
}

function checkMode(path, info, mode) {
  if ((info.mode & permissions) !== mode) throw new Error(`Unexpected mode for ${path}`)
}

function checkSize(name, size, limit) {
  const valid = size > 0 && size <= limit
  if (!valid) throw new Error(`Invalid size for ${name}`)
}

function encode(header, inputs) {
  const size = inputs.reduce((sum, input) => sum + lengthBytes + input.info.size, header.length)
  checkSize("Blood payload", size, maxPayload)
  const payload = Buffer.alloc(size)
  let offset = header.copy(payload)
  for (const input of inputs) {
    const length = input.info.size
    offset = payload.writeUInt32BE(length, offset)
    readInto(input, payload.subarray(offset, offset + length))
    offset += length
  }
  return payload
}

function verifiedPayload(file, digest) {
  const valid = typeof digest === "string" && /^[0-9a-f]{64}$/i.test(digest)
  if (!valid) throw new Error("Expected a SHA-256 digest")

  const input = regularFile(file)
  checkSize("Blood payload", input.info.size, maxPayload)
  const payload = Buffer.alloc(input.info.size)
  readInto(input, payload)
  if (sha256(payload) !== digest.toLowerCase()) throw new Error("Blood payload digest mismatch")
  return payload
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex")
}

function readInto({ path, info }, bytes) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    checkUnchanged(fd, info)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!count) throw new Error(`Truncated input at ${path}`)
      offset += count
    }
    checkUnchanged(fd, info)
  } finally {
    closeSync(fd)
  }
}

function checkUnchanged(fd, before) {
  const after = fstatSync(fd)
  const same =
    after.dev === before.dev &&
    after.ino === before.ino &&
    after.mode === before.mode &&
    after.nlink === before.nlink &&
    after.size === before.size &&
    after.ctimeMs === before.ctimeMs
  if (!same) throw new Error("Blood payload input changed during packaging")
}

function decode(payload, offset) {
  const entries = []
  for (const file of files) {
    if (offset + lengthBytes > payload.length) throw new Error("Truncated Blood payload length")
    const length = payload.readUInt32BE(offset)
    checkSize(file.path, length, file.limit)
    offset += lengthBytes

    const end = offset + length
    if (end > payload.length) throw new Error(`Truncated Blood payload entry for ${file.path}`)
    entries.push({ ...file, bytes: payload.subarray(offset, end) })
    offset = end
  }
  if (offset !== payload.length) throw new Error("Trailing bytes in Blood payload")
  return entries
}

function writeBundle(freshFolder, entries) {
  mkdirSync(freshFolder, { mode: 0o700 })
  try {
    const bundle = newDirectory(freshFolder, appName)
    const contents = newDirectory(bundle, "Contents")
    for (const folder of folders) newDirectory(contents, folder)
    for (const file of entries) writeNewFile(join(contents, file.path), file.bytes, file.mode)
    return contents
  } catch (error) {
    rmSync(freshFolder, { recursive: true, force: true })
    throw error
  }
}

function newDirectory(parent, name) {
  const path = join(parent, name)
  mkdirSync(path, { mode: directoryMode })
  chmodSync(path, directoryMode)
  return path
}

function writeNewFile(path, bytes, mode) {
  const fd = openSync(path, "wx", 0o600)
  try {
    writeFileSync(fd, bytes)
    fchmodSync(fd, mode)
  } catch (error) {
    rmSync(path)
    throw error
  } finally {
    closeSync(fd)
  }
}
