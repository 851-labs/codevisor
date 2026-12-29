import childProcess from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import { join, resolve } from "node:path"

const version = "v26.15.1"
const distribution = `node-${version}-darwin-arm64`
const archive = `${distribution}.tar.xz`
const url = `https://nodejs.org/dist/${version}/${archive}`
const sha256 = "6c0bb15defe2f5ce840456c1fbb47a9e53a5783ae6a6da0014b73bb81f0d2d20"
const archiveBytes = 30_760_312
const downloadTimeoutMs = 120_000
const extractTimeoutMs = 60_000
const headerNames = ["node_api.h", "node_api_types.h", "js_native_api.h", "js_native_api_types.h"]
const members = ["bin/node", "LICENSE", ...headerNames.map((name) => `include/node/${name}`)]
const unsafePermissions = 0o7022
const readExecute = fs.constants.R_OK | fs.constants.X_OK

export async function installRuntime(destination) {
  const root = await buildRoot(destination)
  const path = join(root, archive)
  const file = await fs.open(path, "wx+", 0o600)
  try {
    await fs.unlink(path)
    await downloadVerifiedArchive(file)
    return await installSDK(join(root, distribution), file.fd)
  } finally {
    await file.close()
  }
}

async function buildRoot(destination) {
  const valid = typeof destination === "string" && destination && !/[\0\r\n]/.test(destination)
  if (!valid) throw new Error("Expected a Node SDK build directory")

  const root = await directory(resolve(destination))
  if ((await fs.readdir(root)).length) throw new Error("Expected an empty Node SDK build directory")
  return root
}

async function downloadVerifiedArchive(file) {
  const hash = createHash("sha256")
  let position = 0
  for await (const chunk of download()) {
    if (position + chunk.byteLength > archiveBytes) throw new Error("Node archive too large")

    const { bytesWritten } = await file.write(chunk, { position })
    if (bytesWritten !== chunk.byteLength) throw new Error("Incomplete Node archive write")
    hash.update(chunk)
    position += bytesWritten
  }

  if (!position) throw new Error("Empty Node archive")
  if (hash.digest("hex") !== sha256) throw new Error("Node archive SHA-256 mismatch")
}

async function* download() {
  const response = await fetch(url, {
    credentials: "omit",
    headers: { "Accept-Encoding": "identity" },
    redirect: "error",
    signal: AbortSignal.timeout(downloadTimeoutMs)
  }).catch(downloadFailed)

  const error = responseError(response)
  if (error) {
    await response.body?.cancel().catch(downloadFailed)
    throw error
  }

  try {
    yield* response.body
  } catch {
    downloadFailed()
  }
}

function responseError({ status, body, headers }) {
  if (status !== 200) return new Error(`Node download failed (HTTP ${status})`)
  if (!body) return new Error("Empty Node archive")

  const length = headers.get("content-length")
  const unexpected = length !== null && length !== String(archiveBytes)
  return unexpected ? new Error("Unexpected Node archive length") : undefined
}

function downloadFailed() {
  throw new Error("Node archive download failed")
}

async function installSDK(root, fd) {
  await fs.mkdir(root, { mode: 0o700 })
  try {
    extract(root, fd)
    return await runtimePaths(root)
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true })
    throw error
  }
}

function extract(root, fd) {
  const args = [
    "-xkf",
    "-",
    "--no-same-owner",
    "--no-same-permissions",
    "--no-mac-metadata",
    "--strip-components",
    "1",
    "--",
    ...members.map((path) => `${distribution}/${path}`)
  ]
  childProcess.execFileSync("/usr/bin/tar", args, {
    cwd: root,
    env: {},
    stdio: [fd, "ignore", "ignore"],
    timeout: extractTimeoutMs
  })
}

async function runtimePaths(root) {
  await directory(root)
  const bin = await directory(join(root, "bin"))
  const include = await directory(join(root, "include"))
  const headers = await directory(join(include, "node"))

  const node = await regularFile(join(bin, "node"), readExecute)
  for (const name of headerNames) await regularFile(join(headers, name))
  const license = await regularFile(join(root, "LICENSE"))
  return { node, headers, license }
}

async function directory(path) {
  const info = await fs.lstat(path)
  const safe = info.isDirectory() && !(info.mode & unsafePermissions)
  if (!safe) throw new Error(`Unsafe Node SDK directory: ${path}`)
  await fs.access(path, readExecute)
  return path
}

async function regularFile(path, access = fs.constants.R_OK) {
  const info = await fs.lstat(path)
  const regular = info.isFile() && info.nlink === 1 && info.size > 0
  if (!regular) throw new Error(`Expected a nonempty regular Node SDK file: ${path}`)

  const wrongMode = access === readExecute ? !(info.mode & 0o100) : info.mode & 0o111
  const unsafe = wrongMode || info.mode & unsafePermissions
  if (unsafe) throw new Error(`Unsafe Node SDK permissions: ${path}`)
  await fs.access(path, access)
  return path
}
