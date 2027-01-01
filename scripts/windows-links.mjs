import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { dirname, isAbsolute, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

import { allowSandboxRuntime } from "./windows-sandbox-runtime.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))
const manifest = join(root, "scripts", "windows-links.json")

const local = (path) => {
  const name = relative(root, path)
  if (!name || isAbsolute(name) || name.startsWith(".."))
    throw new Error("External runtime link: " + path)
  return name
}

const collect = (directory, links) => {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, item.name)
    if (item.isDirectory()) collect(path, links)
    if (!item.isSymbolicLink()) continue
    links.push([local(path), local(realpathSync(path))])
    unlinkSync(path)
  }
}

const restore = () => {
  if (existsSync(join(root, "bin/codevisor-sandbox.exe"))) {
    allowSandboxRuntime(join(root, "bin/vcruntime140.dll"))
  }
  for (const [name, destination] of JSON.parse(readFileSync(manifest, "utf8"))) {
    const path = join(root, name)
    const target = join(root, destination)
    if (existsSync(path) && realpathSync(path) === realpathSync(target)) continue
    mkdirSync(dirname(path), { recursive: true })
    symlinkSync(target, path, "junction")
  }
}

switch (process.argv[2]) {
  case "collect": {
    if (
      process.platform !== "win32" ||
      existsSync(join(root, "apps/server/src")) ||
      existsSync(manifest)
    )
      throw new Error("Only collect links in a fresh Windows release directory.")
    const links = []
    collect(root, links)
    writeFileSync(manifest, JSON.stringify(links))
    break
  }
  case "restore":
    restore()
    break
  default:
    throw new Error("Expected collect or restore")
}
