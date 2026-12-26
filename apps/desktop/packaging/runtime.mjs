import { readFileSync, writeFileSync } from "node:fs"

import { checkBinary, targets } from "./binary.mjs"
import { copyServer, serverFiles } from "./runtime-files.mjs"

function serverTarget(triple) {
  const { os } = targets.get(triple)
  const arch = triple.startsWith("aarch64-") ? "arm64" : "x64"
  if (os === "windows" && arch !== "x64")
    throw new Error("The Windows server requires an x64 package")
  return (os === "macos" ? "darwin" : os) + "-" + arch
}

function required(files, path, max = 0xffffffff) {
  const file = files.get(path)
  if (!file?.size || file.size > max)
    throw new Error("Missing or invalid server runtime file " + path)
  return file.source
}

function text(files, path) {
  return readFileSync(required(files, path, 64 * 1024), "utf8").trim()
}

function identity(files, target, win) {
  const dist = win ? "apps/server/dist/" : ""
  const {
    version,
    buildNumber,
    sourceRevision,
    target: declared
  } = JSON.parse(text(files, dist + "BUILD.json"))
  if (target !== declared || (!win && target !== text(files, "TARGET")))
    throw new Error("Wrong server runtime target")
  if (
    ![version, sourceRevision].every(
      (s) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,127}$/.test(s)
    ) ||
    version !== text(files, dist + "VERSION") ||
    !Number.isSafeInteger(buildNumber) ||
    buildNumber <= 0
  )
    throw new Error("Invalid server runtime build identity")
  return { schema: 1, target, version, buildNumber, sourceRevision }
}

function verify(files, triple, target, win) {
  const platform = win ? "win32-x64" : target
  const terminal = "node_modules/node-pty/prebuilds/" + platform + "/"
  const sharp = "node_modules/@img/sharp-" + platform + "/lib/"
  const image = [...files.keys()].find(
    (name) => name.startsWith(sharp + "sharp-") && name.endsWith(".node")
  )
  if (!image) throw new Error("Missing Sharp server runtime")
  for (const name of [
    "packages/net/native/" + platform + "/codevisor_net.node",
    "node_modules/better-sqlite3/build/Release/better_sqlite3.node",
    terminal + (win ? "conpty.node" : "pty.node"),
    image
  ])
    checkBinary(required(files, name), triple, "native module")
  checkBinary(required(files, win ? "runtime/node/node.exe" : "bin/node"), triple, "Node")
  if (platform.startsWith("darwin-"))
    checkBinary(required(files, terminal + "spawn-helper"), triple, "spawn-helper")
  if (JSON.parse(text(files, "package.json")).type !== "module")
    throw new Error("Expected ESM server runtime")
  for (const name of [
    "packages/runner/dist/main.js",
    "packages/agent-runtime/dist/ndjson-worker.js",
    "packages/files/dist/pdf-preview-worker.js",
    "packages/terminal/resources/ghostty-vt.wasm",
    "packages/terminal/resources/GHOSTTY-LICENSE"
  ])
    required(files, name)
  if (win) {
    const entry = text(files, "apps/server/dist/main.js")
    const module = /^import "\.\.\/\.\.\/\.\.\/runtime\/modules\/([\w-]+\.mjs)"$/.exec(entry)
    if (!module) throw new Error("Expected a bundled Windows server entry")
    required(files, "runtime/modules/" + module[1])
    required(files, "runtime/git/cmd/git.exe")
    required(files, "runtime/bun/bun.exe")
    required(files, "THIRD-PARTY-NOTICES.txt")
  } else {
    required(files, "main.js")
    required(files, "serve.js")
  }
}

export function prepareServer(source, triple, output) {
  const target = serverTarget(triple)
  const win = target.startsWith("windows-")
  const server = serverFiles(source, output, win)
  const marker = identity(server.files, target, win)
  verify(server.files, triple, target, win)
  const resources = target.startsWith("darwin-") ? "Contents/Resources/" : ""
  const prefix = resources + "CodevisorServer/"
  return (add) => {
    copyServer(server, prefix + target + "/", add)
    writeFileSync(add(prefix + "runtime.json"), JSON.stringify(marker) + "\n", { flag: "wx" })
  }
}
