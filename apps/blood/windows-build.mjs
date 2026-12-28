import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const lockDigest = "352ba33487463f2c201747736de5bc17439434ec1a374f3649dd510bdacbd192"
const sourceDigest = "bb0e339804b8f03c7ca33ac0abacf80c6f477b13042fcaa72709d2aee137c6df"

function digest(bytes) {
  return createHash("sha256").update(bytes).digest()
}

function packages(root) {
  const lock = readFileSync(join(root, "package.lock"), "utf8").replaceAll("\r\n", "\n")
  if (digest(lock).toString("hex") !== lockDigest)
    throw new Error("Review the Windows Blood SDK snapshot before changing package.lock.")
  const entries = /hash: "blake3:([a-f0-9]{64})"\s+path: "(pkg\/[\w./-]+)"/g
  const list = Array.from(lock.matchAll(entries), ([, hash, path]) => ({ hash, path }))
  if (list.length !== 11) throw new Error("Incomplete Blood SDK package list.")
  return list
}

function values(tool, cwd) {
  const version = execFileSync(tool, ["--version"], { cwd, encoding: "utf8", timeout: 10000 })
  if (!/^blood 0\.0\.24(?:\s|$)/.test(version)) throw new Error("Use Blood 0.0.24 on Windows.")
  const output = execFileSync(tool, ["--frozen", "--json", "pkg", "info", "ui"], {
    cwd,
    encoding: "utf8",
    timeout: 30000
  })
  const pkg = JSON.parse(output)
  if (!pkg.cached || !pkg.cache_path || pkg.source?.tag !== "v0.0.24")
    throw new Error("Run blood pkg fetch in apps/blood with Blood 0.0.24.")
  return dirname(pkg.cache_path)
}

function snapshot(source, path, files, state) {
  if (!lstatSync(source).isDirectory()) throw new Error("Expected a Blood SDK directory.")
  for (const name of readdirSync(source)) {
    const relative = path + "/" + name
    const entry = join(source, name)
    const key = relative.toLowerCase()
    if (!/^[\w.-]+$/.test(name) || state.seen.has(key) || state.seen.size >= 1024)
      throw new Error("Unexpected Windows SDK path.")
    state.seen.add(key)
    const info = lstatSync(entry)
    if (info.isDirectory()) {
      snapshot(entry, relative, files, state)
      continue
    }
    if (!info.isFile() || info.size > state.budget)
      throw new Error("Expected a regular Blood SDK source file.")
    const data = readFileSync(entry)
    state.budget -= data.length
    files.set(relative, data)
  }
}

export function verifiedWindowsSDK(cache, list) {
  const files = new Map()
  const state = { budget: 16 * 1024 * 1024, seen: new Set() }
  for (const { hash, path } of list) snapshot(join(cache, hash), path, files, state)
  const hash = createHash("sha256")
  const paths = [...files.keys()].toSorted((left, right) => {
    if (left < right) return -1
    return left > right ? 1 : 0
  })
  for (const path of paths) {
    hash.update(path + "\0")
    hash.update(digest(files.get(path)))
  }
  if (hash.digest("hex") !== sourceDigest)
    throw new Error("Windows SDK integrity check failed. Fetch the locked Blood packages again.")
  return files
}

function appDependencies(files) {
  for (const path of files.keys()) {
    if (path.endsWith("_tests.blood")) files.delete(path)
    if (!path.endsWith("/package.blood")) continue
    const manifest = files.get(path).toString("utf8")
    const production = manifest
      .replace('    test_deps: [Dep { name: "verify" }]\n', "")
      .replace(/^ +Batch \{ name: "tests", marks: \[\.Test, \.Leaf\].*\n/m, "")
      .replace(/, exclude: \["pkg\/[a-z/]+\/\*_tests\.blood"\]/, "")
    if (production !== manifest) files.set(path, Buffer.from(production))
  }
}

function appManifest(root) {
  const original = readFileSync(join(root, "package.blood"), "utf8")
  const ui =
    'Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }'
  const desktop = 'Dep { name: "ui.desktop", source: .Blood, allow_ffi: true }'
  if (!original.includes(ui) || !original.includes(desktop))
    throw new Error("Review the Windows SDK layout before changing the Blood dependencies.")
  return original
    .replace(ui, 'Dep { name: "ui", allow_ffi: true }')
    .replace(desktop, 'Dep { name: "ui.desktop", allow_ffi: true }')
}

function materialize(root, folder, files, list) {
  const app = join(folder, "codevisor")
  const members = ["codevisor", ...list.map(({ path }) => path)]
  writeFileSync(
    join(folder, "workspace.blood"),
    "Workspace { members: " + JSON.stringify(members) + " }\n"
  )
  for (const [relative, data] of files) {
    const path = join(folder, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data, { flag: "wx" })
  }
  mkdirSync(app)
  for (const name of readdirSync(root)) {
    if (!/\.(?:blood|c|h|inc)$/.test(name) || name === "package.blood") continue
    const path = join(root, name)
    if (!lstatSync(path).isFile()) throw new Error("Expected a regular Blood app source.")
    writeFileSync(join(app, name), readFileSync(path), { flag: "wx" })
  }
  writeFileSync(join(app, "package.blood"), appManifest(root))
  return app
}

export function windowsCompile(tool, root, invoke, testing = false) {
  const list = packages(root)
  const files = verifiedWindowsSDK(values(tool, root), list)
  if (testing) appDependencies(files)
  const folder = mkdtempSync(join(tmpdir(), "codevisor-blood-"))
  try {
    return invoke(materialize(root, folder, files, list))
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}
